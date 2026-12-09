/* 复现真实拖动：合成 mouseDown -> mouseMove -> mouseUp，
   全程记录 getBounds，看尺寸是否被拖动改变。 */
'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  const report = { bounds: [], inner: [], moves: [] };
  const W = 340;
  const H = Math.round(W * 0.3);

  const win = new BrowserWindow({
    width: W,
    height: H,
    x: 240,
    y: 240,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    hasShadow: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(ROOT, 'electron', 'preload.js'),
      contextIsolation: true,
      sandbox: false,
    },
  });

  ipcMain.handle('mini:info', () => {
    const b = win.getBounds();
    return { open: true, x: b.x, y: b.y, w: b.width, h: b.height };
  });
  ipcMain.handle('mini:close', () => ({ ok: true }));
  ipcMain.on('mini:move', (_e, x, y) => {
    report.moves.push([x, y, win.getBounds().width, win.getBounds().height]);
    win.setPosition(Math.round(x), Math.round(y));
  });
  ipcMain.on('mini:cmd', () => {});
  ipcMain.on('mini:push', () => {});

  await win.loadFile(path.join(ROOT, 'src', 'mini.html'));
  win.webContents.send('mini:state', {
    track: { id: 'x', title: 'Drag Test', artist: 'Local', album: '', duration: 180 },
    cover: '',
    playing: true,
    position: 30,
    duration: 180,
  });
  await sleep(300);
  win.show();
  win.focus();
  await sleep(300);

  await win.webContents.executeJavaScript(`
    window.__ev = { down: 0, move: 0, up: 0 };
    document.addEventListener('mousedown', () => window.__ev.down++, true);
    window.addEventListener('mousemove', () => window.__ev.move++, true);
    window.addEventListener('mouseup', () => window.__ev.up++, true);
  `);

  report.initial = win.getBounds();
  report.dpr = await win.webContents.executeJavaScript('window.devicePixelRatio');
  report.innerBefore = await win.webContents.executeJavaScript('[window.innerWidth, window.innerHeight]');

  // 拖：从卡片中间往右下走，分 12 步
  const sx = 150;
  const sy = 50;
  win.webContents.sendInputEvent({ type: 'mouseDown', x: sx, y: sy, button: 'left', clickCount: 1 });
  await sleep(120); // 等 info() 回来

  for (let i = 1; i <= 12; i++) {
    win.webContents.sendInputEvent({ type: 'mouseMove', x: sx + 8 * i, y: sy + 5 * i, button: 'left' });
    await sleep(45);
    const b = win.getBounds();
    report.bounds.push([b.width, b.height]);
  }
  win.webContents.sendInputEvent({ type: 'mouseUp', x: sx + 96, y: sy + 60, button: 'left', clickCount: 1 });
  await sleep(200);

  const finalB = win.getBounds();
  report.final = { w: finalB.width, h: finalB.height, x: finalB.x, y: finalB.y };
  report.innerAfter = await win.webContents.executeJavaScript('[window.innerWidth, window.innerHeight]');
  report.events = await win.webContents.executeJavaScript('window.__ev');
  report.sizeChanged = finalB.width !== report.initial.width || finalB.height !== report.initial.height;

  console.log('[run]', JSON.stringify(report));
  win.destroy();
  app.exit(0);
});
