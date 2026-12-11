#!/usr/bin/env node
/*
 * 5003 RRT File Search Tool  ·  single-file, zero-dependency
 * ------------------------------------------------------------------
 * 目标：DSM File Station 只读检索（预检 → 登录 → 权限 → 检索 → 命中 → fetch 下载）
 * 运行：node 5003-rrt.mjs            交互模式
 *       node 5003-rrt.mjs --selftest 离线自检（不联网）
 *       node 5003-rrt.mjs --e2e      内置 mock 端到端验证
 *       node 5003-rrt.mjs --mock     只起 mock 服务（另开终端手动测）
 * 依赖：Node >= 18（无第三方包）。Windows / macOS / Linux。
 * 安全：只调用只读 API；口令不落盘；下载路径受限；TLS 例外仅作用于目标主机。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const VERSION = '1.0.0';
const BANNER = '5003 RRT File Search Tool--搜索内容包括内网约40%的文件存储，共16.4T，我会先开始Preflight检测：';
const STATE_VER = 3;

/* ═══════════════════════════════ 终端与文本 ═══════════════════════════════ */

function makePalette(enabled) {
  const wrap = (code) => (s) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  return {
    bold: wrap('1'), dim: wrap('2'), red: wrap('31'), green: wrap('32'), yellow: wrap('33'),
    blue: wrap('34'), magenta: wrap('35'), cyan: wrap('36'), gray: wrap('90'), white: wrap('97'),
    inverse: wrap('7'),
  };
}
let C = makePalette(false);

function useUnicode() {
  const enc = (process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG || '').toLowerCase();
  if (enc && !/utf-?8/.test(enc) && process.platform !== 'win32') return false;
  return true;
}
const UNI = useUnicode();

function wide(cp) {
  return (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) ||
         (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||
         (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) ||
         (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) ||
         (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd);
}
function dw(s) {
  let w = 0;
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0);
    if (cp === 0x1b) continue;
    w += wide(cp) ? 2 : 1;
  }
  return w;
}
function padEndW(s, w) {
  const d = w - dw(s);
  return d > 0 ? s + ' '.repeat(d) : s;
}
function cutW(s, w) {
  if (dw(s) <= w) return s;
  let out = '';
  for (const ch of s) {
    if (dw(out + ch) > w - 1) break;
    out += ch;
  }
  return out + (UNI ? '…' : '~');
}
const fmtSize = (n) => {
  if (!Number.isFinite(n)) return '-';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return (i === 0 ? v : v.toFixed(v < 10 ? 2 : 1)) + ' ' + u[i];
};
const fmtTime = (sec) => {
  if (!sec) return '-';
  const d = new Date(sec * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fmtNum = (n) => Number(n || 0).toLocaleString('en-US');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha8 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 8);
const nowStamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

/* ═══════════════════════════════ 参数 ═══════════════════════════════ */

function parseArgs(argv) {
  const a = {
    host: '10.98.90.51', port: 5001, protocol: 'https', insecure: true, strictTls: false,
    proxy: '', user: '', pass: '', keyword: '', scope: '', depth: null, out: '', home: '',
    concurrency: 1, delay: 60, timeout: 30000, retries: 5, maxHits: 20000,
    rebuild: false, live: false, fast: false, saveSid: false, color: null, json: false,
    selftest: false, e2e: false, mock: false, mockPort: 0, help: false, quiet: false, json: false, installCmd: false,
  };
  for (let i = 2; i < argv.length; i++) {
    let k = argv[i], v = null;
    if (k.startsWith('--') && k.includes('=')) { const p = k.indexOf('='); v = k.slice(p + 1); k = k.slice(0, p); }
    const next = () => (v !== null ? v : argv[++i]);
    switch (k) {
      case '--host': a.host = next(); break;
      case '--port': a.port = Number(next()); break;
      case '--http': a.protocol = 'http'; if (a.port === 5001) a.port = 5000; break;
      case '--https': a.protocol = 'https'; break;
      case '--strict-tls': a.strictTls = true; a.insecure = false; break;
      case '--no-insecure': a.insecure = false; break;
      case '--proxy': a.proxy = next(); break;
      case '--user': a.user = next(); break;
      case '--pass': a.pass = next(); break;
      case '--keyword': a.keyword = next(); break;
      case '--scope': a.scope = next(); break;
      case '--depth': a.depth = Number(next()); break;
      case '--out': a.out = next(); break;
      case '--home': a.home = next(); break;
      case '--concurrency': a.concurrency = Math.max(1, Math.min(4, Number(next()))); break;
      case '--delay': a.delay = Math.max(0, Number(next())); break;
      case '--timeout': a.timeout = Math.max(1000, Number(next())); break;
      case '--retries': a.retries = Math.max(1, Number(next())); break;
      case '--max-hits': a.maxHits = Math.max(10, Number(next())); break;
      case '--rebuild': a.rebuild = true; break;
      case '--live': a.live = true; break;
      case '--fast': a.fast = true; break;
      case '--save-sid': a.saveSid = true; break;
      case '--no-color': a.color = false; break;
      case '--color': a.color = true; break;
      case '--json': a.json = true; break;
      case '--install-cmd': a.installCmd = true; break;
      case '--quiet': a.quiet = true; break;
      case '--selftest': a.selftest = true; break;
      case '--e2e': a.e2e = true; break;
      case '--mock': a.mock = true; break;
      case '--mock-port': a.mockPort = Number(next()); break;
      case '--help': case '-h': a.help = true; break;
      default:
        if (k.startsWith('-')) { console.error(`未知参数 ${k}（--help 查看用法）`); process.exit(2); }
    }
  }
  return a;
}

const HELP = `
5003 RRT File Search Tool  v${VERSION}
  只读检索 DSM File Station（NAS），支持断点续搜与断点续传下载。

用法
  node 5003-rrt.mjs [选项]

连接
  --host <ip>            NAS 地址（默认 10.98.90.51）
  --port <n>             端口（默认 5001；--http 时 5000）
  --http / --https       协议（默认 https）
  --strict-tls           强制校验证书（默认对自签放行并告警）
  --proxy <url>          socks5://127.0.0.1:1080  或  http://127.0.0.1:7890

账号
  --user <name>          用户名（省略则交互输入）
  --pass <pw>            口令（会出现在进程列表，建议交互输入）
  --save-sid             保存会话 sid（0600），下次免登录

检索
  --keyword <q>          关键词（省略则交互输入）；语法见下
  --scope <alias|path>   部门别名或共享/子路径（省略则方向键选部门）
  --depth <n>            节点深度：0=全部，1=只当前层，2=再下一层…
  --fast                 用服务端 Search API（快，但无总量进度，只支持单一通配）
  --rebuild              丢弃旧索引重建
  --live                 有索引也强制回源遍历（校验新鲜度）

输出 / 性能
  --out <dir>            下载目录（默认 <state>/out）
  --delay <ms>           每次请求间隔（默认 60，防 NAS 掐连接）
  --concurrency <n>      并发连接 1-4（默认 1，稳）
  --max-hits <n>         命中上限（默认 20000）
  --json                 机器可读输出（单 JSON，无交互）

其它
  --install-cmd          生成双击启动器（Windows: 5003-rrt.cmd / macOS: 5003-rrt.command）
  --selftest             离线自检（匹配器/别名/续跑/路径安全）
  --e2e                  内置 mock 端到端验证
  --mock [--mock-port p] 只起 mock 服务，供手动联调
  --no-color             关闭颜色（NO_COLOR 环境变量亦可）
  --help

交互流程
  账号/口令 → 权限展示 → 关键词 → 节点深度 → 部门选择（↑↓ 移动 · ←/→ 选中 · 回车开始）
  命中列表里按序号 fetch；n/p 翻页、r 重搜、q 退出

检索语法（用 / 分隔多个关键词，任一命中即列）
  试卷/G12              OR
  试卷+G12              AND
  re:\\.xlsx$           正则（大小写不敏感，可用 (?i) 显式）
  like(%期中%)          SQL 风格模糊（% 任意串，_ 单字符）
  p:2024/审计           按完整相对路径匹配
  @2                    就地指定深度
  #HKINC                就地指定范围

退出码  0 正常 / 2 参数错 / 3 预检失败 / 4 认证失败 / 5 中断 / 6 其它错误
`;

/* ═══════════════════════════════ 状态目录 ═══════════════════════════════ */

function stateRoot(arg) {
  if (arg) return path.resolve(arg.replace(/^~(?=$|\/|\\)/, os.homedir()));
  if (process.env.RRT_HOME) return path.resolve(process.env.RRT_HOME);
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), '5003-rrt');
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', '5003-rrt');
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), '5003-rrt');
}

function ensureDirs(root, out) {
  for (const d of [root, path.join(root, 'index'), path.join(root, 'logs'), out || path.join(root, 'out')]) {
    fs.mkdirSync(d, { recursive: true });
  }
}

class Logger {
  constructor(file) {
    this.file = file;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { }
    this.fd = (() => { try { return fs.openSync(file, 'a'); } catch { return null; } })();
  }
  write(level, msg) {
    const line = `[${nowStamp()}] ${level} ${msg}\n`;
    if (this.fd !== null) { try { fs.writeSync(this.fd, line); } catch { } }
  }
  info(m) { this.write('INFO', m); }
  warn(m) { this.write('WARN', m); }
  error(m) { this.write('ERR ', m); }
  close() { if (this.fd !== null) { try { fs.closeSync(this.fd); } catch { } this.fd = null; } }
}

/* ═══════════════════════════════ 网络：SOCKS5 / TLS / HTTP ═══════════════════════════════ */

function parseProxy(s) {
  if (!s) return null;
  try {
    const u = new URL(s);
    return {
      type: (u.protocol || '').replace(':', ''),
      host: u.hostname,
      port: Number(u.port || (u.protocol === 'socks5:' ? 1080 : 8080)),
      auth: u.username ? { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password || '') } : null,
    };
  } catch {
    const [h, p] = s.replace(/^socks5:\/\//, '').split(':');
    return { type: 'socks5', host: h, port: Number(p || 1080), auth: null };
  }
}

