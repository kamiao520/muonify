/* stamp icon + version metadata onto the packaged executable */
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

/* 版本号只认 package.json 一处，exe 属性里的 FileVersion 也跟着它走，
   省得改完 package.json 忘了改这里，两边的版本对不上。 */
const pkg = require('../package.json');
const APP_NAME = pkg.productName || 'Muonify';
const APP_VERSION = String(pkg.version || '1.0.0');
// Windows 资源里的版本是四段：1.1.0 -> 1.1.0.0
const VERSION4 = APP_VERSION.split('.').concat(['0', '0', '0', '0']).slice(0, 4).join('.');

/* rcedit 5 起是 ESM 包，require 会直接抛 ERR_REQUIRE_ESM；
   这里改用它自带的命令行，不依赖 Node 版本与模块格式。 */
function main() {
  const [, , exePath, icoPath] = process.argv;
  if (!exePath || !icoPath) {
    console.error('usage: node set-icon.js <exe> <ico>');
    process.exit(2);
  }
  if (!fs.existsSync(exePath)) {
    console.error('exe not found:', exePath);
    process.exit(2);
  }
  if (!fs.existsSync(icoPath)) {
    console.error('ico not found:', icoPath);
    process.exit(2);
  }

  const bin = path.join(__dirname, '..', 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe');
  if (!fs.existsSync(bin)) {
    console.error('rcedit binary not found:', bin);
    process.exit(3);
  }

  const args = [
    exePath,
    '--set-icon', icoPath,
    '--set-version-string', 'ProductName', APP_NAME,
    '--set-version-string', 'FileDescription', APP_NAME,
    '--set-version-string', 'CompanyName', APP_NAME,
    '--set-version-string', 'LegalCopyright', 'Apache-2.0',
    '--set-file-version', VERSION4,
    '--set-product-version', VERSION4,
  ];
  const r = spawnSync(bin, args, { stdio: 'inherit' });
  if (r.error) {
    console.error('rcedit failed:', r.error.message);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error('rcedit exited with', r.status);
    process.exit(1);
  }
  console.log(`icon stamped -> ${path.basename(exePath)} (v${APP_VERSION})`);
}

main();
