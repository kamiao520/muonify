@echo off
chcp 936 >nul
setlocal EnableExtensions
title Muonify 安装版更新

rem ============================================================
rem  Muonify 安装版更新（Muonium -> Muonify 改名后的一次性迁移 + 日常更新）
rem  正本：muonium-desktop\tools\update-muonify.bat（改这里，别改副本）
rem  桌面 更新Muonify.bat / C:\Users\Public\UpdateMuonify.bat 只是启动器
rem
rem  做的事：
rem   1) 把便携版 release\Muonify-win32-x64 整体同步到已安装目录
rem      （/MIR：旧的 Muonium.exe 会被删掉；目标目录没有就新建）
rem   2) 把桌面快捷方式换成 Muonify.lnk
rem  用户数据不用管：新 exe 第一次启动时会把 APPDATA\Muonium 搬到 Muonify
rem
rem  注意：bat 是 GBK 的，由同目录 update-muonify.txt（UTF-8 母本）用
rem        node build-update-bat.js 生成。要改就改 .txt，别直接改 .bat。
rem ============================================================

set "DST=C:\Program Files (x86)\Muonify"
rem 目录改名前的机器上还是 Muonium：存在哪个就更新哪个，避免复制出第二份安装
if not exist "%DST%" if exist "C:\Program Files (x86)\Muonium" set "DST=C:\Program Files (x86)\Muonium"
rem 装到别处就改上面一行；也可以用环境变量临时覆盖
if defined MUONIFY_INSTALL_DIR set "DST=%MUONIFY_INSTALL_DIR%"

rem ---- 1. 找便携版目录：环境变量 -> 脚本旁边 -> 上一级 -> 固定工作区 ----
set "SRC="
if defined MUONIFY_PORTABLE_DIR set "SRC=%MUONIFY_PORTABLE_DIR%"
if not defined SRC if exist "%~dp0Muonify.exe" set "SRC=%~dp0"
if not defined SRC if exist "%~dp0Muonify-win32-x64\Muonify.exe" set "SRC=%~dp0Muonify-win32-x64"
if not defined SRC if exist "%USERPROFILE%\WorkBuddy\2026-12-07-15-15-42\muonium-desktop\release\Muonify-win32-x64\Muonify.exe" set "SRC=%USERPROFILE%\WorkBuddy\2026-12-07-15-15-42\muonium-desktop\release\Muonify-win32-x64"

if not defined SRC (
  echo [ERROR] 找不到便携版目录，里面应该有 Muonify.exe。
  echo   试过：%~dp0、它的上一级、以及工作区 release\Muonify-win32-x64
  echo   先打包：bash build-portable.sh
  echo.
  pause
  exit /b 2
)

rem 路径统一以反斜杠结尾，后面拼接才不会粘住
if not "%SRC:~-1%"=="\" set "SRC=%SRC%\"

rem 安装目录里也会被同步一份这个脚本，别让它自己复制自己
echo %SRC% | "%SystemRoot%\System32\find.exe" /i "Program Files" >nul && (
  echo [ERROR] 这份脚本在安装目录里，不能再往自己身上同步。
  echo   请从桌面的 更新Muonify.bat 或便携版目录运行。
  echo.
  pause
  exit /b 6
)

if not exist "%SRC%Muonify.exe" (
  echo [ERROR] 便携版里没有 Muonify.exe：%SRC%
  echo.
  pause
  exit /b 2
)

rem ---- 2. 读来源版本（便携版根目录没有 package.json，版本在 resources\app 里）----
set "VER=?"
set "PKG=%SRC%package.json"
if exist "%SRC%resources\app\package.json" set "PKG=%SRC%resources\app\package.json"
for /f "usebackq delims=" %%v in (`powershell -NoProfile -Command "try { (Get-Content -LiteralPath '%PKG%' -Raw | ConvertFrom-Json).version } catch { '?' }"`) do set "VER=%%v"

rem ---- 3. 程序开着就覆盖不了 ----
tasklist /FI "IMAGENAME eq Muonify.exe" 2>nul | "%SystemRoot%\System32\find.exe" /i "Muonify.exe" >nul && (
  echo [ERROR] Muonify 正在运行，请先完全退出（含托盘图标）。
  echo.
  pause
  exit /b 3
)
tasklist /FI "IMAGENAME eq Muonium.exe" 2>nul | "%SystemRoot%\System32\find.exe" /i "Muonium.exe" >nul && (
  echo [ERROR] 旧版 Muonium 还在运行，请先退出。
  echo.
  pause
  exit /b 3
)

rem ---- 4. 写 Program Files 要管理员，自己弹 UAC ----
if defined MUONIFY_NO_ELEVATE goto :admin_ok
net session >nul 2>&1
if errorlevel 1 (
  echo   需要管理员权限，正在弹 UAC，请点 是。
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
:admin_ok

rem ---- 5. 目标目录没有就新建（全新安装 / 之前被清空都走这条）----
if exist "%DST%" goto :dst_ready
echo ==> 新建安装目录
mkdir "%DST%" >nul 2>&1
if not exist "%DST%" goto :no_dst
:dst_ready

echo.
echo   Muonify 安装版更新
echo   来源：%SRC%
echo   版本：v%VER%
echo   目标：%DST%
echo.

if exist "%DST%\resources\app\package.json" (
  if not exist "C:\Users\Public\Muonify-install-backup" mkdir "C:\Users\Public\Muonify-install-backup" >nul 2>&1
  copy /y "%DST%\resources\app\package.json" "C:\Users\Public\Muonify-install-backup\package.json.bak" >nul 2>&1
)

echo ==> 同步文件（安装目录里旧的 Muonium.exe 会被移除）
robocopy "%SRC%." "%DST%" /MIR /NFL /NDL /NJH /NJS /R:1 /W:1 >nul
if errorlevel 8 (
  echo.
  echo [FAILED] 复制失败，可能有文件被占用。
  echo   确认 Muonify 完全退出后重跑本脚本。
  echo.
  pause
  exit /b 5
)

if defined MUONIFY_SKIP_SHORTCUT goto :no_shortcut
echo ==> 重建桌面快捷方式
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop')+'\Muonify.lnk'); $s.TargetPath='%DST%\Muonify.exe'; $s.WorkingDirectory='%DST%'; $s.IconLocation='%DST%\Muonify.exe,0'; $s.Description='Muonify'; $s.Save()" >nul 2>&1
:no_shortcut

echo.
echo [OK] 已更新到 v%VER%
echo      桌面快捷方式：Muonify.lnk
echo      用户数据：%APPDATA%\Muonify（旧的 Muonium 目录由程序首次启动时自动搬过来）
echo      旧的 Muonium.lnk、UpdateMuonium.bat 可以删掉了。
echo.
if defined MUONIFY_NO_PAUSE exit /b 0
pause
endlocal
exit /b 0

:no_dst
echo [ERROR] 建不了安装目录：
echo   %DST%
echo   多半是没拿到管理员权限，或者路径写错了。
echo.
pause
exit /b 4