function socks5Connect(proxy, destHost, destPort, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: proxy.host, port: proxy.port });
    let stage = 0;
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => fail(new Error('SOCKS5 握手超时')), timeout);
    const fail = (e) => { clearTimeout(timer); try { sock.destroy(); } catch { } reject(e); };
    const onErr = (e) => fail(new Error('SOCKS5 连接失败: ' + e.message));
    const onClose = () => { if (stage < 2) fail(new Error('SOCKS5 连接被关闭')); };

    sock.once('connect', () => {
      const methods = proxy.auth ? Buffer.from([5, 2, 0, 2]) : Buffer.from([5, 1, 0]);
      sock.write(methods);
    });
    sock.on('error', onErr);
    sock.on('close', onClose);
    sock.on('data', function onData(d) {
      buf = Buffer.concat([buf, d]);
      if (stage === 0) {
        if (buf.length < 2) return;
        if (buf[1] === 0xff) return fail(new Error('SOCKS5 不接受认证方式'));
        if (buf[1] === 2) {
          if (!proxy.auth) return fail(new Error('SOCKS5 要求用户名口令'));
          const u = Buffer.from(proxy.auth.user), p = Buffer.from(proxy.auth.pass);
          sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
          buf = buf.subarray(2); stage = 1; return;
        }
        if (buf[1] !== 0) return fail(new Error('SOCKS5 认证协商失败 code=' + buf[1]));
        buf = buf.subarray(2); stage = 2; return sendConnect();
      }
      if (stage === 1) {
        if (buf.length < 2) return;
        if (buf[1] !== 0) return fail(new Error('SOCKS5 认证失败'));
        buf = buf.subarray(2); stage = 2; return sendConnect();
      }
      if (stage === 3) {
        if (buf.length < 5) return;
        if (buf[1] !== 0) return fail(new Error('SOCKS5 目标不可达 code=' + buf[1]));
        const atyp = buf[3];
        const need = atyp === 1 ? 10 : atyp === 4 ? 22 : 7 + buf[4];
        if (buf.length < need) return;
        clearTimeout(timer);
        sock.removeListener('data', onData);
        sock.removeListener('error', onErr);
        sock.removeListener('close', onClose);
        const rest = buf.subarray(need);
        if (rest.length) sock.unshift(rest);
        resolve(sock);
      }
    });

    function sendConnect() {
      stage = 3;
      const hostBuf = Buffer.from(destHost, 'utf8');
      const portBuf = Buffer.from([(destPort >> 8) & 255, destPort & 255]);
      if (net.isIPv4(destHost)) {
        const ip = destHost.split('.').map(Number);
        sock.write(Buffer.concat([Buffer.from([5, 1, 0, 1]), Buffer.from(ip), portBuf]));
      } else if (net.isIPv6(destHost)) {
        const ip6 = Buffer.from(destHost.split(':').length === 8 ? expandV6(destHost) : destHost, 'hex');
        sock.write(Buffer.concat([Buffer.from([5, 1, 0, 4]), ip6, portBuf]));
      } else {
        sock.write(Buffer.concat([Buffer.from([5, 1, 0, 3, hostBuf.length]), hostBuf, portBuf]));
      }
    }
  });
}

function expandV6(s) {
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const mid = new Array(8 - h.length - t.length).fill('0');
  return [...h, ...mid, ...t].map((x) => x.padStart(4, '0')).join('');
}

function httpProxyConnect(proxy, destHost, destPort, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: proxy.host, port: proxy.port });
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('HTTP CONNECT 超时')); }, timeout);
    let buf = Buffer.alloc(0);
    sock.once('connect', () => {
      const auth = proxy.auth
        ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.auth.user}:${proxy.auth.pass}`).toString('base64')}\r\n` : '';
      sock.write(`CONNECT ${destHost}:${destPort} HTTP/1.1\r\nHost: ${destHost}:${destPort}\r\n${auth}\r\n`);
    });
    sock.on('error', (e) => { clearTimeout(timer); reject(new Error('HTTP 代理连接失败: ' + e.message)); });
    sock.on('data', function onData(d) {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = buf.subarray(0, end).toString('latin1');
      if (!/^HTTP\/1\.[01] 200/.test(head)) { clearTimeout(timer); sock.destroy(); return reject(new Error('HTTP CONNECT 被拒: ' + head.split('\r\n')[0])); }
      clearTimeout(timer);
      sock.removeListener('data', onData);
      const rest = buf.subarray(end + 4);
      if (rest.length) sock.unshift(rest);
      resolve(sock);
    });
  });
}

class Channel {
  constructor(o) {
    this.host = o.host; this.port = o.port; this.protocol = o.protocol;
    this.insecure = !!o.insecure; this.proxy = parseProxy(o.proxy || '');
    this.timeout = o.timeout || 30000;
    this.log = o.log;
    this.agent = this._makeAgent();
  }
  _makeAgent() {
    const mod = this.protocol === 'https:' ? https : http;
    if (!this.proxy) {
      return new mod.Agent({ keepAlive: true, maxSockets: 4, keepAliveMsecs: 15000, ...(this.protocol === 'https:' ? { rejectUnauthorized: !this.insecure } : {}) });
    }
    const self = this;
    const connectTo = (port, host) => (self.proxy.type.startsWith('socks') ? socks5Connect(self.proxy, host, port)
      : httpProxyConnect(self.proxy, host, port));
    class ProxyAgent extends mod.Agent {
      createConnection(options, cb) {
        connectTo(options.port, options.host).then((sock) => {
          if (mod === http) return cb(null, sock);
          const t = tls.connect({ socket: sock, ...(net.isIP(String(options.host)) ? {} : { servername: options.host }), rejectUnauthorized: !self.insecure });
          let done = false;
          const ok = () => { if (!done) { done = true; cb(null, t); } };
          const bad = (e) => { if (!done) { done = true; cb(e); } };
          t.once('secureConnect', ok);
          t.once('error', bad);
        }).catch(cb);
      }
    }
    return new ProxyAgent({ keepAlive: true, maxSockets: 4, keepAliveMsecs: 15000 });
  }
  url(p) { return `${this.protocol}//${this.host}:${this.port}${p}`; }
  request(o) {
    const { method = 'GET', path: p, query, headers = {}, body = null, timeout, stream = false, range = null } = o;
    let qs = '';
    if (query) {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null) continue;
        sp.append(k, Array.isArray(v) ? v.join(',') : String(v));
      }
      qs = '?' + sp.toString();
    }
    const mod = this.protocol === 'https:' ? https : http;
    const opts = {
      method, host: this.host, port: this.port, path: p + qs, agent: this.agent,
      headers: { 'User-Agent': `5003-rrt/${VERSION}`, Accept: '*/*', Connection: 'keep-alive', ...headers },
    };
    if (range) opts.headers.Range = range;
    if (body) opts.headers['Content-Length'] = Buffer.byteLength(body);
    if (mod === https) opts.rejectUnauthorized = !this.insecure;
    if (process.env.RRT_DEBUG_HTTP) console.log('[http] ' + opts.path);
    const t = timeout || this.timeout;
    return new Promise((resolve, reject) => {
      const req = mod.request(opts, (res) => {
        if (stream) return resolve({ res });
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      });
      req.setTimeout(t, () => { req.destroy(new Error('请求超时 ' + t + 'ms')); });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  }
}

/* ═══════════════════════════════ DSM 客户端 ═══════════════════════════════ */

const ERR = {
  100: '未知错误', 101: '参数无效', 102: 'API 不存在', 103: '方法不存在', 104: '版本不支持', 105: '会话失效或未授权',
  106: '会话超时', 107: '重复登录', 119: 'SID 无效', 400: '账号或口令错误', 401: '账号或口令错误',
  402: '账号已被停用', 403: '权限不足', 404: '需要两步验证码（OTP）', 407: '来源 IP 被封禁',
  408: '口令已过期', 409: '口令必须修改', 500: '内部错误', 502: '服务繁忙',
};
const errText = (code) => `code=${code}${ERR[code] ? ' · ' + ERR[code] : ''}`;

class SynoError extends Error {
  constructor(code, api, extra) {
    const msg = `${api}: ${errText(code)}${extra ? ' · ' + extra : ''}`;
    super(msg);
    this.code = code; this.api = api;
  }
}

const abs = (p) => (String(p).startsWith('/') ? String(p) : '/' + String(p));

class Syno {
  constructor(ch, o = {}) {
    this.ch = ch; this.sid = null; this.log = o.log;
    this.delayMs = o.delay ?? 60;
    this.retries = o.retries ?? 5;
    this.authed = false;
    this.user = '';
  }
  async _raw(ep, params, opt = {}) {
    const query = { ...params };
    if (this.sid && !opt.noSid) query._sid = this.sid;
    let lastErr;
    for (let attempt = 1; attempt <= this.retries; attempt++) {
      try {
        if (this.delayMs) await sleep(this.delayMs);
        const r = await this.ch.request({ method: opt.method || 'GET', path: ep, query, headers: opt.headers, timeout: opt.timeout, stream: opt.stream, range: opt.range });
        if (opt.stream) return r;
        if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
        if (r.status === 407) { const e = new Error('HTTP 407 代理认证失败'); e.fatal = true; throw e; }
        return r;
      } catch (e) {
        lastErr = e;
        if (e.fatal) throw e;
        this.log?.warn(`请求失败(${attempt}/${this.retries}) ${ep} ${e.message}`);
        if (attempt === this.retries) break;
        await sleep(Math.min(8000, 500 * Math.pow(2, attempt - 1)));
      }
    }
    throw lastErr;
  }
  async api(ep, params, opt = {}) {
    const r = await this._raw(ep, params, opt);
    let j;
    try { j = JSON.parse(r.body.toString('utf8')); }
    catch { throw new Error(`${params.api}: 返回不是 JSON（HTTP ${r.status}）`); }
    if (!j.success) throw new SynoError(j.error?.code ?? -1, params.api, j.error?.errors ? JSON.stringify(j.error.errors) : '');
    return j.data;
  }
  async login(user, pass, otp) {
    const base = { api: 'SYNO.API.Auth', method: 'login', account: user, passwd: pass, session: 'FileStation', format: 'sid' };
    if (otp) base.otp_code = otp;
    let lastErr;
    for (const version of [3, 6]) {
      try {
        const data = await this.api('/webapi/auth.cgi', { ...base, version });
        this.sid = data.sid; this.user = user; this.authed = true;
        this.log?.info(`login ok user=${user} version=${version}`);
        return data;
      } catch (e) { lastErr = e; if (!(e instanceof SynoError) || ![102, 103, 104].includes(e.code)) throw e; }
    }
    throw lastErr;
  }
  async logout() {
    if (!this.sid) return;
    try { await this.api('/webapi/auth.cgi', { api: 'SYNO.API.Auth', version: 1, method: 'logout', session: 'FileStation' }, { noSid: false }); }
    catch { }
    this.sid = null; this.authed = false;
  }
  async apiInfo() {
    const r = await this._raw('/webapi/query.cgi', { api: 'SYNO.API.Info', version: 1, method: 'query', query: 'all' }, { noSid: true });
    const j = JSON.parse(r.body.toString('utf8'));
    if (!j.success) throw new SynoError(j.error?.code ?? -1, 'SYNO.API.Info');
    return j.data;
  }
  info() { return this.api('/webapi/entry.cgi', { api: 'SYNO.FileStation.Info', version: 2, method: 'get' }); }
  listShares(additional) {
    return this.api('/webapi/entry.cgi', {
      api: 'SYNO.FileStation.List', version: 2, method: 'list_share',
      additional: JSON.stringify(additional || ['size', 'time', 'type', 'real_path']),
    });
  }
  listDir(folder, offset, limit, additional) {
    return this.api('/webapi/entry.cgi', {
      api: 'SYNO.FileStation.List', version: 2, method: 'list',
      folder_path: abs(folder), offset, limit,
      additional: JSON.stringify(additional || ['size', 'time', 'type']),
      sort_by: 'name', sort_direction: 'asc',
    });
  }
  checkWrite(p) {
    return this.api('/webapi/entry.cgi', { api: 'SYNO.FileStation.CheckPermission', version: 1, method: 'write', path: abs(p) });
  }
  searchStart(folder, pattern) {
    return this.api('/webapi/entry.cgi', { api: 'SYNO.FileStation.Search', version: 1, method: 'start', folder_path: abs(folder), pattern, recursive: true });
  }
  searchStatus(taskid) {
    return this.api('/webapi/entry.cgi', { api: 'SYNO.FileStation.Search', version: 1, method: 'status', taskid });
  }
  searchList(taskid, offset, limit) {
    return this.api('/webapi/entry.cgi', { api: 'SYNO.FileStation.Search', version: 1, method: 'list', taskid, offset, limit });
  }
  searchStop(taskid) {
    return this.api('/webapi/entry.cgi', { api: 'SYNO.FileStation.Search', version: 1, method: 'stop', taskid });
  }
  download(p, range) {
    return this.ch.request({
      method: 'GET', path: '/webapi/entry.cgi',
      query: { api: 'SYNO.FileStation.Download', version: 2, method: 'download', path: abs(p), mode: 'download', _sid: this.sid },
      stream: true, range, timeout: 120000,
    });
  }
}

