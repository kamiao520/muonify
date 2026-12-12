#!/usr/bin/env bash
# 生成 Windows 安装包（NSIS，x64）。用法：bash build-installer.sh [输出目录]
# 默认输出 release/installer，产物 Muonify-Setup-<version>.exe
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

OUT="${1:-release/installer}"

# 这台机器上 electron-builder 直连 GitHub 拉 electron zip 会 502，改成本地 dist；
# 又因为 config 里 signAndEditExecutable=false（否则它会去下 winCodeSign，
# 解压 macOS 符号链接需要特权，普通用户必失败），所以图标和版本戳要自己先打进去。
DIST="_build/electron-dist"
if [ ! -d "$DIST" ]; then
  echo "==> staging electron dist"
  mkdir -p _build
  cp -r node_modules/electron/dist "$DIST"
fi
node build/set-icon.js "$DIST/electron.exe" build/icon.ico

export ELECTRON_BUILDER_BINARIES_MIRROR="${ELECTRON_BUILDER_BINARIES_MIRROR:-https://npmmirror.com/mirrors/electron-builder-binaries/}"
export CSC_IDENTITY_AUTO_DISCOVERY=false

echo "==> building installer -> $OUT"
npx --no-install electron-builder --win nsis --x64 \
  --config.electronDist="$DIST" \
  --config.directories.output="$OUT"

echo "==> done: $(ls -1 "$OUT"/*.exe 2>/dev/null | head -1)"
