/* 悬浮窗视觉验证：三档宽度 × 三种状态（普通 / 带歌词 / 背景 0%），
   断言 DOM 后截图。不依赖主程序。 */
'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'shot-mini');

const coverSvg =
  'data:image/svg+xml;base64,' +
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c6cff"/><stop offset="1" stop-color="#2bd4a8"/></linearGradient></defs><rect width="200" height="200" fill="url(#g)"/><circle cx="100" cy="100" r="46" fill="rgba(0,0,0,0.25)"/></svg>`
  ).toString('base64');

const baseTrack = {
  id: 't1',
  title: 'Gotta Have You（Live at Abbey Road 2024）',
  artist: 'The Weepies',
  album: 'Say I Am You',
  duration: 214,
};

const line = { cur: '灰色的天 你在身边', next: '把所有的遗憾都留在昨天' };

const plain = { track: baseTrack, cover: coverSvg, playing: true, position: 78.4, duration: 214, bg: 1, lyrics: false, line: null };
const withLyric = Object.assign({}, plain, { lyrics: true, line });
const bare = Object.assign({}, withLyric, { bg: 0 });
const half = Object.assign({}, withLyric, { bg: 0.45 });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 每轮都会销毁上一个窗口；默认行为是「窗口全关就退出」，得按住
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  const report = {};

  ipcMain.handle('mini:info', () => ({ open: true, x: 120, y: 140, w: 360, h: 102 }));
  ipcMain.handle('mini:close', () => ({ ok: true }));
  ipcMain.handle('mini:open', () => ({ ok: true }));
  ipcMain.handle('mini:sync', () => ({ ok: true }));
  ipcMain.on('mini:cmd', (_e, cmd) => {
    report.lastCmd = cmd;
  });
  ipcMain.on('mini:move', () => {});
  ipcMain.on('mini:push', () => {});

  async function shoot(width, tag, state, hover, opaque) {
    const height = Math.round(Math.min(210, Math.max(84, width * 0.3)) + (state.lyrics ? 46 : 0));
    const win = new BrowserWindow({
      width,
      height,
      show: false,
      frame: false,
      // 透明窗口的 capturePage 会把透明区域压成黑色，看不出「透」的效果；
      // 演示透明度的这几张改用不透明窗口 + 纯色底
      transparent: !opaque,
      backgroundColor: opaque ? '#ff7a3d' : '#00000000',
      webPreferences: {
        preload: path.join(ROOT, 'electron', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    await win.loadFile(path.join(ROOT, 'src', 'mini.html'));
    await sleep(220);
    win.webContents.send('mini:state', state);
    await sleep(320);

    // 假的桌面底板：用鲜艳渐变，才看得出「背景调到 0」到底透不透
    const deskBg = await win.webContents.executeJavaScript(
      "document.body.style.background='linear-gradient(135deg,#ff7a3d,#7c6cff 46%,#12b3a8)'; getComputedStyle(document.body).backgroundImage.slice(0,40)"
    );
    report[tag + '_bg'] = deskBg;
    await sleep(180);

    let hoverOpacity = null;
    if (hover) {
      win.setPosition(-4000, -4000);
      win.showInactive();
      await sleep(180);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(width / 2), y: Math.round(height / 2) });
      await sleep(280);
      hoverOpacity = await win.webContents.executeJavaScript(
        "getComputedStyle(document.querySelector('.mini__ctl')).opacity"
      );
    }

    const dom = await win.webContents.executeJavaScript(`(function(){
      var q = function(s){ return document.querySelector(s); };
      var card = q('.mini').getBoundingClientRect();
      var art = q('.mini__art').getBoundingClientRect();
      var lyr = q('#lyric');
      var bgLayer = q('.mini__bg');
      var bs = bgLayer ? getComputedStyle(bgLayer) : null;
      return {
        size: document.documentElement.dataset.size,
        h: Math.round(card.height),
        artSquare: Math.abs(art.width - art.height) < 1.5,
        artW: Math.round(art.width),
        lyricShown: !lyr.hidden,
        lyricCur: q('#lyric-cur').textContent,
        lyricNext: q('#lyric-next').textContent,
        lyricBtnOn: q('#lyr').classList.contains('is-on'),
        bare: q('.mini').classList.contains('is-bare'),
        bgOpacity: bs ? bs.opacity : null,
        bgDisplay: bs ? bs.display : null,
        bgImage: bs ? bs.backgroundImage.slice(0, 46) : null,
        rootBg: getComputedStyle(q('.mini')).backgroundColor,
        bodyBg: getComputedStyle(document.body).backgroundImage.slice(0, 30),
        noOverflowX: document.documentElement.scrollWidth <= window.innerWidth,
        noOverflowY: document.documentElement.scrollHeight <= window.innerHeight,
        titleRight: Math.round(q('#title').getBoundingClientRect().right),
        clusterLeft: Math.round(q('.mini__ctl').getBoundingClientRect().left)
      };
    })()`);

    const img = await win.webContents.capturePage();
    fs.writeFileSync(`${OUT}-${tag}.png`, img.toPNG());
    // 直接从位图取像素：判断底色到底是「透出来了」还是「被什么东西盖住了」
    const bmp = img.toBitmap();
    const sz = img.getSize();
    const px = (x, y) => {
      const i = (y * sz.width + x) * 4; // BGRA
      return [bmp[i + 2], bmp[i + 1], bmp[i]];
    };
    dom.pxCorner = px(3, 3);
    dom.pxRight = px(sz.width - 6, Math.round(sz.height / 2));
    dom.pxRow = [5, 40, 120, 200, 280, sz.width - 6].map((x) => px(x, Math.round(sz.height / 2)));
    dom.pxTop = [5, 120, 200].map((x) => px(x, 6));

    // 诊断用：把底板层直接 display:none，看暗色会不会消失
    await win.webContents.executeJavaScript(
      "var b=document.querySelector('.mini__bg'); if(b) b.style.display='none';"
    );
    await sleep(150);
    const img2 = await win.webContents.capturePage();
    const bmp2 = img2.toBitmap();
    const sz2 = img2.getSize();
    dom.pxNoLayer = [5, 120, 200].map((x) => {
      const i = (6 * sz2.width + x) * 4;
      return [bmp2[i + 2], bmp2[i + 1], bmp2[i]];
    });
    dom.hoverOpacity = hoverOpacity;

    // 再喂空状态，确认不会崩
    win.webContents.send('mini:state', { track: null, cover: '', playing: false, position: 0, duration: 0, bg: 1, lyrics: false });
    await sleep(200);
    dom.idleOk = await win.webContents.executeJavaScript(
      "document.querySelector('#title').textContent === '未在播放' && document.querySelector('#art-img').hidden === true"
    );

    win.destroy();
    return dom;
  }

  try {
    report.plainM = await shoot(360, 'm', plain, true);
    report.lyricM = await shoot(360, 'lyric', withLyric);
    report.lyricS = await shoot(270, 'lyric-s', withLyric);
    report.lyricL = await shoot(520, 'lyric-l', withLyric);
    report.bareM = await shoot(360, 'bare', bare, false, true);
    report.halfM = await shoot(360, 'half', half, false, true);
  } catch (err) {
    report.error = String((err && err.message) || err);
  }

  console.log('[run]', JSON.stringify(report));
  app.exit(0);
});
