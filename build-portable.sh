#!/usr/bin/env bash
# Build a portable Windows folder for Muonify.
# Usage: bash build-portable.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

APP_NAME="Muonify"
DIST="release/$APP_NAME-win32-x64"
ELECTRON_DIST="node_modules/electron/dist"

if [ ! -d "$ELECTRON_DIST" ]; then
  echo "Electron runtime missing. Run: npm install"
  exit 1
fi

echo "==> preparing $DIST"
mkdir -p "$DIST"
# overwrite in place: avoids bulk deletion, keeps the runtime cache intact
if [ -f "$DIST/$APP_NAME.exe" ]; then
  rm -f "$DIST/$APP_NAME.exe"
fi
if [ -f "$DIST/electron.exe" ]; then
  rm -f "$DIST/electron.exe"
fi

echo "==> copying Electron runtime"
cp -r "$ELECTRON_DIST/." "$DIST/"

# the bundled default app must not shadow ours
rm -f "$DIST/resources/default_app.asar"

echo "==> staging app files"
APP_DIR="$DIST/resources/app"
# 合并式复制：目标目录已存在时 `cp -r electron dest/` 会生成 dest/electron/electron，
# 旧 main.js 反而留下继续被加载。带 /. 才是覆盖内容。
mkdir -p "$APP_DIR/electron" "$APP_DIR/src"
cp -r electron/. "$APP_DIR/electron/"
cp -r src/. "$APP_DIR/src/"
cp package.json "$APP_DIR/"
if [ -d build ]; then
  mkdir -p "$APP_DIR/build"
  cp build/icon.png "$APP_DIR/build/" 2>/dev/null || true
fi

# strip dev-only probes and test audio from the shipped bundle
rm -f "$APP_DIR"/src/_probe*.html

# 音源种子：安装包走 extraResources，绿色版这里手动放到 resources/sources-seed
if [ -d seed-sources ]; then
  rm -rf "$DIST/resources/sources-seed"
  cp -r seed-sources "$DIST/resources/sources-seed"
fi

echo "==> renaming launcher"
if [ -f "$DIST/electron.exe" ]; then
  mv "$DIST/electron.exe" "$DIST/$APP_NAME.exe"
fi

if [ -f "build/icon.ico" ]; then
  cp "build/icon.ico" "$DIST/icon.ico"
  if [ -d "node_modules/rcedit" ]; then
    echo "==> stamping icon + version info"
    node build/set-icon.js "$DIST/$APP_NAME.exe" "$ROOT/build/icon.ico" || echo "  (icon stamp skipped)"
  fi
fi

echo "==> shipping source installer"
# 一键安装脚本 + 酷狗音源脚本放在 exe 旁边：库由用户装在自己机器上，不随程序分发
cp "tools/安装酷狗音源.bat" "$DIST/" 2>/dev/null || true
cp "tools/登录酷狗.bat" "$DIST/" 2>/dev/null || true
# 安装版更新/迁移脚本也随包走：便携版根目录和 exe 旁边都能找到（GBK 编码，别另存成 UTF-8）
cp "tools/update-muonify.bat" "$DIST/" 2>/dev/null || true
cp "tools/kugou-login.js" "$DIST/" 2>/dev/null || true
cp "examples/sources/kugou.native.cjs" "$DIST/" 2>/dev/null || true
cp "examples/sources/spotify.native.cjs" "$DIST/" 2>/dev/null || true

echo "==> done: $DIST"
du -sh "$DIST" 2>/dev/null || true