/* ═══════════════════════════════ 索引与断点 ═══════════════════════════════ */

class Store {
  constructor(root, host, user, opts = {}) {
    this.dir = path.join(root, 'index');
    fs.mkdirSync(this.dir, { recursive: true });
    this.key = `${host.replace(/[^\w.-]/g, '_')}-${sha8(user)}`;
    this.indexPath = path.join(this.dir, this.key + '.ndjson');
    this.journalPath = path.join(this.dir, this.key + '.journal');
    this.metaPath = path.join(this.dir, this.key + '.meta.json');
    this.opts = opts;
    this.fd = null;
    this.offset = 0;
    this.dirs = new Set();
    this.meta = null;
  }
  loadMeta() {
    try { this.meta = JSON.parse(fs.readFileSync(this.metaPath, 'utf8')); } catch { this.meta = null; }
    return this.meta;
  }
  saveMeta(m) {
    this.meta = { ...(this.meta || {}), ...m, ver: STATE_VER, updated_at: new Date().toISOString() };
    const tmp = this.metaPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.meta, null, 1));
    fs.renameSync(tmp, this.metaPath);
  }
  loadJournal() {
    this.dirs.clear();
    let lastOffset = 0;
    try {
      const raw = fs.readFileSync(this.journalPath, 'utf8');
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try {
          const o = JSON.parse(line);
          if (o.p) this.dirs.add(o.p);
          if (Number.isFinite(o.o)) lastOffset = o.o;
        } catch { }
      }
    } catch { }
    this.offset = lastOffset;
    return { dirs: this.dirs.size, offset: lastOffset };
  }
  openForAppend() {
    if (this.fd !== null) return;
    const exists = fs.existsSync(this.indexPath);
    this.fd = fs.openSync(this.indexPath, exists ? 'r+' : 'w+');
    const size = fs.fstatSync(this.fd).size;
    if (this.offset > 0 && size > this.offset) {
      try { fs.ftruncateSync(this.fd, this.offset); } catch { this.offset = size; }
    } else if (size > this.offset) {
      this.offset = size;
    }
  }
  appendEntry(e) {
    this.openForAppend();
    const buf = Buffer.from(JSON.stringify(e) + '\n');
    fs.writeSync(this.fd, buf, 0, buf.length, this.offset);
    this.offset += buf.length;
  }
  markDir(p) {
    this.openForAppend();
    fs.appendFileSync(this.journalPath, JSON.stringify({ p, o: this.offset }) + '\n');
    this.dirs.add(p);
  }
  flush() {
    if (this.fd !== null) { try { fs.fsyncSync(this.fd); } catch { } }
    try { fs.appendFileSync(this.journalPath, ''); } catch { }
  }
  close() { if (this.fd !== null) { try { fs.fsyncSync(this.fd); fs.closeSync(this.fd); } catch { } this.fd = null; } }
  size() { try { return fs.statSync(this.indexPath).size; } catch { return 0; } }
  reset() {
    for (const p of [this.indexPath, this.journalPath, this.metaPath]) { try { fs.unlinkSync(p); } catch { } }
    this.dirs.clear(); this.offset = 0; this.meta = null;
  }
}

async function* readIndex(file) {
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  let buf = '';
  for await (const chunk of stream) {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim()) yield line;
    }
  }
  if (buf.trim()) yield buf;
}

/* ═══════════════════════════════ 查询语法 ═══════════════════════════════ */

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function likeToRe(pat) {
  let out = '';
  for (const ch of pat) {
    if (ch === '%') out += '.*';
    else if (ch === '_') out += '.';
    else out += escapeRe(ch);
  }
  return new RegExp('^' + out + '$', 'i');
}

function parseQuery(input) {
  const q = { or: [], depth: null, scope: null, raw: input };
  const rawTokens = String(input || '').trim().split('/').map((s) => s.trim()).filter(Boolean);
  if (!rawTokens.length) throw new Error('关键词为空');
  for (const tok0 of rawTokens) {
    let tok = tok0;
    // 支持 关键词@2 的行内深度
    const mAt = /^(.*)@(\d+)$/.exec(tok);
    if (mAt && mAt[1]) { q.depth = parseInt(mAt[2], 10); tok = mAt[1]; }
    if (/^@\d+$/.test(tok)) { q.depth = parseInt(tok.slice(1), 10); continue; }
    if (tok.startsWith('#')) { q.scope = tok.slice(1); continue; }
    const andParts = tok.split('+').map((s) => s.trim()).filter(Boolean).map((part) => {
      let kind = 'sub', pattern = part;
      if (/^re:/i.test(part)) { kind = 're'; pattern = part.slice(3); }
      else if (/^p:/i.test(part)) { kind = 'path'; pattern = part.slice(2); }
      else if (/^like\(/i.test(part) && /\)$/.test(part)) { kind = 'like'; pattern = part.slice(5, -1); }
      let test;
      if (kind === 're') {
        let flags = 'i';
        let src = pattern;
        const m = /^\(\?([a-z]+)\)(.*)$/i.exec(src);
        if (m) { flags = m[1].includes('i') ? 'i' : ''; src = m[2]; }
        let re;
        try { re = new RegExp(src, flags); } catch (e) { throw new Error(`正则无效：${pattern}（${e.message}）`); }
        test = (name, full) => re.test(name) || re.test(full);
      } else if (kind === 'like') {
        const re = likeToRe(pattern);
        test = (name) => re.test(name);
      } else if (kind === 'path') {
        const low = pattern.toLowerCase();
        test = (name, full) => full.toLowerCase().includes(low);
      } else {
        const low = pattern.toLowerCase();
        test = (name, full) => name.toLowerCase().includes(low) || full.toLowerCase().includes(low);
      }
      return { kind, pattern, test };
    });
    if (andParts.length) q.or.push(andParts);
  }
  return q;
}

function matchEntry(q, entry) {
  const full = entry.p;
  const name = full.slice(full.lastIndexOf('/') + 1);
  for (const group of q.or) {
    let ok = true;
    for (const part of group) { if (!part.test(name, full)) { ok = false; break; } }
    if (ok) return true;
  }
  return false;
}

/* ═══════════════════════════════ 部门别名 ═══════════════════════════════ */

const ALIASES = [
  { keys: ['校务处', '校務處', 'sao', 'schoolaffairs', 'school affairs'], share: '校务处' },
  { keys: ['hkinc', 'inc', '国际课程', '國際課程', 'international', 'ic'], share: 'International Curriculum 國際課程' },
  { keys: ['全校部门', '全校部門', 'swd', 'schoolwide'], share: 'School wide Department 全校部门' },
  { keys: ['中学部', '中學部', 'hkss', 'hk secondary'], share: 'HK Secondary Section 香港課程中學部' },
  { keys: ['内地中学', '內地課程', 'mlss', 'ml secondary'], share: 'ML Secondary Section 内地課程中學部' },
  { keys: ['小学部', '小學部', 'pri', 'primary'], share: 'Primary Section 小學部 ' },
  { keys: ['早会', '早會', 'morning', 'ma'], share: 'Morning Assembly_Folder_早會活動文檔' },
  { keys: ['home', '我的', '家目录', '家目錄'], share: 'home' },
  { keys: ['scan', '扫描', '掃描'], share: 'Scan' },
];

function resolveScope(input, shares) {
  const raw = String(input || '').trim();
  if (!raw || raw === '0' || raw === '*' || raw === '全部') return { path: '', label: '全部共享', all: true };
  const names = shares.map((s) => s.name);
  const norm = (s) => s.replace(/\s+$/, '').toLowerCase();
  const hitExact = names.find((n) => n.toLowerCase() === raw.toLowerCase()) || names.find((n) => norm(n) === norm(raw));
  if (hitExact) return { path: hitExact, label: hitExact };
  const al = ALIASES.find((a) => a.keys.some((k) => raw.toLowerCase() === k || raw.toLowerCase().startsWith(k)));
  if (al) {
    const s = names.find((n) => norm(n) === norm(al.share)) || names.find((n) => n.startsWith(al.share.trim()));
    if (s) return { path: s, label: s };
  }
  const fuzzy = names.filter((n) => n.toLowerCase().includes(raw.toLowerCase()) || norm(n).includes(norm(raw)));
  if (fuzzy.length === 1) return { path: fuzzy[0], label: fuzzy[0] };
  const sub = names.find((n) => n.toLowerCase().startsWith(raw.toLowerCase()));
  if (sub) return { path: sub, label: sub };
  return { path: null, label: raw, unknown: true };
}

/* ═══════════════════════════════ 渲染 ═══════════════════════════════ */

class UI {
  constructor(o = {}) {
    this.width = Math.max(60, Math.min(160, process.stdout.columns || 100));
    this.spinner = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
    this.spinIdx = 0;
    this.lastLen = 0;
    this.quiet = !!o.quiet;
    this.silent = !!o.silent;
  }
  line(s = '') { if (this.silent) return; process.stdout.write(s + '\n'); }
  clearLine() {
    if (!process.stdout.isTTY) return;
    process.stdout.write('\r\x1b[2K');
  }
  live(s) {
    if (!process.stdout.isTTY || this.quiet) return;
    this.clearLine();
    process.stdout.write(s);
    this.lastLen = dw(s);
  }
  endLive() { if (process.stdout.isTTY) { this.clearLine(); } }
  header() {
    const w = this.width;
    const t = `  5003 RRT File Search Tool  ·  v${VERSION}`;
    const s = `  内网文件检索 · 只读 · 断点续搜`;
    this.line(C.cyan('╔' + '═'.repeat(w - 2) + '╗'));
    this.line(C.cyan('║') + C.bold(padEndW(t, w - 2)) + C.cyan('║'));
    this.line(C.cyan('║') + C.gray(padEndW(s, w - 2)) + C.cyan('║'));
    this.line(C.cyan('╚' + '═'.repeat(w - 2) + '╝'));
  }
  section(title) {
    this.line('');
    this.line(C.bold(C.blue('▌ ' + title)));
  }
  ok(name, detail) {
    this.line(`  ${C.green(UNI ? '✓' : '+')} ${padEndW(name, 14)} ${detail || ''}`.replace(/\s+$/, ''));
  }
  warn(name, detail) {
    this.line(`  ${C.yellow(UNI ? '!' : '*')} ${padEndW(name, 14)} ${detail || ''}`.replace(/\s+$/, ''));
  }
  bad(name, detail) {
    this.line(`  ${C.red(UNI ? '✗' : 'x')} ${padEndW(name, 14)} ${detail || ''}`.replace(/\s+$/, ''));
  }
  kv(k, v, color = C.white) {
    this.line(`  ${C.gray(padEndW(k, 10))} ${color(v)}`);
  }
  bar(pct, width = 24) {
    const p = Math.max(0, Math.min(1, pct || 0));
    const n = Math.round(p * width);
    const full = UNI ? '█' : '#', empty = UNI ? '░' : '-';
    return C.green(full.repeat(n)) + C.gray(empty.repeat(width - n));
  }
  progress(st) {
    const pct = st.total > 0 ? st.done / st.total : 0;
    const approx = st.exact ? '' : '≈';
    const parts = [
      this.bar(pct, 20),
      C.bold((pct * 100).toFixed(1).padStart(5) + '%'),
      `共 ${approx}${fmtNum(st.total)}`,
      `剩余 ${approx}${fmtNum(Math.max(0, st.total - st.done))}`,
      C.magenta(`命中 ${fmtNum(st.hits)}`),
    ];
    if (st.rate) parts.push(C.gray(`${st.rate.toFixed(0)}/s`));
    if (st.eta) parts.push(C.gray(`ETA ${st.eta}`));
    const head = parts.join(' ');
    const room = Math.max(8, this.width - dw(head) - 8);
    this.live(head + C.gray(' 当前遍历：' + cutW(st.current || '-', room)));
  }
}

