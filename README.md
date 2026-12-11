# 5003 RRT File Search Tool

单文件、零依赖的 DSM File Station 只读检索工具。支持关键词 / 正则 / `like()` / 节点深度 / 部门选择，带进度条、断点续搜、断点续传下载。

- 运行环境：Node ≥ 18（安装器会在缺失时自动装便携版）
- 平台：Windows / macOS / Linux
- 安全：只调用只读 API（info / list / download / checkpermission / search），不写目标；口令不落盘

## 下载（离线包，内置 Node 运行时）`n`nhttps://github.com/Samwang-afk/5003-rrt/releases/latest`n`n| 平台 | 文件 | 说明 |`n|---|---|---|`n| Windows x64 | `5003-rrt-windows-x64.zip` | 解压双击 `5003-rrt.cmd` |`n| macOS ARM64 | `5003-rrt-macos-arm64.tar.gz` | 解压双击 `安装.command`（可在 Mac 上用 `make-dmg.sh` 转 dmg） |`n`n## 一条命令安装

把 `<OWNER>/<REPO>` 换成你发布后的仓库路径。

**macOS / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/<OWNER>/<REPO>/main/install.sh | bash
```

**Windows（PowerShell）**

```powershell
irm https://raw.githubusercontent.com/<OWNER>/<REPO>/main/install.ps1 | iex
```

两个安装器做同样的事：检测 Node（缺失则下载便携版并校验官方 SHA256）→ 下载 `5003-rrt.mjs` → 按 `SHA256SUMS` 校验 → 生成启动器 → 配 PATH → 跑 `--selftest`。装完直接敲 `5003-rrt`。

**npm（发布后）**

```bash
npx 5003-rrt@latest
```

## 发布（一次性）

```bash
gh auth login -h github.com          # 当前 keyring 里的 token 已失效，需要重登
cd dist
git init -b main
git add -A
git commit -m "5003 RRT v1.0.0"
gh repo create <OWNER>/<REPO> --public --source=. --push
```

> 仓库里默认带内网地址 `10.98.90.51` 与"16.4T"字样。要公开就先改掉：
> `--host` 默认值改成 `127.0.0.1`，或让工具读 `RRT_HOST` 环境变量。私有仓库则无所谓。

## 手动安装（不走安装器）

```bash
curl -fLO https://raw.githubusercontent.com/<OWNER>/<REPO>/main/5003-rrt.mjs
node 5003-rrt.mjs --selftest
node 5003-rrt.mjs
```

## 用法速览

```bash
5003-rrt                       # 交互：账号 → 权限 → 关键词 → 深度 → 部门（↑↓/←/回车）
5003-rrt --help
5003-rrt --selftest            # 离线自检
5003-rrt --e2e                 # 内置 mock 端到端
5003-rrt --json --keyword 试卷 --scope HKINC --depth 0   # 机器可读
```

检索语法：`试卷/G12`（OR）、`试卷+G12`（AND）、`re:\.xlsx$`、`like(%期中%)`、`p:2024/审计`、`@2`（深度）、`#HKINC`（范围）。

## 校验

```bash
sha256sum -c SHA256SUMS   # macOS: shasum -a 256 -c SHA256SUMS
```

## 许可

MIT
