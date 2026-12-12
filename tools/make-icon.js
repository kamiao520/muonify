/* 从一个 SVG 母版批量产出全部图标位图 + Windows .ico。
   用法：electron tools/make-icon.js [svg 路径]
   默认读 design/icons/muonify-clay.svg，写 build/ 与 src/assets/。 */
'use strict';
const { app, BrowserWindow, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const SRC = process.argv.includes('--') ? null : null;

/* .ico 容器：头部 + 目录项 + 每项一段 PNG（Vista 以后支持 PNG 压缩项） */
function buildIco(items) {
  const count = items.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  const entries = Buffer.alloc(16 * count);
  let offset = 6 + 16 * count;
  const blobs = [];
  items.forEach((item, i) => {
    const e = entries.subarray(i * 16, (i + 1) * 16);
    e.writeUInt8(item.size >= 256 ? 0 : item.size, 0);
    e.writeUInt8(item.size >= 256 ? 0 : item.size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);   // color planes
    e.writeUInt16LE(32, 6);  // bits per pixel
    e.writeUInt32LE(item.png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += item.png.length;
    blobs.push(item.png);
  });
  return Buffer.concat([header, entries, ...blobs]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const svgPath = path.join(ROOT, 'design', 'icons', 'muonify-clay.svg');
  const svg = fs.readFileSync(svgPath, 'utf8');

  // 画布在渲染进程里：把 SVG 塞进一个空白页，再逐尺寸 drawImage
  const win = new BrowserWindow({ width: 600, height: 600, show: false });
  await win.loadURL('data:text/html,<meta charset="utf-8"><body></body>');
  await win.webContents.executeJavaScript(`window.__svg = ${JSON.stringify(svg)}; true;`);

  const sizes = [512, 256, 128, 64, 48, 32, 24, 16];
  const pngs = await win.webContents.executeJavaScript(`(async () => {
    const out = {};
    for (const size of ${JSON.stringify(sizes)}) {
      const url = URL.createObjectURL(new Blob([window.__svg], { type: 'image/svg+xml;charset=utf-8' }));
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
      const c = document.createElement('canvas');
      c.width = c.height = size;
      c.getContext('2d').drawImage(img, 0, 0, size, size);
      out[size] = c.toDataURL('image/png').split(',')[1];
      URL.revokeObjectURL(url);
    }
    return out;
  })()`);

  const buf = {};
  for (const size of sizes) buf[size] = Buffer.from(pngs[size], 'base64');

  const buildDir = path.join(ROOT, 'build');
  const assetsDir = path.join(ROOT, 'src', 'assets');
  fs.mkdirSync(buildDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  // 母版与分发用图
  fs.writeFileSync(path.join(buildDir, 'icon.svg'), svg);
  fs.writeFileSync(path.join(buildDir, 'icon.png'), buf[512]);
  fs.writeFileSync(path.join(buildDir, 'icon-256.png'), buf[256]);
  for (const size of [16, 32, 48, 128, 256]) {
    fs.writeFileSync(path.join(buildDir, 'ico-' + size + '.png'), buf[size]);
  }
  fs.writeFileSync(
    path.join(buildDir, 'icon.ico'),
    buildIco([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, png: buf[size] })))
  );

  // 站内：播放条、迷你窗、歌词页的兜底封面
  fs.writeFileSync(path.join(assetsDir, 'logo.png'), buf[512]);
  fs.writeFileSync(path.join(assetsDir, 'logo-sm.png'), buf[128]);

  // 顺带用 nativeImage 校验一下能不能读（读不了说明 PNG 头有问题）
  const probe = nativeImage.createFromPath(path.join(buildDir, 'icon.png')).getSize();
  console.log('OK icon.png', probe.width + 'x' + probe.height, 'ico entries 7, svg bytes', svg.length);
  app.quit();
});