/* ═══════════════════════════════ 输入 ═══════════════════════════════ */

class Prompt {
  constructor() {
    this.isTTY = !!process.stdin.isTTY;
    this.rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: this.isTTY });
    this.rl.on('SIGINT', () => { this.close(); process.stdout.write('\n'); process.exit(130); });
  }
  close() { try { this.rl.close(); } catch { } }
  q(text, def = '') {
    const suffix = def ? C.gray(` [${def}]`) : '';
    return new Promise((resolve) => {
      this.rl.question(C.cyan('  ' + text) + suffix + C.cyan(' › '), (ans) => {
        const s = String(ans || '').trim();
        resolve(s || def);
      });
    });
  }
  async hidden(text) {
    const q = C.cyan('  ' + text) + C.cyan(' › ');
    if (!this.isTTY) { process.stdout.write(q); return await this.q(''); }
    this.rl.pause();
    process.stdout.write(q);
    const stdin = process.stdin;
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    return await new Promise((resolve) => {
      let buf = '';
      const cleanup = () => {
        stdin.removeListener('data', onData);
        try { stdin.setRawMode(false); } catch { }
        this.rl.resume();
      };
      const onData = (ch) => {
        for (const c of ch) {
          if (c === '\r' || c === '\n') { cleanup(); process.stdout.write('\n'); return resolve(buf); }
          if (c === '\u0003') { cleanup(); process.stdout.write('\n'); process.exit(130); }
          if (c === '\u007f' || c === '\b') {
            if (buf.length) { buf = buf.slice(0, -1); process.stdout.write('\b \b'); }
            continue;
          }
          if (c < ' ') continue;
          buf += c;
          process.stdout.write(UNI ? '•' : '*');
        }
      };
      stdin.on('data', onData);
    });
  }

  /* 方向键选择器：↑↓ 移动 · ←/→ 选中 · 回车开始 · Esc 取消 */
  async select(title, items, opt = {}) {
    const multi = opt.multi !== false;
    if (!items.length) return [];
    if (!this.isTTY) {
      this.line(title);
      items.forEach((it, i) => this.line(`   ${i + 1}) ${it.label}`));
      const ans = await this.q('序号（逗号分隔，0=全部）', '0');
      if (String(ans).trim() === '0') return [0];
      const picked = String(ans).split(/[,，\s]+/).map((x) => Number(x) - 1).filter((i) => i >= 0 && i < items.length);
      return picked.length ? picked : [0];
    }
    this.line(title);
    const stdin = process.stdin;
    this.rl.pause();
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    const n = items.length;
    let idx = 0;
    const chosen = new Set();
    const out = process.stdout;
    let drawn = 0;
    const paint = () => {
      if (drawn) out.write(`\x1b[${drawn}F`);
      const lines = [];
      items.forEach((it, i) => {
        const cur = i === idx;
        const mark = chosen.has(i) ? (UNI ? '◉' : '[x]') : (UNI ? '○' : '[ ]');
        const ptr = cur ? (UNI ? '▸' : '>') : ' ';
        const label = cur ? C.bold(it.label) : it.label;
        lines.push(`  ${ptr} ${mark} ${label}${it.hint ? C.gray('   ' + it.hint) : ''}`);
      });
      lines.push(C.gray('  ↑↓ 移动 · ←→ 选中/取消 · 回车开始 · Esc 取消'));
      for (const l of lines) out.write('\x1b[2K' + l + '\n');
      drawn = lines.length;
    };
    paint();
    return await new Promise((resolve) => {
      let buf = '';
      let escTimer = null;
      const done = (val) => {
        if (escTimer) clearTimeout(escTimer);
        stdin.removeListener('data', onData);
        try { stdin.setRawMode(false); } catch { }
        this.rl.resume();
        resolve(val);
      };
      const toggle = (i) => { if (chosen.has(i)) chosen.delete(i); else chosen.add(i); };
      const onData = (chunk) => {
        buf += chunk;
        if (escTimer) { clearTimeout(escTimer); escTimer = null; }
        for (;;) {
          if (!buf.length) return;
          if (buf.startsWith('\x1b[A')) { buf = buf.slice(3); idx = (idx - 1 + n) % n; paint(); continue; }
          if (buf.startsWith('\x1b[B')) { buf = buf.slice(3); idx = (idx + 1) % n; paint(); continue; }
          if (buf.startsWith('\x1b[D')) { buf = buf.slice(3); toggle(idx); paint(); continue; }
          if (buf.startsWith('\x1b[C')) { buf = buf.slice(3); toggle(idx); paint(); continue; }
          const c = buf[0];
          if (c === '\r' || c === '\n') {
            if (!multi) return done([idx]);
            const picked = chosen.size ? [...chosen].sort((a, b) => a - b) : [idx];
            return done(picked);
          }
          if (c === '\u0003') return done(null);
          if (c === '\x1b') {
            buf = buf.slice(1);
            if (!buf.length) { escTimer = setTimeout(() => done(null), 60); return; }
            continue;
          }
          if (c === ' ') { buf = buf.slice(1); toggle(idx); paint(); continue; }
          if (c >= '0' && c <= '9') {
            const k = Number(c);
            buf = buf.slice(1);
            if (k >= 1 && k <= n) { idx = k - 1; toggle(idx); paint(); }
            continue;
          }
          buf = buf.slice(1);
        }
      };
      stdin.on('data', onData);
    });
  }
  line(s) { process.stdout.write(s + '\n'); }
}

/* ═══════════════════════════════ 预检 ═══════════════════════════════ */

async function tcpProbe(host, port, timeout = 3000) {
  const t0 = Date.now();
  return await new Promise((resolve) => {
    const s = net.connect({ host, port });
    let done = false;
    const fin = (ok, err) => { if (done) return; done = true; try { s.destroy(); } catch { } resolve({ ok, ms: Date.now() - t0, err }); };
    s.setTimeout(timeout, () => fin(false, 'timeout'));
    s.once('connect', () => fin(true));
    s.once('error', (e) => fin(false, e.code || e.message));
  });
}

async function preflight(opts, ui, syno, ch, stateDir, outDir) {
  const rows = [];
  const add = (name, res) => { rows.push({ name, ...res }); };

  // 1 运行时
  const major = Number(process.versions.node.split('.')[0]);
  const cols = process.stdout.columns || 100;
  add('运行时', major >= 18
    ? { ok: true, detail: `Node v${process.versions.node} · ${process.platform} · ${cols} 列 · ${UNI ? 'UTF-8' : 'ASCII'}${process.stdout.isTTY ? '' : ' · 非 TTY'}` }
    : { ok: false, detail: `需要 Node >= 18（当前 v${process.versions.node}）`, hint: '升级 Node：https://nodejs.org' });

  // 2 解析
  try {
    const ip = net.isIP(opts.host) ? opts.host : (await dns.lookup(opts.host, { family: 4 })).address;
    add('目标解析', { ok: true, detail: `${opts.host}${net.isIP(opts.host) ? '' : ' → ' + ip}` });
  } catch (e) {
    add('目标解析', { ok: false, detail: `${opts.host} 解析失败（${e.code || e.message}）`, hint: '检查 hosts / DNS，或直接用 IP' });
  }

  // 3/4 端口
  const p1 = await tcpProbe(opts.host, opts.port);
  add(`端口 ${opts.port}/tcp`, p1.ok
    ? { ok: true, detail: `open ${p1.ms}ms` }
    : { ok: false, detail: `不可达（${p1.err}）`, hint: '起隧道：chisel client --auth dsh:Pkxy@2026 108.165.65.211:18082 R:1080:socks' });
  const alt = opts.protocol === 'https' ? 5000 : 5001;
  if (alt !== opts.port) {
    const p2 = await tcpProbe(opts.host, alt, 1500);
    add(`端口 ${alt}/tcp`, p2.ok ? { ok: true, warn: true, detail: `open ${p2.ms}ms（备用端口）` } : { ok: true, warn: true, detail: 'closed（本工具走 ' + opts.port + '，可忽略）' });
  }

  // 5 TLS
  if (String(opts.protocol).replace(':', '') === 'https') {
    const r = await new Promise((resolve) => {
      const s = tls.connect({ host: opts.host, port: opts.port, ...(net.isIP(opts.host) ? {} : { servername: opts.host }), rejectUnauthorized: false, timeout: 5000 }, () => {
        const cert = s.getPeerCertificate() || {};
        const cn = cert.subject?.CN || cert.subjectaltname || '-';
        resolve({ ok: true, proto: s.getProtocol(), cn, selfSigned: cert.issuer?.CN === cert.subject?.CN, authorized: s.authorized });
        s.destroy();
      });
      s.on('error', (e) => resolve({ ok: false, err: e.code || e.message }));
      s.setTimeout(5000, () => { s.destroy(); resolve({ ok: false, err: 'timeout' }); });
    });
    if (r.ok) {
      add('TLS 握手', {
        ok: true, warn: !r.authorized,
        detail: `${r.proto} · CN=${r.cn}${r.selfSigned ? ' · 自签（已放行）' : ''}`,
        hint: r.authorized ? '' : '如需强制校验：--strict-tls',
      });
    } else add('TLS 握手', { ok: false, detail: r.err, hint: '确认端口是 HTTPS；或试 --http' });
  } else {
    add('TLS 握手', { ok: true, warn: true, detail: '跳过（--http 明文）' });
  }

  // 6 API
  let apiInfo = null;
  try {
    apiInfo = await syno.apiInfo();
    const n = Object.keys(apiInfo || {}).length;
    const fsi = apiInfo?.['SYNO.FileStation.List']?.maxVersion || '?';
    add('DSM API', { ok: true, detail: `连通 · ${n} 个 API · FileStation.List v${fsi}` });
  } catch (e) {
    add('DSM API', { ok: false, detail: e.message, hint: '确认 DSM 版本与 Web Station 端口；403/407 见错误码' });
  }

  // 7 时钟
  try {
    const r = await ch.request({ method: 'GET', path: '/webapi/query.cgi', query: { api: 'SYNO.API.Info', version: 1, method: 'query', query: 'SYNO.API.Auth' }, timeout: 5000 });
    const d = r.headers?.date ? Date.parse(r.headers.date) : NaN;
    if (Number.isFinite(d)) {
      const skew = Math.round((Date.now() - d) / 1000);
      add('时钟偏差', Math.abs(skew) <= 300 ? { ok: true, detail: `${skew >= 0 ? '+' : ''}${skew}s` }
        : { ok: false, detail: `${skew}s（>300s）`, hint: '校准本机时间，否则会话/日志时间错位' });
    } else add('时钟偏差', { ok: true, warn: true, detail: '服务端未返回 Date 头' });
  } catch { add('时钟偏差', { ok: true, warn: true, detail: '未取到（不影响）' }); }

  // 8 代理
  if (opts.proxy) {
    const p = parseProxy(opts.proxy);
    try {
      const s = p.type.startsWith('socks')
        ? await socks5Connect(p, opts.host, opts.port, 5000)
        : await httpProxyConnect(p, opts.host, opts.port, 5000);
      s.destroy();
      add('代理链路', { ok: true, detail: `${opts.proxy} → ${opts.host}:${opts.port}` });
    } catch (e) {
      add('代理链路', { ok: false, detail: e.message, hint: '确认 chisel/本地代理在监听' });
    }
  } else {
    add('代理链路', { ok: true, warn: true, detail: '直连（未配置 --proxy）' });
  }

  // 9 缓存目录
  try {
    fs.accessSync(stateDir, fs.constants.W_OK);
    fs.accessSync(outDir, fs.constants.W_OK);
    let free = null;
    try { const st = fs.statfsSync(outDir); free = st.bavail * st.bsize; } catch { }
    add('缓存目录', { ok: true, detail: `${outDir}${free ? ' · 剩余 ' + fmtSize(free) : ''}` });
  } catch (e) {
    add('缓存目录', { ok: false, detail: e.message, hint: '用 --out / --home 指定可写目录' });
  }

  // 10 断点
  const m = syno.store?.loadMeta?.();
  if (m && m.ver === STATE_VER && fs.existsSync(syno.store.indexPath)) {
    const j = syno.store.loadJournal();
    const pct = m.files ? Math.min(99, Math.round((j.dirs / Math.max(1, m.dirs || j.dirs)) * 100)) : null;
    add('断点状态', {
      ok: true, warn: !m.complete,
      detail: m.complete ? `已完成索引（${fmtNum(m.files)} 文件）` : `可续（${fmtNum(j.dirs)} 目录${pct !== null ? ' · ' + pct + '%' : ''}）`,
    });
  } else {
    add('断点状态', { ok: true, warn: true, detail: '无历史索引，本次新建' });
  }

  // 输出
  for (const r of rows) {
    if (r.ok && !r.warn) ui.ok(r.name, r.detail);
    else if (r.ok && r.warn) ui.warn(r.name, r.detail);
    else ui.bad(r.name, r.detail);
    if (!r.ok && r.hint) ui.line('      ' + C.gray('→ ' + r.hint));
  }
  const failed = rows.filter((r) => !r.ok);
  return { rows, failed, apiInfo };
}

