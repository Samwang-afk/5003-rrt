#!/usr/bin/env bash
# 5003 RRT · macOS / Linux 一键安装
#   curl -fsSL https://raw.githubusercontent.com/Samwang-afk/5003-rrt/main/install.sh | bash
# 可选：RRT_BASE_URL=http://127.0.0.1:8080 RRT_INSTALL_DIR=/tmp/rrt ./install.sh
set -euo pipefail

BASE_URL="${RRT_BASE_URL:-https://raw.githubusercontent.com/Samwang-afk/5003-rrt/main}"
INSTALL_DIR="${RRT_INSTALL_DIR:-$HOME/.local/share/5003-rrt}"
BIN_DIR="${RRT_BIN_DIR:-$HOME/.local/bin}"
NODE_VERSION="${RRT_NODE_VERSION:-v22.14.0}"

# schannel 版 curl（Windows/Git-bash）需要关掉吊销检查，否则偶发握手失败
CURL_OPTS=""
if curl --ssl-no-revoke --version >/dev/null 2>&1; then CURL_OPTS="--ssl-no-revoke"; fi
FETCH="curl -fsSL --retry 3 --retry-delay 2 $CURL_OPTS"

c_ok="\033[32m"; c_warn="\033[33m"; c_err="\033[31m"; c_dim="\033[90m"; c_off="\033[0m"
if [ ! -t 1 ]; then c_ok=""; c_warn=""; c_err=""; c_dim=""; c_off=""; fi
say() { printf "  [%s] %b\n" "$1" "$2"; }
ok()  { printf "  [${c_ok}ok${c_off}] %s\n" "$1"; }
warn(){ printf "  [${c_warn}!${c_off}]  %s\n" "$1"; }
die() { printf "  [${c_err}x${c_off}]  %s\n" "$1"; exit 1; }

BASE_URL="${BASE_URL%/}"
echo
echo "  5003 RRT File Search Tool · installer"
echo "  target: $INSTALL_DIR"
echo

mkdir -p "$INSTALL_DIR" "$BIN_DIR"

# ── 1. Node
NODE_BIN=""
if command -v node >/dev/null 2>&1; then
  v="$(node -e 'process.stdout.write(process.versions.node)' 2>/dev/null || echo 0)"
  major="${v%%.*}"
  if [ "$major" -ge 18 ] 2>/dev/null; then NODE_BIN="$(command -v node)"; ok "使用系统 Node v$v"; fi
fi

if [ -z "$NODE_BIN" ]; then
  os="$(uname -s)"; arch="$(uname -m)"
  case "$os" in
    Darwin) plat="darwin" ;;
    Linux)  plat="linux" ;;
    *) die "不支持的系统：$os（可手动装 Node 18+ 后重跑）" ;;
  esac
  case "$arch" in
    arm64|aarch64) cpu="arm64" ;;
    x86_64|amd64)  cpu="x64" ;;
    *) die "不支持的架构：$arch" ;;
  esac
  pkg="node-${NODE_VERSION}-${plat}-${cpu}"
  root="$INSTALL_DIR/$pkg"
  NODE_BIN="$root/bin/node"
  if [ ! -x "$NODE_BIN" ]; then
    say ".." "下载便携 Node ${NODE_VERSION} (${plat}-${cpu})"
    url="https://nodejs.org/dist/${NODE_VERSION}/${pkg}.tar.gz"
    tmp="$(mktemp -t rrt-node).tar.gz"
    $FETCH "$url" -o "$tmp" || die "下载 Node 失败：$url"
    # 尽力校验官方 SHASUMS256.txt
    if sums="$($FETCH "https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt" 2>/dev/null)"; then
      want="$(printf '%s\n' "$sums" | grep " ${pkg}.tar.gz$" | awk '{print $1}' | head -1)"
      if [ -n "$want" ]; then
        got="$(if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$tmp" | sed 's/^\\//' | cut -c1-64; else sha256sum "$tmp" | cut -c1-64; fi)"
        [ "$want" = "$got" ] || die "Node 安装包校验失败（期望 $want，实际 $got）"
        ok "Node 安装包 SHA256 校验通过"
      fi
    else
      warn "跳过 Node 包校验（取不到 SHASUMS256.txt）"
    fi
    tar -xzf "$tmp" -C "$INSTALL_DIR"
    rm -f "$tmp"
  fi
  [ -x "$NODE_BIN" ] || die "便携 Node 安装失败：$NODE_BIN 不存在"
  ok "便携 Node 就绪：$NODE_BIN"
fi

# ── 2. 下载
MJS="$INSTALL_DIR/5003-rrt.mjs"
say ".." "下载 5003-rrt.mjs"
$FETCH "$BASE_URL/5003-rrt.mjs" -o "$MJS" || die "下载工具失败：$BASE_URL/5003-rrt.mjs"

# ── 3. 校验
say ".." "校验 SHA256"
if sums="$($FETCH "$BASE_URL/SHA256SUMS" 2>/dev/null)"; then
  want="$(printf '%s\n' "$sums" | grep "5003-rrt.mjs$" | awk '{print $1}' | head -1)"
  if [ -n "${want:-}" ]; then
    got="$("$NODE_BIN" -e "const c=require('crypto'),f=require('fs');process.stdout.write(c.createHash('sha256').update(f.readFileSync(process.argv[1])).digest('hex'))" "$MJS")"
    if [ "$want" != "$got" ]; then rm -f "$MJS"; die "校验失败：期望 $want，实际 $got"; fi
    ok "SHA256 一致：$(printf '%s' "$got" | cut -c1-16)…"
  else
    warn "SHA256SUMS 里没有 5003-rrt.mjs 条目，跳过"
  fi
else
  warn "取不到 SHA256SUMS，跳过校验"
fi

# ── 4. 启动器
cat > "$BIN_DIR/5003-rrt" <<EOF
#!/usr/bin/env bash
exec "$NODE_BIN" "$MJS" "\$@"
EOF
chmod +x "$BIN_DIR/5003-rrt"
ok "启动器：$BIN_DIR/5003-rrt"

# ── 5. PATH
add_path_line() {
  local rc="$1"
  [ -f "$rc" ] || return 0
  grep -q "5003-rrt-path" "$rc" 2>/dev/null && return 0
  printf '\n# 5003-rrt-path\nexport PATH="%s:$PATH"\n' "$BIN_DIR" >> "$rc"
  ok "已写入 $rc"
}
case ":$PATH:" in
  *":$BIN_DIR:"*) ok "PATH 已包含 $BIN_DIR" ;;
  *)
    add_path_line "$HOME/.zshrc"
    add_path_line "$HOME/.bashrc"
    add_path_line "$HOME/.profile"
    export PATH="$BIN_DIR:$PATH"
    ;;
esac

# ── 6. 自检
if [ "${RRT_SKIP_SELFTEST:-0}" != "1" ]; then
  say ".." "运行自检"
  if ! "$NODE_BIN" "$MJS" --selftest >/dev/null; then die "自检未通过"; fi
  ok "自检通过"
fi

echo
printf "  安装完成。新开终端后直接运行：\n"
printf "    5003-rrt\n"
printf "  ${c_dim}或立刻试：%s %s --help${c_off}\n" "$NODE_BIN" "$MJS"
echo
