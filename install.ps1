<#
  5003 RRT · Windows 一键安装（对 PS 5.1 代理环境做了兼容）
  用法：
    $w=New-Object Net.WebClient;$w.Proxy=$null;iex $w.DownloadString('https://raw.githubusercontent.com/Samwang-afk/5003-rrt/main/install.ps1')
  或（PowerShell 7）：
    irm https://raw.githubusercontent.com/Samwang-afk/5003-rrt/main/install.ps1 | iex
  可选参数（下载后本地执行）：
    .\install.ps1 -BaseUrl http://127.0.0.1:8080 -InstallDir D:\tmp\rrt -SkipSelfTest
#>
param(
  [string]$BaseUrl = $env:RRT_BASE_URL,
  [string]$InstallDir = "",
  [string]$NodeVersion = "v22.14.0",
  [switch]$NoPath,
  [switch]$SkipSelfTest
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

function Say([string]$tag, [string]$msg, [string]$color) {
  if (-not $color) { $color = "Gray" }
  Write-Host ("  [{0}] {1}" -f $tag, $msg) -ForegroundColor $color
}
function Die([string]$msg) { Write-Host ("  [x] " + $msg) -ForegroundColor Red; exit 1 }

# 关键：PS 5.1 的 Invoke-WebRequest 会走系统(WinINET)代理，这里统一用 WebClient 且显式禁代理
function New-WebClient {
  $wc = New-Object System.Net.WebClient
  try { $wc.Proxy = $null } catch { }
  $wc.Headers.Add("User-Agent", "5003-rrt-installer")
  return $wc
}
function Fetch-Text([string]$url) {
  $wc = New-WebClient
  try { return $wc.DownloadString($url) } finally { $wc.Dispose() }
}
function Fetch-File([string]$url, [string]$out) {
  $wc = New-WebClient
  try { $wc.DownloadFile($url, $out) } finally { $wc.Dispose() }
}

if (-not $BaseUrl) { $BaseUrl = "https://raw.githubusercontent.com/Samwang-afk/5003-rrt/main" }
$BaseUrl = $BaseUrl.TrimEnd('/')
if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA "5003-rrt" }
if (-not (Test-Path $InstallDir)) { New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null }

Write-Host ""
Write-Host "  5003 RRT File Search Tool · installer" -ForegroundColor Cyan
Write-Host ("  target: " + $InstallDir)
Write-Host ""

# ── 1. Node
Say ".." "检查 Node 运行时"
$nodeExe = $null
$cmd = Get-Command node -ErrorAction SilentlyContinue
if ($cmd) {
  $oldEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $v = (& $cmd.Source -v 2>$null | Out-String).Trim().TrimStart("v")
    $major = 0
    if ($v) { $major = [int]($v.Split(".")[0]) }
    if ($major -ge 18) { $nodeExe = $cmd.Source; Say "ok" ("使用系统 Node v" + $v) "Green" }
    else { Say "!" ("系统 Node v" + $v + " 太旧（需 >=18），改用便携版") "Yellow" }
  } catch { Say "!" "系统 Node 不可用，改用便携版" "Yellow" }
  finally { $ErrorActionPreference = $oldEap }
}

