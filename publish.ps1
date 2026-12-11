<#
  5003 RRT · 一键发布到 GitHub（走 curl，绕开系统代理）
  用法：
    $env:GH_TOKEN = 'ghp_xxx'
    .\publish.ps1 [-Public] [-Repo 5003-rrt] [-Owner Samwang-afk]
  权限要求（二选一）：
    classic token  → 勾选 repo
    fine-grained   → Administration:Read&Write（建库）+ Contents:Read&Write（推送）
#>
param(
  [string]$Owner = "",
  [string]$Repo = "5003-rrt",
  [switch]$Public,
  [string]$Branch = "main"
)

$ErrorActionPreference = "Stop"
function Say([string]$tag, [string]$msg, [string]$color) {
  if (-not $color) { $color = "Gray" }
  Write-Host ("  [{0}] {1}" -f $tag, $msg) -ForegroundColor $color
}
function Die([string]$msg) { Write-Host ("  [x] " + $msg) -ForegroundColor Red; exit 1 }

$token = $env:GH_TOKEN
if (-not $token) { Die "先设置 `$env:GH_TOKEN（classic 勾 repo；fine-grained 需 Administration+Contents 写权限）" }

# 统一绕代理：本机 7897 代理对 github 返回 403
$env:NO_PROXY = "github.com,api.github.com,raw.githubusercontent.com,codeload.github.com"
$env:HTTPS_PROXY = ""; $env:HTTP_PROXY = ""; $env:ALL_PROXY = ""
$env:GIT_TERMINAL_PROMPT = "0"

function Api([string]$path, [string]$method = "GET", $body = $null) {
  $a = @('--noproxy', '*', '-sS', '--max-time', '40', '-X', $method,
    '-H', "Authorization: Bearer $token",
    '-H', 'Accept: application/vnd.github+json',
    '-H', 'X-GitHub-Api-Version: 2022-11-28',
    '-H', 'User-Agent: 5003-rrt-publish',
    '-w', "`n%{http_code}")
  if ($body) { $a += @('-H', 'Content-Type: application/json', '-d', ($body | ConvertTo-Json -Depth 5 -Compress)) }
  $a += "https://api.github.com$path"
  $raw = (& curl.exe @a) -join "`n"
  $i = $raw.LastIndexOf("`n")
  if ($i -lt 0) { return @{ code = 0; text = $raw } }
  return @{ code = [int]$raw.Substring($i + 1).Trim(); text = $raw.Substring(0, $i) }
}

Say ".." "校验 token"
$r = Api "/user"
if ($r.code -ne 200) { Die ("token 无效或网络不通（HTTP " + $r.code + "）：" + ($r.text -replace '\s+', ' ').Substring(0, [Math]::Min(160, $r.text.Length))) }
$me = $r.text | ConvertFrom-Json
if (-not $Owner) { $Owner = $me.login }
Say "ok" ("身份：" + $me.login) "Green"

$r = Api "/user/repos?per_page=100"
if ($r.code -eq 200) {
  $repos = @($r.text | ConvertFrom-Json)
  if ($repos.Count -eq 0) { Say "!" "token 看不到任何仓库 —— 大概率缺 Contents/Administration 权限" "Yellow" }
  else { Say "ok" ("可见仓库 " + $repos.Count + " 个") "Green" }
} else {
  Say "!" ("列仓库失败 HTTP " + $r.code) "Yellow"
}

$slug = "$Owner/$Repo"
$r = Api "/repos/$slug"
$exists = ($r.code -eq 200)

Push-Location $PSScriptRoot
try {
  if (-not (Test-Path .git)) { Die "当前目录不是 git 仓库（应在 dist/ 下）" }
  $remote = "https://github.com/$slug.git"
  if ((git remote 2>$null) -contains "origin") { git remote set-url origin $remote } else { git remote add origin $remote }

  if (-not $exists) {
    Say ".." ("创建仓库 " + $slug + "（" + $(if ($Public) { "public" } else { "private" }) + "）")
    $r = Api "/user/repos" "POST" @{
      name = $Repo; private = (-not $Public)
      description = "5003 RRT File Search Tool (single-file, zero-dependency)"
    }
    if ($r.code -ne 201) {
      $msg = ($r.text -replace '\s+', ' ')
      Die ("建库失败 HTTP " + $r.code + "：" + $msg + "`n      → 需要 classic token 勾 repo，或 fine-grained 给 Administration:Read&Write。`n      → 也可以网页手动建空仓库后重跑本脚本。")
    }
    Say "ok" "仓库已建" "Green"
  } else {
    Say "ok" "仓库已存在，复用" "Green"
  }

  Say ".." "推送 $Branch"
  & git -c http.proxy= -c https.proxy= push -u origin $Branch 2>&1 | ForEach-Object { "     $_" }
  if ($LASTEXITCODE -ne 0) { Die "推送失败（检查 Contents:Write 权限，或分支是否已有提交）" }
  Say "ok" "推送完成" "Green"
} finally { Pop-Location }

$raw = "https://raw.githubusercontent.com/$slug/$Branch"
Write-Host ""
Write-Host "  发布完成：" -ForegroundColor Cyan
Write-Host ("    https://github.com/" + $slug + "   （" + $(if ($Public) { "public" } else { "private" }) + "）")
Write-Host ""
if ($Public) {
  Write-Host "  别人一条命令安装：" -ForegroundColor Cyan
  Write-Host ("    macOS/Linux : curl -fsSL " + $raw + "/install.sh | bash")
  Write-Host ("    Windows     : irm " + $raw + "/install.ps1 | iex")
  Write-Host ("    npx         : npx " + $Repo + "@latest")
} else {
  Write-Host "  私有仓库：同事用自己已登录的 gh 拉（一条命令）：" -ForegroundColor Yellow
  Write-Host ("    macOS/Linux : gh api repos/" + $slug + "/contents/install.sh -H 'Accept: application/vnd.github.raw' | bash")
  Write-Host ("    Windows     : gh api repos/" + $slug + "/contents/install.ps1 -H 'Accept: application/vnd.github.raw' | iex")
  Write-Host ""
  Write-Host "  确认脱敏后可转公开：" -ForegroundColor Gray
  Write-Host ("    gh repo edit " + $slug + " --visibility public --accept-visibility-change-consequences") -ForegroundColor Gray
}
Write-Host ""
