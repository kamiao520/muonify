@echo off
chcp 65001 >nul
setlocal
set "SRC=%APPDATA%\Muonify\sources"
set "PKG=https://github.com/MakcRe/KuGouMusicApi/archive/refs/tags/v1.6.0.tar.gz"

echo.
echo   Muonify 酷狗音源安装
echo   --------------------------
echo   目标目录: %SRC%
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo   [x] 没找到 Node.js。
  echo       这个音源依赖一个第三方库，需要 Node 环境来安装。
  echo       装好 Node.js 后重新运行本脚本。
  echo.
  pause
  exit /b 1
)

if not exist "%SRC%" mkdir "%SRC%"
cd /d "%SRC%"

echo   [1/3] 初始化目录...
if not exist package.json (
  call npm init -y >nul 2>&1
)

echo   [2/3] 下载酷狗接口库（约 120 个包）...
call npm install "%PKG%" --registry=https://registry.npmmirror.com --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo   [x] 下载失败。常见原因:
  echo       - 访问不了 GitHub: 挂代理后重试
  echo       - npm 源不可用: 手动执行 npm config set registry https://registry.npmmirror.com
  echo.
  pause
  exit /b 1
)

echo   [3/3] 放入音源脚本...
copy /y "%~dp0kugou.native.cjs" "%SRC%\" >nul
if errorlevel 1 (
  echo   [x] 复制 kugou.native.cjs 失败，确认它和本脚本在同一个文件夹。
  pause
  exit /b 1
)

echo.
echo   装好了。
echo.
echo   打开 Muonify，点侧栏「音乐库」，在搜索框输入歌名，
echo   结果会出现在「在线音源」分区。带 VIP 标记的需要酷狗会员。
echo.
echo   注意: 这个脚本不走沙箱，以完整权限运行。库和脚本都在你机器上，
echo          Muonify 本身不内置也不分发。
echo.
pause