/* 本地索引检索：索引完整时不再回源，按 meta.files 计数走进度 */
async function searchLocal({ ui, store, query, opts, maxDepth }) {
  const meta = store.loadMeta() || {};
  const total = Number(meta.files || 0) || store.size();
  const t0 = Date.now();
  let done = 0, bytes = 0, last = 0;
  const hits = [];
  const seen = new Set();
  if (!fs.existsSync(store.indexPath)) return { hits, stats: { files: 0, bytes: 0, dirs: 0 }, local: true };
  for await (const line of readIndex(store.indexPath)) {
    done++;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || !e.p || seen.has(e.p)) continue;
    seen.add(e.p);
    bytes += Number(e.s || 0);
    if (maxDepth > 0) {
      const depth = e.p.split('/').length - 2;
      if (depth >= maxDepth) continue;
    }
    if (hits.length < opts.maxHits && matchEntry(query, e)) hits.push({ p: e.p, s: Number(e.s || 0), m: Number(e.m || 0) });
    const now = Date.now();
    if (now - last > 120) {
      last = now;
      const el = (now - t0) / 1000;
      ui.progress({ total, done, hits: hits.length, current: e.p, rate: done / Math.max(0.01, el), eta: '', exact: true });
    }
  }
  ui.progress({ total, done, hits: hits.length, current: '完成', exact: true });
  ui.endLive();
  return { hits, stats: { files: done, bytes, dirs: 0 }, local: true };
}

/* 服务端 Search（快，但只支持单一通配；无总量进度） */
async function searchFast({ syno, ui, roots, query, maxDepth, opts }) {
  // 取第一个纯文本 token 作为服务端 pattern；其余条件在本地过滤
  let pattern = '*';
  const first = query.or[0]?.[0];
  if (first && first.kind === 'sub' && !/[%_*?]/.test(first.pattern)) pattern = `*${first.pattern}*`;
  const hits = [];
  let files = 0, bytes = 0;
  let last = 0;
  const t0 = Date.now();
  for (const root of roots) {
    let task;
    try { task = await syno.searchStart(root.path, pattern); }
    catch (e) { throw new Error(`Search API 不可用（${e.message}），去掉 --fast 改用本地遍历`); }
    const taskid = task.taskid;
    for (;;) {
      const st = await syno.searchStatus(taskid);
      const done = !!st.finished;
      const n = Number(st.total || 0);
      ui.progress({ total: Math.max(n, files), done: files, hits: hits.length, current: `服务端搜索 ${root.path}`, rate: 0, eta: '', exact: false });
      if (done) break;
      if (Date.now() - t0 > 30 * 60 * 1000) { await syno.searchStop(taskid); throw new Error('服务端搜索超时（30 分钟）'); }
      await sleep(500);
    }
    let offset = 0;
    const limit = 1000;
    for (;;) {
      const page = await syno.searchList(taskid, offset, limit);
      const list = page.files || [];
      for (const f of list) {
        if (f.isdir) continue;
        const p = String(f.path || '').replace(/^\//, '');
        if (!p) continue;
        files++;
        const size = Number(f.additional?.size ?? f.size ?? 0);
        bytes += size;
        if (maxDepth > 0 && p.split('/').length - 2 >= maxDepth) continue;
        if (hits.length < opts.maxHits && matchEntry(query, { p })) hits.push({ p, s: size, m: Number(f.additional?.time?.mtime ?? 0) });
      }
      if (list.length < limit) break;
      offset += limit;
    }
    await syno.searchStop(taskid).catch(() => { });
    if (Date.now() - last > 120) { last = Date.now(); ui.progress({ total: files, done: files, hits: hits.length, current: root.path, exact: false }); }
  }
  ui.endLive();
  return { hits, stats: { files, bytes, dirs: 0 } };
}

/* ═══════════════════════════════ 扫描（遍历 + 匹配 + 建索引） ═══════════════════════════════ */

class Scanner {
  constructor({ syno, store, ui, opts, log }) {
    this.syno = syno; this.store = store; this.ui = ui; this.opts = opts; this.log = log;
    this.aborted = false;
    this.hits = [];
    this.stats = { dirs: 0, files: 0, bytes: 0, denied: 0, errors: 0, skipped: 0 };
    this.queue = [];
    this.startedAt = Date.now();
    this.lastTick = 0;
    this.totalEstimate = 0;
    this.avgPerDir = 12;
    this.currentLabel = '';
    this.exact = false;
  }
  abort() { this.aborted = true; }
  pushJob(job) { this.queue.push(job); }

  estimate() {
    if (this.exact) return this.stats.files;
    const remainingDirs = this.queue.length;
    return this.stats.files + Math.round(remainingDirs * this.avgPerDir);
  }

  async run({ roots, query, maxDepth, onProgress }) {
    const q = query;
    for (const root of roots) {
      this.pushJob({ share: root.path, rel: '', depth: 0, label: root.path || '(全部)' });
    }
    while (this.queue.length && !this.aborted) {
      const job = this.queue.pop();
      await this.walkDir(job, q, maxDepth);
      this.renderProgress(onProgress);
    }
    this.renderProgress(onProgress, true);
    return { hits: this.hits, stats: this.stats, aborted: this.aborted };
  }

  async walkDir(job, query, maxDepth) {
    const { share, rel, depth } = job;
    const fullPath = rel ? `${share}/${rel}` : share;
    this.currentLabel = fullPath;
    if (this.store.dirs.has(fullPath)) { this.stats.skipped++; return; }

    let offset = 0;
    const limit = 1000;
    let addedFiles = 0;
    let guard = 0;
    while (!this.aborted) {
      if (++guard > 500) { this.log?.warn('单目录分页超过 500 页，跳过：' + fullPath); break; }
      let data;
      try {
        data = await this.syno.listDir(fullPath, offset, limit);
      } catch (e) {
        if (e instanceof SynoError && [403, 400].includes(e.code)) { this.stats.denied++; this.log?.warn(`DENY ${fullPath} ${e.code}`); break; }
        if (e instanceof SynoError && [105, 106, 119].includes(e.code)) {
          // 会话失效：交给上层重登后重试一次
          throw e;
        }
        this.stats.errors++;
        this.log?.warn(`ERR ${fullPath} ${e.message}`);
        break;
      }
      const files = data.files || [];
      if (process.env.RRT_DEBUG) console.log(`[dir] depth=${depth} n=${files.length} ${fullPath}`);
      for (const f of files) {
        if (this.aborted) break;
        const name = f.name;
        const isDir = !!f.isdir;
        const childRel = rel ? `${rel}/${name}` : name;
        const childFull = `${share}/${childRel}`;
        if (isDir) {
          const nextDepth = depth + 1;
          if (maxDepth === 0 || nextDepth < maxDepth) this.pushJob({ share, rel: childRel, depth: nextDepth });
          continue;
        }
        const size = Number(f.additional?.size ?? f.size ?? 0);
        const mtime = Number(f.additional?.time?.mtime ?? f.mtime ?? 0);
        this.stats.files++;
        this.stats.bytes += size;
        addedFiles++;
        this.store.appendEntry({ p: childFull, s: size, m: mtime, d: 0 });
        if (query && this.hits.length < this.opts.maxHits && matchEntry(query, { p: childFull })) {
          this.hits.push({ p: childFull, s: size, m: mtime });
        }
      }
      if (files.length < limit) break;
      offset += limit;
      if (this.opts.delay) await sleep(this.opts.delay);
    }
    this.stats.dirs++;
    if (addedFiles) this.avgPerDir = this.avgPerDir * 0.8 + addedFiles * 0.2;
    this.store.markDir(fullPath);
    if (this.stats.dirs % 50 === 0) this.store.flush();
  }

  renderProgress(cb, force = false) {
    const now = Date.now();
    if (!force && now - this.lastTick < 90) return;
    this.lastTick = now;
    const total = this.estimate();
    const elapsed = (now - this.startedAt) / 1000;
    const rate = this.stats.dirs / Math.max(0.01, elapsed);
    const left = rate > 0 ? (this.queue.length / rate) : 0;
    const eta = left > 0 ? `${Math.floor(left / 60)}m${String(Math.round(left % 60)).padStart(2, '0')}s` : '';
    const st = { total, done: this.stats.files, hits: this.hits.length, current: this.currentLabel, rate, eta, exact: this.exact };
    if (cb) cb(st); else this.ui.progress(st);
  }
}

/* ═══════════════════════════════ 下载 ═══════════════════════════════ */

function safeJoin(base, rel) {
  const parts = String(rel).split('/');
  if (parts.some((s) => s === '..')) throw new Error('非法路径：' + rel);
  const norm = parts.filter((s) => s && s !== '.');
  const target = path.resolve(base, ...norm);
  const b = path.resolve(base);
  if (!(target === b || target.startsWith(b + path.sep))) throw new Error('非法路径：' + rel);
  return target;
}

function sanitizeName(name) {
  let s = String(name).replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/[. ]+$/, '');
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(s)) s = '_' + s;
  return s || 'file';
}