if (-not $nodeExe) {
  $arch = "x64"
  if (-not [Environment]::Is64BitOperatingSystem) { $arch = "x86" }
  $zipName = "node-$NodeVersion-win-$arch.zip"
  $nodeRoot = $InstallDir
  $nodeExe = Join-Path $nodeRoot ((("node-" + $NodeVersion) + "-win-" + $arch) + "\node.exe")
  if (-not (Test-Path $nodeExe)) {
    $tmp = Join-Path $env:TEMP $zipName
    Say ".." ("下载便携 Node " + $NodeVersion + " (" + $arch + ")")
    try { Fetch-File ("https://nodejs.org/dist/$NodeVersion/$zipName") $tmp }
    catch { Die ("下载 Node 失败：" + $_.Exception.Message + "。可手动装 Node 18+ 后重跑。") }
    try {
      $sums = Fetch-Text ("https://nodejs.org/dist/$NodeVersion/SHASUMS256.txt")
      $line = ($sums -split "`n" | Where-Object { $_ -match [regex]::Escape($zipName) } | Select-Object -First 1)
      if ($line) {
        $want = ($line -split '\s+')[0].ToUpper()
        $got = (Get-FileHash $tmp -Algorithm SHA256).Hash.ToUpper()
        if ($want -ne $got) { Die ("Node 安装包校验失败（期望 " + $want + "，实际 " + $got + "）") }
        Say "ok" "Node 安装包 SHA256 校验通过" "Green"
      }
    } catch { Say "!" "跳过 Node 包校验（取不到 SHASUMS256.txt）" "Yellow" }
    Expand-Archive -Path $tmp -DestinationPath $nodeRoot -Force
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  }
  if (-not (Test-Path $nodeExe)) { Die ("便携 Node 安装失败：" + $nodeExe + " 不存在") }
  Say "ok" ("便携 Node 就绪：" + $nodeExe) "Green"
}

# ── 2. 下载工具
$mjs = Join-Path $InstallDir "5003-rrt.mjs"
Say ".." "下载 5003-rrt.mjs"
try { Fetch-File ("$BaseUrl/5003-rrt.mjs") $mjs }
catch { Die ("下载工具失败：" + $_.Exception.Message) }

# ── 3. 校验
Say ".." "校验 SHA256"
try {
  $sums = Fetch-Text ("$BaseUrl/SHA256SUMS")
  $line = ($sums -split "`n" | Where-Object { $_ -match "5003-rrt\.mjs" } | Select-Object -First 1)
  if ($line) {
    $want = ($line -split '\s+')[0].ToUpper()
    $got = (Get-FileHash $mjs -Algorithm SHA256).Hash.ToUpper()
    if ($want -ne $got) {
      Remove-Item $mjs -Force -ErrorAction SilentlyContinue
      Die ("校验失败：期望 " + $want + "，实际 " + $got + "（文件可能被篡改）")
    }
    Say "ok" ("SHA256 一致：" + $got.Substring(0,16) + "…") "Green"
  } else { Say "!" "SHA256SUMS 里没有 5003-rrt.mjs 条目，跳过" "Yellow" }
} catch { Say "!" "取不到 SHA256SUMS，跳过校验" "Yellow" }

# ── 4. 启动器
$cmdPath = Join-Path $InstallDir "5003-rrt.cmd"
$nl = [Environment]::NewLine
$q = [char]34
$body = "@echo off" + $nl + "chcp 65001 >nul" + $nl + $q + $nodeExe + $q + " " + $q + $mjs + $q + " %*" + $nl
[System.IO.File]::WriteAllText($cmdPath, $body, (New-Object System.Text.UTF8Encoding($false)))
Say "ok" ("启动器：" + $cmdPath) "Green"

# ── 5. PATH
if (-not $NoPath) {
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if ($null -eq $userPath) { $userPath = "" }
  if ($userPath -notlike "*$InstallDir*") {
    [Environment]::SetEnvironmentVariable("Path", ($userPath.TrimEnd(';') + ";" + $InstallDir), "User")
    Say "ok" "已加入用户 PATH（新开终端生效）" "Green"
  } else { Say "ok" "PATH 已包含该目录" "Green" }
  $env:Path = $env:Path + ";" + $InstallDir
}

# ── 6. 自检
if (-not $SkipSelfTest) {
  Say ".." "运行自检"
  & $nodeExe $mjs --selftest | Out-Null
  if ($LASTEXITCODE -ne 0) { Die ("自检未通过（退出码 " + $LASTEXITCODE + "）") }
  Say "ok" "自检通过" "Green"
}

Write-Host ""
Write-Host "  安装完成。新开一个终端后直接运行：" -ForegroundColor Cyan
Write-Host "    5003-rrt" -ForegroundColor White
Write-Host ("  或立刻试：" + $cmdPath + " --help") -ForegroundColor DarkGray
Write-Host ""
