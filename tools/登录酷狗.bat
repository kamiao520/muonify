@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo   [x] 没找到 Node.js，无法运行登录工具。
  echo       装好 Node.js 后重试。
  echo.
  pause
  exit /b 1
)

node kugou-login.js
echo.
pause