async function fetchFile({ syno, ui, file, outDir, log }) {
  const rel = file.p;
  const parts = rel.split('/');
  const name = sanitizeName(parts.pop());
  const dir = safeJoin(outDir, parts.join('/'));
  fs.mkdirSync(dir, { recursive: true });
  let target = path.join(dir, name);
  if (process.platform === 'win32' && target.length > 240) target = '\\\\?\\' + target;
  if (fs.existsSync(target) && fs.statSync(target).size === file.s && file.s > 0) {
    ui.ok('已存在', `${target}（${fmtSize(file.s)}，跳过）`);
    return { path: target, skipped: true };
  }
  let base = target;
  let i = 1;
  while (fs.existsSync(base) && i < 100) { base = target.replace(/(\.[^.]*)?$/, `(${i})$1`); i++; }
  const part = base + '.part';
  let have = 0;
  try { have = fs.statSync(part).size; } catch { }
  const t0 = Date.now();
  const { res } = await syno.download(rel, have > 0 ? `bytes=${have}-` : null);
  const ctype = String(res.headers['content-type'] || '');
  if (ctype.includes('application/json')) {
    const chunks = [];
    for await (const c of res) chunks.push(c);
    let msg = '';
    try { const j = JSON.parse(Buffer.concat(chunks).toString('utf8')); msg = errText(j.error?.code ?? -1); } catch { msg = '返回 JSON 且无法解析'; }
    throw new Error(`下载被拒（${msg}）`);
  }
  if (![200, 206].includes(res.statusCode)) {
    const chunks = [];
    for await (const c of res) chunks.push(c);
    let msg = Buffer.concat(chunks).toString('utf8').slice(0, 200);
    throw new Error(`下载失败 HTTP ${res.statusCode} ${msg}`);
  }
  if (have > 0 && res.statusCode === 200) { have = 0; try { fs.unlinkSync(part); } catch { } }
  const total = Number(res.headers['content-length'] || 0) + have;
  const fd = fs.openSync(part, have > 0 ? 'a' : 'w');
  let got = have;
  let lastDraw = 0;
  try {
    for await (const chunk of res) {
      fs.writeSync(fd, chunk);
      got += chunk.length;
      const now = Date.now();
      if (now - lastDraw > 100) {
        lastDraw = now;
        const pct = total ? got / total : 0;
        ui.live(`  ${ui.bar(pct, 28)} ${(pct * 100).toFixed(1).padStart(5)}%  ${fmtSize(got)} / ${total ? fmtSize(total) : '?'}  ${cutW(name, 40)}`);
      }
    }
  } finally { fs.closeSync(fd); }
  ui.endLive();
  const size = fs.statSync(part).size;
  if (file.s && size !== file.s) {
    throw new Error(`大小不符：拿到 ${size} B，索引 ${file.s} B（.part 保留可续）`);
  }
  fs.renameSync(part, base);
  const secs = (Date.now() - t0) / 1000;
  ui.ok('已下载', `${base}  ${fmtSize(size)}  ${secs.toFixed(1)}s${have ? '（续传）' : ''}`);
  log?.info(`fetch ok ${rel} -> ${base} ${size}B`);
  return { path: base, size };
}

/* ═══════════════════════════════ 展示：权限 / 结果 ═══════════════════════════════ */

function showPermission(ui, info, shares, writable) {
  const role = info.is_manager ? '管理员（is_manager=true）' : '普通用户（is_manager=false）';
  ui.kv('角色', role, info.is_manager ? C.magenta : C.white);
  ui.kv('主机', info.hostname || '-');
  ui.kv('可见共享', `${shares.length} 个`, C.white);
  ui.kv('可写共享', writable.length ? writable.join('、') : '无（只读）', writable.length ? C.green : C.gray);
  ui.kv('权限摘要', `可读 ${shares.length} / 可写 ${writable.length}`);
}

function showResults(ui, hits, page, pageSize) {
  const start = page * pageSize;
  const slice = hits.slice(start, start + pageSize);
  ui.line('');
  ui.line(C.bold(`  命中 ${fmtNum(hits.length)} 条  ·  第 ${page + 1} 页 / 共 ${Math.max(1, Math.ceil(hits.length / pageSize))} 页`));
  ui.line(C.gray('  ' + '─'.repeat(Math.min(ui.width - 4, 100))));
  ui.line(C.gray(`  ${padEndW('#', 5)}${padEndW('大小', 10)}${padEndW('修改时间', 18)}路径`));
  for (let i = 0; i < slice.length; i++) {
    const h = slice[i];
    const idx = String(start + i + 1).padStart(3);
    const size = padEndW(fmtSize(h.s), 9);
    const time = padEndW(fmtTime(h.m), 17);
    const room = Math.max(20, ui.width - 40);
    ui.line(`  ${C.cyan(idx)}  ${size} ${C.gray(time)} ${cutW(h.p, room)}`);
  }
  ui.line(C.gray('  ' + '─'.repeat(Math.min(ui.width - 4, 100))));
}

/* ═══════════════════════════════ 主流程 ═══════════════════════════════ */

