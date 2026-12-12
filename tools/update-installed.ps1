# 把优化改动同步到已安装的 Muonify。
# 用法：双击同目录的「更新安装版.bat」，或在管理员 PowerShell 里运行本脚本。
# 只复制下列文件，其它文件（electron、其它 js/css）保持安装版原样。

$ErrorActionPreference = 'Stop'

# 相对 resources\app 的路径；以后有新批次时在这里追加
$files = @(
  'src\js\app.js',
  'src\js\beat-grid.js',
  'src\js\player.js',
  'src\js\views.js',
  'src\js\source.js',
  'src\js\source-panel.js',
  'src\js\library.js',
  'src\js\lyrics-view.js',
  'src\js\rhythm-view.js',
  'src\js\island.js',
  'src\js\tags.js',
  'src\index.html',
  'src\mini.html',
  'src\css\app.css',
  'src\css\lyrics.css',
  'electron\main.js',
  'electron\preload.js',
  'electron\source-host.js'
)

function Pause-Exit([int]$code) {
  Write-Host ''
  Read-Host '按 Enter 关闭窗口'
  exit $code
}

# ---------- 1. 管理员权限 ----------
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)
if (-not $isAdmin) {
  Write-Host '需要管理员权限，正在请求提权…' -ForegroundColor Yellow
  try {
    Start-Process 'powershell.exe' -Verb RunAs -ArgumentList (
      '-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f $PSCommandPath
    ) | Out-Null
  } catch {
    Write-Host ('提权失败：{0}' -f $_.Exception.Message) -ForegroundColor Red
    Pause-Exit 1
  }
  exit 0
}

# ---------- 2. 定位源码与安装目录 ----------
$srcRoot = Join-Path $PSScriptRoot '..'
if (-not (Test-Path $srcRoot)) {
  Write-Host ('找不到源码目录：{0}' -f $srcRoot) -ForegroundColor Red
  Pause-Exit 2
}
$srcRoot = (Resolve-Path $srcRoot).Path

$candidates = @()
# 安装目录已从 Muonium 改名为 Muonify；两种都试一遍，兼容没改名的机器
foreach ($base in @(${env:ProgramFiles(x86)}, $env:ProgramFiles)) {
  if (-not $base) { continue }
  $candidates += (Join-Path $base 'Muonify\resources\app')
  $candidates += (Join-Path $base 'Muonium\resources\app')
}
if ($env:MUONIFY_INSTALL_DIR) { $candidates = @(Join-Path $env:MUONIFY_INSTALL_DIR 'resources\app') + $candidates }
$dstRoot = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $dstRoot) {
  Write-Host '没有找到已安装的 Muonify，尝试过：' -ForegroundColor Red
  $candidates | ForEach-Object { Write-Host ('  ' + $_) }
  Pause-Exit 3
}

# ---------- 3. 确认 Muonify 已退出 ----------
$running = Get-Process -Name Muonify -ErrorAction SilentlyContinue
if ($running) {
  Write-Host '检测到 Muonify 正在运行。请先完全退出（托盘也退出），再重新运行本脚本。' -ForegroundColor Yellow
  Pause-Exit 4
}

# ---------- 4. 检查待复制文件 ----------
$missing = $files | Where-Object { -not (Test-Path (Join-Path $srcRoot $_)) }
if ($missing) {
  Write-Host ('源码里缺少文件：{0}' -f ($missing -join ', ')) -ForegroundColor Red
  Pause-Exit 5
}

Write-Host ('源码：{0}' -f $srcRoot)
Write-Host ('安装：{0}' -f $dstRoot)
Write-Host ''

# ---------- 5. 备份安装版旧文件 ----------
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir = Join-Path $env:PUBLIC ('Muonify-install-backup-' + $stamp)
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
foreach ($rel in $files) {
  $old = Join-Path $dstRoot $rel
  if (Test-Path $old) {
    $bk = Join-Path $backupDir $rel
    New-Item -ItemType Directory -Force -Path (Split-Path $bk -Parent) | Out-Null
    Copy-Item $old $bk -Force
  }
}
Write-Host ('旧文件已备份到：{0}' -f $backupDir) -ForegroundColor DarkGray
Write-Host ''

# ---------- 6. 复制并逐个核对 SHA256 ----------
$rows = @()
foreach ($rel in $files) {
  $src = Join-Path $srcRoot $rel
  $dst = Join-Path $dstRoot $rel
  New-Item -ItemType Directory -Force -Path (Split-Path $dst -Parent) | Out-Null
  Copy-Item $src $dst -Force
  $a = (Get-FileHash $src -Algorithm SHA256).Hash
  $b = (Get-FileHash $dst -Algorithm SHA256).Hash
  $ok = ($a -eq $b)
  $rows += [pscustomobject]@{
    File   = $rel
    Result = $(if ($ok) { 'OK' } else { 'MISMATCH' })
    Hash   = $b.Substring(0, 8)
  }
}

$rows | Format-Table -AutoSize | Out-String | Write-Host

if ($rows.Result -contains 'MISMATCH') {
  Write-Host '有文件校验不一致，安装版可能不完整。可用上面备份目录回滚。' -ForegroundColor Red
  Pause-Exit 6
}

Write-Host ('更新完成，{0} 个文件均与源码一致。' -f $rows.Count) -ForegroundColor Green
Write-Host '如果启动异常，把备份目录里的文件按相同相对路径复制回去即可回滚。' -ForegroundColor DarkGray
Pause-Exit 0
