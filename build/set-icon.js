/* stamp icon + version metadata onto the packaged executable */
'use strict';

const path = require('node:path');
const fs = require('node:fs');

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
      ProductName: 'Muonium',
      FileDescription: 'Muonium Desktop',
      CompanyName: 'Muonium',
      LegalCopyright: 'Apache-2.0',
    },
    'file-version': '1.0.0.0',
    'product-version': '1.0.0.0',
  });
  console.log('icon stamped ->', path.basename(exePath));
}

main().catch((err) => {
  console.error('rcedit failed:', err && err.message ? err.message : err);
  process.exit(1);
});