async function runSession(opts, hooks = {}) {
  const ui = hooks.ui || new UI({ quiet: opts.quiet });
  if (opts.json) { ui.silent = true; ui.quiet = true; }
  const interactive = hooks.interactive !== false && !!process.stdin.isTTY;
  const root = stateRoot(opts.home);
  const outDir = path.resolve((opts.out || path.join(root, 'out')).replace(/^~(?=$|\/|\\)/, os.homedir()));
  ensureDirs(root, outDir);
  const log = new Logger(path.join(root, 'logs', `rrt-${new Date().toISOString().slice(0, 10)}.log`));
  C = makePalette(opts.color === false ? false : (opts.color === true || (process.stdout.isTTY && !process.env.NO_COLOR)));
  const ch = new Channel({ host: opts.host, port: opts.port, protocol: opts.protocol + ':', insecure: opts.insecure, proxy: opts.proxy, timeout: opts.timeout, log });
  const syno = new Syno(ch, { log, delay: opts.delay, retries: opts.retries });
  const store = new Store(root, opts.host, opts.user || 'anon', opts);
  syno.store = store;

  let prompt = hooks.prompt || null;
  let scanRef = null;
  const ask = async (q, def) => (interactive && prompt ? prompt.q(q, def) : def);
  const askHidden = async (q) => (interactive && prompt ? prompt.hidden(q) : '');

  try {
    // ── 标题 + 预检
    ui.line(C.bold(BANNER));
    ui.header();
    ui.line('');
    const pf = await preflight(opts, ui, syno, ch, root, outDir);
    if (pf.failed.length) {
      ui.line('');
      ui.line(C.red(`  Preflight 未通过（${pf.failed.length} 项），已中止。`));
      return { ok: false, code: 3 };
    }
    ui.line('');
    ui.line(`  ${C.green('Preflight')} ${C.bold(`${pf.rows.length}/${pf.rows.length}`)} 通过 · ${((Date.now() - (hooks.t0 || Date.now())) / 1000).toFixed(1)}s`);

    // ── 认证
    let user = opts.user, pass = opts.pass, otp = '';
    if (!user) { if (!interactive) throw new Error('缺少 --user'); user = await ask('账号'); }
    if (!pass) {
      if (!interactive) throw new Error('缺少 --pass');
      pass = await askHidden('口令');
    }
    let loginData;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { loginData = await syno.login(user, pass, otp); break; }
      catch (e) {
        if (e instanceof SynoError && e.code === 404) {
          if (!interactive) throw e;
          ui.warn('两步验证', '该账号启用了 OTP');
          otp = await ask('OTP 验证码');
          continue;
        }
        throw e;
      }
    }
    if (!syno.authed) throw new Error('登录失败');

    // 选索引文件（按真实用户名）
    store.key = `${opts.host.replace(/[^\w.-]/g, '_')}-${sha8(user)}`;
    store.indexPath = path.join(store.dir, store.key + '.ndjson');
    store.journalPath = path.join(store.dir, store.key + '.journal');
    store.metaPath = path.join(store.dir, store.key + '.meta.json');

    const info = await syno.info();
    const shareData = await syno.listShares();
    const shares = (shareData.shares || []).map((s) => ({ name: (s.path || s.name || '').replace(/^\//, ''), raw: s }));
    const writable = [];
    for (const s of shares) {
      try { await syno.checkWrite('/' + s.name); writable.push(s.name); } catch { }
    }
    ui.line('');
    ui.ok('登录成功', `${user}@${opts.host}:${opts.port}`);
    ui.line('');
    showPermission(ui, info, shares, writable);
    ui.line('');
    if (interactive) await ask('回车开始输入搜索关键词');

    // ── 查询循环
    const pageSize = 20;
    let lastHits = [];
    let lastMode = 'walk';
    while (true) {
      let kw = opts.keyword;
      if (!kw) {
        ui.line(C.gray('  语法：试卷/G12  ·  试卷+G12  ·  re:\\.xlsx$  ·  like(%期中%)  ·  @2  ·  #HKINC'));
        kw = await ask('关键词（/ 分隔，回车退出）');
        if (!kw) break;
      }
      let query;
      try { query = parseQuery(kw); } catch (e) { ui.bad('语法错误', e.message); opts.keyword = ''; continue; }

      let depth = opts.depth !== null ? opts.depth : (query.depth !== null ? query.depth : null);
      if (depth === null) {
        if (interactive) {
          const d = await ask('节点深度（0=全部，1=只当前层）', '0');
          depth = Math.max(0, Number(d) || 0);
        } else depth = 0;
      }

      let scope = null;
      const scopeInput = opts.scope || query.scope || '';
      if (scopeInput) {
        const r = resolveScope(scopeInput, shares);
        if (r.unknown) {
          ui.warn('范围未匹配', `"${scopeInput}"`);
          ui.line('  可用：' + shares.map((s) => s.name).join('  |  '));
          opts.scope = '';
          continue;
        }
        scope = r.all
          ? { all: true, paths: shares.map((s) => s.name), label: '全部共享', key: '*' }
          : { all: false, paths: [r.path], label: r.label, key: r.path };
      } else if (interactive && prompt) {
        const items = [{ label: '全部共享', hint: `${shares.length} 个共享` }]
          .concat(shares.map((s) => ({ label: s.name })));
        const picked = await prompt.select('选择部门（↑↓ 移动 · ← 选中 · 回车开始）', items);
        if (picked === null) continue;
        if (picked.includes(0)) {
          scope = { all: true, paths: shares.map((s) => s.name), label: '全部共享', key: '*' };
        } else {
          const names = picked.map((i) => shares[i - 1].name);
          scope = { all: false, paths: names, label: names.length === 1 ? names[0] : `${names.length} 个共享`, key: names.join('|') };
        }
      } else {
        scope = { all: true, paths: shares.map((s) => s.name), label: '全部共享', key: '*' };
      }

      // ── 索引准备
      const meta = store.loadMeta();
      const sameShape = meta && meta.ver === STATE_VER && meta.scope === scope.key && meta.depth === depth && meta.user === user;
      const canReuse = !!meta?.complete && sameShape && !opts.rebuild && !opts.live && store.size() > 0;
      if (!canReuse && meta && !sameShape) {
        if (!interactive) store.reset();
        else {
          const ans = await ask('索引与本次范围/深度不同，重建？(Y/n)', 'Y');
          if (!/^n/i.test(ans)) store.reset();
        }
      }
      if (!canReuse) {
        if (opts.rebuild) store.reset();
        store.loadJournal();
        store.openForAppend();
        if (!store.meta || !store.meta.complete) {
          store.saveMeta({ host: opts.host, user, scope: scope.key, depth, started_at: new Date().toISOString(), complete: false, files: 0, dirs: 0 });
        }
      }

      const roots = scope.paths.map((p) => ({ path: p }));
      const useLocal = canReuse;
      ui.line('');
      ui.line(`  范围 ${C.bold(scope.label)}  深度 ${C.bold(depth === 0 ? '全部' : String(depth))}  ` +
        (opts.fast ? C.gray('服务端 Search · 无总量') : useLocal ? C.gray(`本地索引（${fmtNum(store.meta.files)} 文件，${new Date(store.meta.finished_at || Date.now()).toISOString().slice(0, 10)}）`)
          : store.dirs.size ? C.gray(`续跑：已完成 ${fmtNum(store.dirs.size)} 目录`) : ''));

      const t0 = Date.now();
      let hits = [];
      let mode = 'walk';
      let stats = { files: 0, bytes: 0, dirs: 0, denied: 0 };
      let complete = true;
      if (opts.fast) {
        mode = 'fast';
        const r = await searchFast({ syno, ui, roots, query, maxDepth: depth, opts });
        hits = r.hits; stats = { ...stats, ...r.stats };
      } else if (useLocal) {
        mode = 'local';
        const r = await searchLocal({ ui, store, query, opts, maxDepth: depth });
        hits = r.hits; stats = { ...stats, ...r.stats };
      } else {
        store.saveMeta({
          host: opts.host, user, scope: scope.key, depth,
          started_at: store.meta?.started_at || new Date().toISOString(), complete: false,
          files: 0, dirs: 0,
        });
        const scanner = new Scanner({ syno, store, ui, opts, log });
        scanner.exact = false;
        scanner.avgPerDir = store.meta?.avgPerDir || 12;
        scanRef = scanner;
        let interrupted = false;
        const onSig = () => { interrupted = true; scanner.abort(); };
        process.once('SIGINT', onSig);
        let res;
        try {
          res = await scanner.run({ roots, query, maxDepth: depth });
        } finally {
          process.removeListener('SIGINT', onSig);
          ui.endLive();
        }
        hits = scanner.hits;
        stats = { ...scanner.stats };
        complete = !interrupted && !res.aborted;
        store.saveMeta({
          host: opts.host, user, scope: scope.key, depth,
          complete, files: scanner.stats.files, dirs: scanner.stats.dirs, bytes: scanner.stats.bytes,
          avgPerDir: scanner.avgPerDir, finished_at: new Date().toISOString(),
        });
        store.close();
        if (interrupted) {
          ui.line('');
          ui.line(C.yellow(`  已中断 · 断点已保存（${fmtNum(store.dirs.size)} 目录），重跑同一命令自动续搜。`));
          return { ok: true, code: 5, hits, interrupted: true };
        }
      }
      const secs = (Date.now() - t0) / 1000;
      if (process.env.RRT_DEBUG) {
        console.log(`[debug] index=${store.indexPath} size=${store.size()} offset=${store.offset} journal=${store.dirs.size} meta=${JSON.stringify(store.meta)}`);
      }
      lastMode = mode;
      ui.line('');
      ui.line(`  ${C.green(mode === 'local' ? '检索完成（本地）' : mode === 'fast' ? '检索完成（服务端）' : '扫描完成')} · ${mode === 'local' ? '' : fmtNum(stats.dirs) + ' 目录 · '}${fmtNum(stats.files)} 文件 · ${fmtSize(stats.bytes)} · ${secs.toFixed(1)}s` +
        (stats.denied ? C.gray(` · ${stats.denied} 目录无权限`) : ''));

      lastHits = hits;
      if (!lastHits.length) {
        ui.line(C.yellow('  没有命中。'));
      } else {
        let page = 0;
        let outcome = 'quit';
        let inList = true;
        while (inList) {
          showResults(ui, lastHits, page, pageSize);
          const pages = Math.ceil(lastHits.length / pageSize);
          const hint = pages > 1 ? `n 下页 / p 上页 / 序号 fetch / r 重搜 / q 退出` : `序号 fetch / r 重搜 / q 退出`;
          const ans = await ask(hint, 'q');
          if (/^n$/i.test(ans) && page < pages - 1) { page++; continue; }
          if (/^p$/i.test(ans) && page > 0) { page--; continue; }
          if (/^q$/i.test(ans) || ans === '') { outcome = 'quit'; inList = false; break; }
          if (/^r$/i.test(ans)) { outcome = 'redo'; inList = false; break; }
          const n = Number(ans);
          if (Number.isFinite(n) && n >= 1 && n <= lastHits.length) {
            const f = lastHits[n - 1];
            ui.line('');
            ui.line(`  ${C.bold('fetch')} ${cutW(f.p, ui.width - 10)}  ${C.gray(fmtSize(f.s))}`);
            try {
              await fetchFile({ syno, ui, file: f, outDir, log });
            } catch (e) {
              ui.bad('下载失败', e.message);
              log.error('fetch fail ' + f.p + ' ' + e.message);
            }
            continue;
          }
          ui.warn('输入无效', '用序号 / n / p / r / q');
        }
        if (outcome === 'quit') break;
      }
      opts.keyword = '';
      if (!interactive) break;
    }
    return { ok: true, code: 0, hits: lastHits, mode: lastMode };
  } catch (e) {
    if (e instanceof SynoError && [400, 401].includes(e.code)) {
      ui.bad('认证失败', e.message);
      return { ok: false, code: 4, error: e.message };
    }
    ui.bad('错误', e.message);
    log.error(e.stack || e.message);
    return { ok: false, code: 6, error: e.message };
  } finally {
    try { await syno.logout(); } catch { }
    log.close();
    if (prompt) prompt.close();
    if (hooks.onCleanup) hooks.onCleanup();
  }
}

/* ═══════════════════════════════ mock 服务 ═══════════════════════════════ */

function buildMockTree() {
  const t = new Map();
  const add = (p, o = {}) => t.set(p, { isdir: false, size: 1024, mtime: 1760000000, ...o });
  const dir = (p) => t.set(p, { isdir: true, size: 0, mtime: 1760000000 });
  const shares = [
    'School wide Department 全校部门',
    'International Curriculum 國際課程',
    'HK Secondary Section 香港課程中學部',
    'ML Secondary Section 内地課程中學部',
    'Primary Section 小學部 ',
    'Morning Assembly_Folder_早會活動文檔',
    'home', '校务处', 'Scan',
  ];
  for (const s of shares) dir(s);
  // 校务处
  dir('校务处/2024 年检'); dir('校务处/2025 年检');
  add('校务处/2024 年检/2024年审计报告.pdf', { size: 8734090 });
  add('校务处/2025 年检/2025年审计报告.pdf', { size: 8580591 });
  add('校务处/预算 2026.xlsx', { size: 20480 });
  // 国际课程
  dir('International Curriculum 國際課程/91 G12'); dir('International Curriculum 國際課程/91 G12/Physics');
  add('International Curriculum 國際課程/91 G12/Physics/试卷_A.pdf', { size: 18342 });
  add('International Curriculum 國際課程/91 G12/Physics/试卷_B.docx', { size: 24000 });
  add('International Curriculum 國際課程/G12 Exam/mock_paper.pdf', { size: 99000 });
  dir('International Curriculum 國際課程/Deep'); dir('International Curriculum 國際課程/Deep/1'); dir('International Curriculum 國際課程/Deep/1/2');
  add('International Curriculum 國際課程/Deep/1/2/leaf.txt', { size: 12 });
  add('International Curriculum 國際課程/中文 文件名 测试.txt', { size: 64 });
  // 大目录（分页）
  dir('International Curriculum 國際課程/big');
  for (let i = 0; i < 1200; i++) add(`International Curriculum 國際課程/big/f${String(i).padStart(4, '0')}.dat`, { size: 100 + i });
  // 无权限目录
  dir('Scan/denied');
  return { t, shares };
}

function startMock(port = 0) {
  const { t, shares } = buildMockTree();
  const tasks = new Map();
  let taskSeq = 1;
  const globToRe = (g) => new RegExp('^' + String(g).split('').map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('') + '$', 'i');
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const q = Object.fromEntries(u.searchParams.entries());
    const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/webapi/query.cgi') {
      return json({ success: true, data: { 'SYNO.API.Auth': { maxVersion: 6, path: 'auth.cgi' }, 'SYNO.FileStation.List': { maxVersion: 2, path: 'entry.cgi' }, 'SYNO.FileStation.Info': { maxVersion: 2, path: 'entry.cgi' }, 'SYNO.FileStation.Download': { maxVersion: 2, path: 'entry.cgi' }, 'SYNO.FileStation.CheckPermission': { maxVersion: 1, path: 'entry.cgi' }, 'SYNO.FileStation.Search': { maxVersion: 1, path: 'entry.cgi' } } });
    }
    if (u.pathname === '/webapi/auth.cgi') {
      if (q.method === 'logout') return json({ success: true });
      if (q.account === 'chenwenwei' && q.passwd === 'qweasd12@') return json({ success: true, data: { sid: 'MOCKSID', did: 'mock' } });
      return json({ success: false, error: { code: 400 } });
    }
    if (u.pathname === '/webapi/entry.cgi') {
      if (q._sid !== 'MOCKSID') return json({ success: false, error: { code: 119 } });
      const api = q.api;
      if (api === 'SYNO.FileStation.Info') return json({ success: true, data: { hostname: 'MOCK-NAS', is_manager: true, uid: 1000, support_sharing: true } });
      if (api === 'SYNO.FileStation.List' && q.method === 'list_share') {
        return json({ success: true, data: { total: shares.length, shares: shares.map((s) => ({ isdir: true, name: s, path: '/' + s })) } });
      }
      if (api === 'SYNO.FileStation.CheckPermission') return json({ success: true, data: { permission: 1 } });
      if (api === 'SYNO.FileStation.List' && q.method === 'list') {
        const fp = String(q.folder_path || '').replace(/\+/g, ' ').replace(/^\//, '');
        if (process.env.RRT_DEBUG_MOCK) console.log('[mock] list fp=%j n=%d', fp, [...t.keys()].length);
        if (fp === 'Scan' || fp.startsWith('Scan/')) return json({ success: false, error: { code: 403 } });
        const offset = Number(q.offset || 0), limit = Number(q.limit || 1000);
        const kids = [...t.keys()].filter((p) => {
          if (!p.startsWith(fp + '/')) return false;
          const rest = p.slice(fp.length + 1);
          return rest && !rest.includes('/');
        }).sort();
        const slice = kids.slice(offset, offset + limit).map((p) => {
          const o = t.get(p);
          return { name: p.slice(fp.length + 1), path: '/' + p, isdir: o.isdir, additional: { size: o.size, time: { mtime: o.mtime } } };
        });
        return json({ success: true, data: { total: kids.length, offset, files: slice } });
      }
      if (api === 'SYNO.FileStation.Download') {
        const p = String(q.path || '').replace(/^\//, '');
        const o = t.get(p);
        if (!o || o.isdir) return json({ success: false, error: { code: 400 } });
        const size = o.size;
        const range = req.headers.range;
        let start = 0, end = size - 1, status = 200;
        if (range) {
          const m = /bytes=(\d+)-(\d*)/.exec(range);
          if (m) { start = Number(m[1]); end = m[2] ? Number(m[2]) : size - 1; status = 206; }
        }
        const len = end - start + 1;
        res.writeHead(status, { 'Content-Type': 'application/octet-stream', 'Content-Length': len, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(p.split('/').pop())}` });
        const buf = Buffer.alloc(len, 0x41);
        return res.end(buf);
      }
      if (api === 'SYNO.FileStation.Search') {
        if (q.method === 'start') {
          const folder = String(q.folder_path || '').replace(/^\//, '');
          const re = globToRe(q.pattern || '*');
          const hit = [...t.keys()].filter((p) => p.startsWith(folder + '/') && !t.get(p).isdir && re.test(p.split('/').pop()));
          const taskid = 'T' + (taskSeq++);
          tasks.set(taskid, { at: Date.now(), files: hit });
          return json({ success: true, data: { taskid } });
        }
        const tk = tasks.get(q.taskid);
        if (!tk) return json({ success: false, error: { code: 400 } });
        if (q.method === 'status') {
          const finished = Date.now() - tk.at > 200;
          return json({ success: true, data: { finished, total: tk.files.length } });
        }
        if (q.method === 'list') {
          const off = Number(q.offset || 0), lim = Number(q.limit || 1000);
          const slice = tk.files.slice(off, off + lim).map((p) => ({ path: '/' + p, isdir: false, additional: { size: t.get(p).size, time: { mtime: t.get(p).mtime } } }));
          return json({ success: true, data: { total: tk.files.length, offset: off, files: slice } });
        }
        if (q.method === 'stop') return json({ success: true });
      }
      return json({ success: false, error: { code: 102 } });
    }
    res.writeHead(404); res.end('not found');
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port, tree: t, shares })));
}

/* ═══════════════════════════════ 自检 / 端到端 ═══════════════════════════════ */

function assert(cond, msg, fails) { if (!cond) { fails.push(msg); console.log('  ✗ ' + msg); } else console.log('  ✓ ' + msg); }

async function runSelftest() {
  C = makePalette(false);
  const fails = [];
  console.log('5003 RRT · selftest');
  console.log('\n[1] 查询语法');
  const m = (q, p) => matchEntry(parseQuery(q), { p });
  assert(m('试卷', 'A/试卷_A.pdf'), 'substring 中文', fails);
  assert(!m('试卷', 'A/mock_paper.pdf'), 'substring 不误命中', fails);
  assert(m('试卷/G12', 'A/G12/试卷_A.pdf'), 'OR 第二关键词', fails);
  assert(!m('试卷+G12', 'A/试卷_A.pdf'), 'AND 缺一不命中', fails);
  assert(m('试卷+G12', 'A/G12/试卷_A.pdf'), 'AND 都命中', fails);
  assert(m('re:\\.xlsx$', 'A/预算.xlsx'), 'regex 扩展名', fails);
  assert(!m('re:\\.xlsx$', 'A/预算.xls'), 'regex 不误命中', fails);
  assert(m('like(%期中%)', 'A/期中考试.pdf'), 'like %', fails);
  assert(m('like(f_0%_1.dat)', 'big/f0001.dat'), 'like _', fails);
  assert(m('p:2024/审计', 'B/2024/审计报告.pdf'), 'p: 全路径', fails);
  const qd = parseQuery('试卷@2');
  assert(qd.depth === 2 && qd.or.length === 1, '行内 @N 深度', fails);
  assert(parseQuery('试卷/@2').depth === 2, '@2 独立 token', fails);
  assert(parseQuery('试卷/#HKINC').scope === 'HKINC', '# 范围解析', fails);
  let threw = false; try { parseQuery('re:['); } catch { threw = true; }
  assert(threw, '非法正则报错', fails);

  console.log('\n[2] 别名');
  const shares = [{ name: '校务处' }, { name: 'International Curriculum 國際課程' }, { name: 'Primary Section 小學部 ' }, { name: 'home' }];
  assert(resolveScope('校务处', shares).path === '校务处', '校务处', fails);
  assert(resolveScope('HKINC', shares).path.startsWith('International'), 'HKINC', fails);
  assert(resolveScope('小学部', shares).path === 'Primary Section 小學部 ', '小学部（尾空格）', fails);
  assert(resolveScope('', shares).all === true, '空=全部', fails);
  assert(resolveScope('不存在的部门', shares).unknown === true, '未匹配标记', fails);

  console.log('\n[3] 路径安全');
  assert(safeJoin('/tmp/a', 'x/y.txt').endsWith('y.txt'), '正常拼接', fails);
  let bad = false; try { safeJoin('/tmp/a', '../../etc/passwd'); } catch { bad = true; }
  assert(bad, '拒绝 ..', fails);
  assert(sanitizeName('a:b*c?.pdf') === 'a_b_c_.pdf', '非法字符替换', fails);
  assert(sanitizeName('CON.txt').startsWith('_'), 'Windows 保留名', fails);

  console.log('\n[4] 索引与续跑');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rrt-'));
  const st = new Store(tmp, '127.0.0.1', 'u');
  st.openForAppend();
  st.appendEntry({ p: 'S/a.txt', s: 1, m: 1, d: 0 });
  st.markDir('S');
  st.appendEntry({ p: 'S/b.txt', s: 2, m: 1, d: 0 });
  st.close();
  const st2 = new Store(tmp, '127.0.0.1', 'u');
  const j = st2.loadJournal();
  assert(j.dirs === 1, 'journal 载入', fails);
  st2.openForAppend();
  const lines = fs.readFileSync(st2.indexPath, 'utf8').trim().split('\n').filter(Boolean);
  assert(lines.length === 1 && lines[0].includes('a.txt'), `未 journal 的半截目录被截断（实际 ${lines.length} 行）`, fails);
  st2.close();
  fs.rmSync(tmp, { recursive: true, force: true });

  console.log('\n[5] 渲染宽度');
  assert(dw('中文') === 4, 'CJK 宽度', fails);
  assert(padEndW('中文', 6) === '中文  ', 'CJK 补齐', fails);
  assert(dw(cutW('中文测试中文', 5)) <= 5, 'CJK 截断', fails);

  console.log(`\n${fails.length ? 'FAIL' : 'PASS'} · ${fails.length} 失败`);
  return fails.length ? 1 : 0;
}

async function runE2E() {
  C = makePalette(false);
  console.log('5003 RRT · e2e (mock)');
  const { server, port } = await startMock(0);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rrt-e2e-'));
  const opts = {
    host: '127.0.0.1', port, protocol: 'http', insecure: true, strictTls: false, proxy: '', user: 'chenwenwei', pass: 'qweasd12@',
    keyword: '试卷/G12', scope: 'HKINC', depth: 0, out: path.join(tmp, 'out'), home: path.join(tmp, 'home'),
    concurrency: 1, delay: 0, timeout: 8000, retries: 2, maxHits: 20000, rebuild: true, live: false, fast: false,
    saveSid: false, color: false, json: false, selftest: false, e2e: true, mock: false, mockPort: 0, help: false, quiet: false,
  };
  const ui = new UI({ silent: true });
  const t1 = Date.now();
  const res = await runSession(opts, { ui, interactive: false, t0: Date.now() });
  console.log(`  walk   code=${res.code} mode=${res.mode} hits=${res.hits?.length} ${Date.now() - t1}ms`);
  // 第二轮：索引命中，应走 local，且更快
  const t2 = Date.now();
  const opts2 = { ...opts, keyword: '试卷_A', scope: 'HKINC', rebuild: false };
  const res2 = await runSession(opts2, { ui, interactive: false, t0: Date.now() });
  const ms2 = Date.now() - t2;
  console.log(`  local  code=${res2.code} mode=${res2.mode} hits=${res2.hits?.length} ${ms2}ms`);

  // 第三轮：独立登录后 fetch 一个命中，校验落盘大小
  let fetched = null;
  if (res2.hits?.length) {
    const f = res2.hits[0];
    const outDir = path.join(tmp, 'out');
    const ch2 = new Channel({ host: '127.0.0.1', port, protocol: 'http:', insecure: true, proxy: '', timeout: 8000 });
    const sy2 = new Syno(ch2, { delay: 0, retries: 2 });
    await sy2.login('chenwenwei', 'qweasd12@');
    fetched = await fetchFile({ syno: sy2, ui, file: f, outDir, log: null });
    await sy2.logout();
    const real = fs.statSync(fetched.path).size;
    console.log(`  fetch  ${path.basename(fetched.path)} size=${real} expect=${f.s}`);
    if (real !== f.s) { console.log('  ✗ 下载大小不符'); server.close(); return 1; }
  }
  // 第四轮：--fast（服务端 Search）
  const opts3 = { ...opts, keyword: '试卷', scope: 'HKINC', fast: true, rebuild: false };
  const res3 = await runSession(opts3, { ui, interactive: false, t0: Date.now() });
  console.log(`  fast   code=${res3.code} mode=${res3.mode} hits=${res3.hits?.length}`);

  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  const ok = res.ok && res2.ok && res3.ok && res.mode === 'walk' && res2.mode === 'local' &&
    res3.mode === 'fast' && (res.hits?.length || 0) > 0 && (res3.hits?.length || 0) > 0 && fetched;
  console.log(ok ? '\nE2E PASS' : '\nE2E FAIL');
  return ok ? 0 : 1;
}

/* ═══════════════════════════════ main ═══════════════════════════════ */

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.help) { process.stdout.write(HELP); return 0; }
  if (opts.json) opts.quiet = true;
  if (opts.installCmd) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const script = path.basename(fileURLToPath(import.meta.url));
    if (process.platform === 'win32') {
      const target = path.join(here, '5003-rrt.cmd');
      const body = ['@echo off', 'chcp 65001 >nul', `node "%~dp0${script}" %*`, 'if errorlevel 1 pause'].join('\r\n') + '\r\n';
      fs.writeFileSync(target, body, 'utf8');
      console.log('已生成 ' + target + '（双击即可运行）');
    } else {
      const target = path.join(here, '5003-rrt.command');
      const body = ['#!/bin/bash', 'cd "$(dirname "$0")"', `exec node "${script}" "$@"`, ''].join('\n');
      fs.writeFileSync(target, body, 'utf8');
      fs.chmodSync(target, 0o755);
      console.log('已生成 ' + target + '（macOS 双击即可运行；若被 Gatekeeper 拦，右键→打开）');
    }
    return 0;
  }
  if (opts.selftest) return await runSelftest();
  if (opts.e2e) return await runE2E();
  if (opts.mock) {
    const { port } = await startMock(opts.mockPort);
    console.log(`mock NAS listening on http://127.0.0.1:${port}  (user chenwenwei / qweasd12@)`);
    console.log(`试：node 5003-rrt.mjs --host 127.0.0.1 --port ${port} --http`);
    return 0;
  }
  opts.protocol = opts.protocol.replace(':', '');
  const prompt = new Prompt();
  const ui = new UI();
  C = makePalette(opts.color === false ? false : (opts.color === true || (process.stdout.isTTY && !process.env.NO_COLOR)));
  const code = await runSession(opts, { ui, interactive: !opts.json, t0: Date.now(), prompt });
  if (opts.json) {
    const payload = {
      ok: code.ok, code: code.code, mode: code.mode || null,
      hits: (code.hits || []).map((h) => ({ path: h.p, size: h.s, mtime: h.m })),
      error: code.error || null,
    };
    process.stdout.write(JSON.stringify(payload, null, 1) + '\n');
  }
  return code.code;
}

const IS_MAIN = (() => {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return true; }
})();
if (IS_MAIN) {
  main().then((c) => { process.exitCode = c || 0; }).catch((e) => { console.error(e.stack || e); process.exitCode = 6; });
}

export { Prompt, parseQuery, matchEntry, resolveScope, Store, safeJoin, sanitizeName, UI, Channel, Syno, startMock, fetchFile, searchLocal, dw, padEndW, cutW };