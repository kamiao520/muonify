/* stamp icon + version metadata onto the packaged executable */
'use strict';

const path = require('node:path');
const fs = require('node:fs');

/* 版本号只认 package.json 一处，exe 属性里的 FileVersion 也跟着它走，
   省得改完 package.json 忘了改这里，两边的版本对不上。 */
const pkg = require('../package.json');
const APP_NAME = pkg.productName || 'Muonify';
const APP_VERSION = String(pkg.version || '1.0.0');
// Windows 资源里的版本是四段：1.1.0 -> 1.1.0.0
const VERSION4 = APP_VERSION.split('.').concat(['0', '0', '0', '0']).slice(0, 4).join('.');

async function main() {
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

  let rcedit;
  try {
    const mod = require('rcedit');
    rcedit = typeof mod === 'function' ? mod : mod.rcedit;
  } catch (err) {
    console.error('rcedit not installed:', err.message);
    process.exit(3);
  }
  if (typeof rcedit !== 'function') {
    console.error('rcedit export not callable');
    process.exit(3);
  }

  await rcedit(exePath, {
    icon: icoPath,
    'version-string': {
      ProductName: APP_NAME,
      FileDescription: APP_NAME,
      CompanyName: APP_NAME,
      LegalCopyright: 'Apache-2.0',
      FileVersion: APP_VERSION,
      ProductVersion: APP_VERSION,
    },
    'file-version': VERSION4,
    'product-version': VERSION4,
  });
  console.log(`icon stamped -> ${path.basename(exePath)} (v${APP_VERSION})`);
}

main().catch((err) => {
  console.error('rcedit failed:', err && err.message ? err.message : err);
  process.exit(1);
});
