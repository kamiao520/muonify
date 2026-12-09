'use strict';

const { app, BrowserWindow, ipcMain, dialog, protocol, shell, net, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const fssync = require('node:fs');
const { Readable } = require('node:stream');
const { pathToFileURL } = require('node:url');
const { PartyServer } = require('./party-server');
const { SourceHost, proxyRemote } = require('./source-host');

const MIME = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff',
  '.ape': 'audio/x-ape',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

const isDev = process.argv.includes('--dev');
const withDemo = process.argv.includes('--demo');
const captureArg = (process.argv.find((a) => a.startsWith('--capture=')) || '').slice('--capture='.length);
// --run=<file.js> 在页面就绪后执行一段脚本，用于自动化验证（结果打到控制台）
const runArg = (process.argv.find((a) => a.startsWith('--run=')) || '').slice('--run='.length);
const AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.opus', '.wma', '.aiff', '.ape']);
// 歌词背景用的视频：.mp4 在音频那边是 audio/mp4，所以视频走单独的 v=1 分支，
// 不能直接改 MIME 表，否则会打断部分 mp4 音频源的播放。
const VIDEO_MIME = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
};

/** @type {BrowserWindow | null} */
let win = null;

// media:// 自定义协议：安全地把本地音频/封面喂给渲染层，避免 file:// 的越权问题
// corsEnabled 是给「画波形」用的：渲染层要 fetch 整段音频去解码，
// 不开这个开关跨源请求会被直接拒掉（audio 元素能播，fetch 不能）。
protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: false } },
]);

/* ==================== desktop mini player ====================
   独立置顶小窗。参考了 FH6KugouBridge 的 overlay，但去掉了它最容易
   踩的两个坑：默认点击穿透（用户以为卡死）、位置跑出屏幕找不回来。 */

let miniWin = null;
// 拖动时要把宽高一起写死：Windows 在非 100% 缩放下调 setBounds/setPosition
// 会顺手把尺寸也改了（Electron 的老问题），resizable:false 挡不住。
let miniSize = { w: 340, h: 102 };
// 记住歌词模式：改宽度/透明度时也得按当前模式算高度，不能让窗口忽高忽低
let miniHasLyrics = false;
// 鼠标悬停展开的详情态：高度多一截，底边固定往上长
let miniExpanded = false;

/** 以窗口真实尺寸为准，避免高 DPI 下 1-2px 的取整差被当成「尺寸被改了」 */
function rememberMiniSize() {
  if (!miniWin || miniWin.isDestroyed()) return;
  const b = miniWin.getBounds();
  miniSize = { w: b.width, h: b.height };
}

/* 展开 / 收起的高度补间。
   setBounds 一把改到位会「啪」地跳一格，里面内容又是淡入的，
   两边节奏对不上就显得生硬。Electron 在 Windows 下没有
   setBounds({ animate: true })（那是 macOS 限定），只能自己按帧算。
   底边固定、往上长，和 hover 展开的方向一致。 */
let miniTween = null;

function stopMiniTween() {
  if (miniTween) {
    clearInterval(miniTween.timer);
    miniTween = null;
  }
}

function tweenMiniHeight(w, h) {
  if (!miniWin || miniWin.isDestroyed()) return;
  if (miniTween && miniTween.h === h && miniTween.w === w) return; // 已经在去这个尺寸的路上
  const cur = miniWin.getBounds();
  stopMiniTween();
  const bottom = cur.y + cur.height;
  const t0 = Date.now();
  // 展开 240ms / 收起 200ms：出去比进来略快，收起时那段「框还高、字已少」的
  // 空窗期也能短一点
  const DUR = h < cur.height ? 200 : 240;
  let prevH = -1;

  const step = () => {
    if (!miniWin || miniWin.isDestroyed()) {
      stopMiniTween();
      return;
    }
    const t = Math.min(1, (Date.now() - t0) / DUR);
    // smootherstep：两端速度都为 0。原先是 ease-out cubic，启动那一下速度是 3 倍，
    // 视觉上就是「先猛拉一下再慢慢爬」，生硬感主要来自这个起步
    const e = t * t * t * (t * (t * 6 - 15) + 10);
    const hh = Math.round(cur.height + (h - cur.height) * e);
    // 一帧里高度没变就别再调 setBounds，省得触发多余的重排
    if (hh !== prevH) {
      prevH = hh;
      const pos = clampToWorkArea(cur.x, bottom - hh, w, hh);
      miniWin.setBounds({ x: pos.x, y: pos.y, width: w, height: hh });
    }
    if (t >= 1) stopMiniTween();
  };

  miniTween = { h, w, timer: setInterval(step, 16) };
  step();
}

/** 收起态也要带一行歌词，所以 base 之外只加一行的量；
    展开态两行歌词 + 歌手 + 时间 + 切歌，需要更大一截 */
function miniHeightFor(w, lyrics, expanded) {
  const base = Math.round(Math.min(150, Math.max(84, w * 0.3)));
  const wide = w >= 340;
  if (!expanded) return lyrics ? base + (wide ? 30 : 24) : base;
  const extra = lyrics ? (wide ? 88 : 64) : wide ? 58 : 40;
  return Math.round(Math.min(286, base + extra));
}

/** 1 = 完全不透明。留一条 12% 的底线：再低窗口就几乎看不见，也点不到自己了 */
const MIN_OPACITY = 0.12;

function clampOpacity(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 1;
  return Math.min(1, Math.max(MIN_OPACITY, n));
}

/** 保证窗口至少有一部分落在某块屏幕里（换显示器/改分辨率后不会失联） */
function clampToWorkArea(x, y, w, h) {
  const area = screen.getDisplayNearestPoint({ x: Math.round(x + w / 2), y: Math.round(y + h / 2) }).workArea;
  return {
    x: Math.min(Math.max(Math.round(x), area.x), Math.max(area.x, area.x + area.width - w)),
    y: Math.min(Math.max(Math.round(y), area.y), Math.max(area.y, area.y + area.height - h)),
  };
}

function defaultMiniPos(w, h) {
  const area = screen.getPrimaryDisplay().workArea;
  return { x: area.x + area.width - w - 28, y: area.y + area.height - h - 28 };
}

function createMini(opts) {
  opts = opts || {};
  if (opts.lyrics !== undefined) miniHasLyrics = !!opts.lyrics;
  const w = Math.round(Math.min(560, Math.max(240, opts.w || 340)));
  const h = miniHeightFor(w, opts.lyrics, miniExpanded);
  let pos = { x: opts.x, y: opts.y };
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) pos = defaultMiniPos(w, h);
  pos = clampToWorkArea(pos.x, pos.y, w, h);

  if (miniWin && !miniWin.isDestroyed()) {
    miniWin.setBounds({ x: pos.x, y: pos.y, width: w, height: h });
    rememberMiniSize();
    miniWin.setAlwaysOnTop(opts.alwaysOnTop !== false, 'screen-saver');
    miniWin.setOpacity(clampOpacity(opts.opacity));
    if (!miniWin.isVisible()) miniWin.showInactive();
    return miniWin;
  }

  miniWin = new BrowserWindow({
    width: w,
    height: h,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: opts.alwaysOnTop !== false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  // screen-saver 层级才压得住无边框全屏的游戏
  miniWin.setAlwaysOnTop(opts.alwaysOnTop !== false, 'screen-saver');
  miniWin.setOpacity(clampOpacity(opts.opacity));
  miniWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  rememberMiniSize(); // 用实际尺寸而不是请求值：高 DPI 下会差 1-2px，差一点就会误判成「被改大了」
  miniWin.loadFile(path.join(__dirname, '..', 'src', 'mini.html'));

  miniWin.once('ready-to-show', () => {
    if (miniWin) miniWin.showInactive(); // 不抢主窗口/游戏的焦点
  });

  miniWin.on('moved', () => {
    if (!miniWin) return;
    const [x, y] = miniWin.getPosition();
    if (win && !win.isDestroyed()) win.webContents.send('mini:moved', { x, y });
  });

  miniWin.on('closed', () => {
    miniWin = null;
    if (win && !win.isDestroyed()) win.webContents.send('mini:closed');
  });

  return miniWin;
}

/**
 * 移动悬浮窗，同时把尺寸钉死。
 * Windows 在非 100% 缩放下移动窗口会把尺寸也改掉（Electron 老问题），
 * 所以每次都显式带上宽高；万一起了变化，再短暂放开 resizable 强写一次。
 */
function placeMini(x, y) {
  if (!miniWin || miniWin.isDestroyed()) return;
  // 拖拽开始时若正处在展开/收起的补间里，先停掉，否则拖一下高度会自己跳
  stopMiniTween();
  const { w, h } = miniSize;
  miniWin.setBounds({ x, y, width: w, height: h }, false);
  const b = miniWin.getBounds();
  if (b.width !== w || b.height !== h) {
    miniWin.setResizable(true);
    miniWin.setBounds({ x: b.x, y: b.y, width: w, height: h }, false);
    miniWin.setResizable(false);
  }
}

function syncMini(opts) {
  if (!miniWin || miniWin.isDestroyed()) return;
  opts = opts || {};
  if (opts.lyrics !== undefined) miniHasLyrics = !!opts.lyrics;
  const w = Math.round(Math.min(560, Math.max(240, opts.w || miniWin.getBounds().width)));
  const h = miniHeightFor(w, miniHasLyrics, miniExpanded);
  miniSize = { w, h };
  const cur = miniWin.getBounds();
  // 底边锚定：展开/收起时窗口往上长，不然贴着屏幕底会一路往下掉
  if (cur.width !== w) {
    // 拖宽度是用户在拉边框，跟手就行，别做补间
    stopMiniTween();
    const pos = clampToWorkArea(cur.x, cur.y + cur.height - h, w, h);
    miniWin.setBounds({ x: pos.x, y: pos.y, width: w, height: h });
    rememberMiniSize();
  } else if (cur.height !== h) {
    tweenMiniHeight(w, h);
  }
  if (opts.alwaysOnTop !== undefined) miniWin.setAlwaysOnTop(!!opts.alwaysOnTop, 'screen-saver');
  if (opts.opacity !== undefined) miniWin.setOpacity(clampOpacity(opts.opacity));
}

function closeMini() {
  stopMiniTween();
  if (miniWin && !miniWin.isDestroyed()) miniWin.destroy();
  miniWin = null;
  miniExpanded = false; // 下次打开从头来，别带着上次的展开态
}

function createWindow() {
  // idempotent: never build a second window. A duplicate call (double-click,
  // second-instance landing during startup, macOS activate) only raises the
  // one we already have.
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.moveTop();
    win.focus();
    return;
  }

  const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#08080b',
    icon: fssync.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });

  const indexPath = path.join(__dirname, '..', 'src', 'index.html');
  win.loadFile(indexPath, withDemo ? { query: { demo: '1' } } : undefined);

  win.once('ready-to-show', () => {
    win.show();
    if (isDev) win.webContents.openDevTools({ mode: 'detach' });
  });

  /* 窗口看不见的时候，没有理由继续按「正在用」的标准喂它：
     - backgroundThrottling 开着（true = 节流）之后，Chromium 会把定时器和合成降频，
       最小化状态下 GPU 那 200 多 MB 才肯松手；
     - 同时通知渲染进程，把 backdrop-filter（17 处模糊 pass）和循环动画停掉。
     回到前台立刻恢复，交互手感和以前一致。 */
  function syncVisibilityMode() {
    if (!win || win.isDestroyed()) return;
    const live = win.isVisible() && !win.isMinimized();
    try {
      if (win.webContents && typeof win.webContents.setBackgroundThrottling === 'function') {
        win.webContents.setBackgroundThrottling(!live);
      }
      if (!win.webContents.isDestroyed()) win.webContents.send('window:visibility', { visible: live });
    } catch {}
  }
  for (const ev of ['minimize', 'restore', 'show', 'hide']) win.on(ev, syncVisibilityMode);

  // 主窗口关了，悬浮窗不能孤零零留着把进程撑住
  win.on('closed', () => {
    win = null;
    closeMini();
  });

  if (isDev || captureArg) {
    win.webContents.on('console-message', (_e, level, message, line, source) => {
      console.log('[renderer]', message, source ? `${source}:${line}` : '');
    });
  }

  // 只跑脚本、不截图：执行完直接退出
  if (runArg && !captureArg) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const out = await win.webContents.executeJavaScript(await fs.readFile(runArg, 'utf8'));
          console.log('[run]', JSON.stringify(out));
        } catch (err) {
          console.error('[run] failed', err && err.message);
        }
        app.exit(0);
      }, 2500);
    });
  }

  if (captureArg) {
    const scanArg = (process.argv.find((a) => a.startsWith('--scan=')) || '').slice('--scan='.length);
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          if (runArg) {
            const out = await win.webContents.executeJavaScript(await fs.readFile(runArg, 'utf8'));
            console.log('[run]', JSON.stringify(out));
            await new Promise((r) => setTimeout(r, 1500));
          }
          if (scanArg) {
            const files = await win.webContents.executeJavaScript(
              `MU.library.importPaths(${JSON.stringify([scanArg])}).then(r => r.added).catch(e => 'ERR ' + e.message)`
            );
            console.log('[capture] scanned', files);
            await new Promise((r) => setTimeout(r, 2200));
          }
          if (process.argv.includes('--play')) {
            const info = await win.webContents.executeJavaScript(`
              (function(){
                try {
                  var list = MU.library.lib.tracks;
                  if (!list.length) return { ok:false, reason:'empty' };
                  var t = list[0];
                  var out = { ok:true, count:list.length, title:t.title, path:t.path, url:String(t.url||'').slice(0,90) };
                  MU.views.playTrackIn(t, list);
                  out.src = String(MU.player.audio.src||'').slice(0,90);
                  return out;
                } catch(e) {
                  return { err: e.message, stack: String(e.stack||'').slice(0,400) };
                }
              })()
            `);
            console.log('[capture] play', JSON.stringify(info));
            await new Promise((r) => setTimeout(r, 2600));
            const state = await win.webContents.executeJavaScript(`
              (function(){
                try {
                  var a = MU.player.audio;
                  return { t:+a.currentTime.toFixed(2), dur:+(a.duration||0).toFixed(2), paused:a.paused, err:a.error?a.error.code:0, playing:MU.player.playing, cur: MU.player.current ? MU.player.current.title : null };
                } catch(e) { return { err: e.message }; }
              })()
            `);
            console.log('[capture] audio', JSON.stringify(state));
          }
          if (process.argv.includes('--lyrics')) {
            await win.webContents.executeJavaScript('MU.lyricsView.openStage()');
            await new Promise((r) => setTimeout(r, 900));
          }
          const img = await win.webContents.capturePage();
          await fs.writeFile(captureArg, img.toPNG());
          console.log('[capture] saved', captureArg);
        } catch (err) {
          console.error('[capture] failed', err);
        }
        app.exit(0);
      }, 2600);
    });
  }

  // 外链一律走系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 事件触发时 isFullScreen() 还没翻过来，照原样读会晚一拍，
  // 表现就是「进了全屏但界面没变」。这里以事件名称为准。
  const pushWinState = (patch) => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send(
      'window:state',
      Object.assign({ maximized: win.isMaximized(), fullscreen: win.isFullScreen() }, patch)
    );
  };
  win.on('maximize', () => pushWinState({ maximized: true }));
  win.on('unmaximize', () => pushWinState({ maximized: false }));
  win.on('enter-full-screen', () => pushWinState({ fullscreen: true }));
  win.on('leave-full-screen', () => pushWinState({ fullscreen: false }));
}

/* ---------------- single instance ----------------
   Double-clicking the exe again must raise the running window instead of
   spawning a second copy (which is what happened before this lock). */
const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    // a second launch with --capture/--scan is a scripted run, not a user click
    if (argv && argv.some((a) => a.startsWith('--capture='))) return;

    // the user clicked the exe again: surface the existing window
    console.log('[single-instance] second launch detected, raising window');

    if (!win || win.isDestroyed()) {
      // second click landed while the app was still booting: the ready handler
      // is about to build the window, so don't race it into existence here
      if (app.isReady()) createWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    // Windows can refuse a plain focus() when the caller lost foreground rights
    // (this is exactly the double-click-from-explorer case), so also lift it.
    win.moveTop();
    win.focus();
  });
}

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;

  protocol.handle('media', async (request) => {
    try {
      const url = new URL(request.url);

      // remote streaming source: proxied so the renderer stays same-origin
      if (url.host === 'remote') {
        const target = url.searchParams.get('u');
        if (!target) return new Response('missing url', { status: 400 });
        const upstream = await proxyRemote(target, request.headers.get('range'));
        const headers = {
          'Content-Type': upstream.headers['content-type'] || 'audio/mpeg',
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        };
        for (const k of ['content-length', 'content-range']) {
          if (upstream.headers[k]) headers[k === 'content-length' ? 'Content-Length' : 'Content-Range'] = upstream.headers[k];
        }
        return new Response(Readable.toWeb(upstream), { status: upstream.statusCode || 200, headers });
      }

      const filePath = decodeURIComponent(url.searchParams.get('p') || '');
      if (!filePath || !path.isAbsolute(filePath)) return new Response('bad path', { status: 400 });
      const ext = path.extname(filePath).toLowerCase();
      // v=1：歌词背景的视频帧，按 video/* 回；其余仍按音频/图片的老规则
      const wantVideo = url.searchParams.get('v') === '1';
      if (wantVideo) {
        if (!VIDEO_MIME[ext]) return new Response('forbidden type', { status: 403 });
      } else if (!AUDIO_EXT.has(ext) && !MIME[ext]) {
        return new Response('forbidden type', { status: 403 });
      }

      let stat;
      try {
        stat = await fs.stat(filePath);
      } catch {
        return new Response('not found', { status: 404 });
      }

      const mime = (wantVideo ? VIDEO_MIME[ext] : MIME[ext]) || 'application/octet-stream';
      const range = request.headers.get('range');

      // Range support is required for seeking and for the element to know duration
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = m && m[1] ? parseInt(m[1], 10) : 0;
        let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
        if (!isFinite(start) || start < 0) start = 0;
        if (!isFinite(end) || end >= stat.size) end = stat.size - 1;
        if (start > end) return new Response('bad range', { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
        const stream = fssync.createReadStream(filePath, { start, end });
        return new Response(Readable.toWeb(stream), {
          status: 206,
          headers: {
            'Content-Type': mime,
            'Content-Length': String(end - start + 1),
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store',
          },
        });
      }

      return new Response(Readable.toWeb(fssync.createReadStream(filePath)), {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(stat.size),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        },
      });
    } catch (err) {
      return new Response(String(err && err.message), { status: 500 });
    }
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/* ---------------- window controls ---------------- */
ipcMain.handle('window:minimize', () => win && win.minimize());
ipcMain.handle('window:toggle-maximize', () => {
  if (!win) return false;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
});
ipcMain.handle('window:close', () => win && win.close());
ipcMain.handle('window:state', () => ({ maximized: !!win && win.isMaximized(), fullscreen: !!win && win.isFullScreen() }));

/* ---------------- library scanning ---------------- */
async function walk(dir, out, depth = 0) {
  if (depth > 8) return;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (/^(node_modules|System Volume Information|\$RECYCLE\.BIN)$/i.test(entry.name)) continue;
      await walk(full, out, depth + 1);
    } else if (AUDIO_EXT.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
      if (out.length >= 20000) return;
    }
  }
}

ipcMain.handle('library:pickFolder', async () => {
  if (!win) return null;
  const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: '选择音乐文件夹' });
  if (res.canceled || !res.filePaths[0]) return null;
  return res.filePaths[0];
});

ipcMain.handle('library:scan', async (_e, roots) => {
  const dirs = Array.isArray(roots) ? roots : [roots].filter(Boolean);
  const files = [];
  for (const d of dirs) {
    if (typeof d === 'string' && d) await walk(d, files);
  }
  return files;
});

ipcMain.handle('library:readFile', async (_e, filePath) => {
  const buf = await fs.readFile(filePath);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

ipcMain.handle('library:stat', async (_e, filePath) => {
  try {
    const s = await fs.stat(filePath);
    return { size: s.size, mtime: s.mtimeMs };
  } catch {
    return null;
  }
});

ipcMain.handle('library:readRange', async (_e, filePath, start, length) => {
  let handle;
  try {
    const s = await fs.stat(filePath);
    const from = Math.max(0, Math.min(start | 0, s.size));
    const len = Math.max(0, Math.min(length | 0, s.size - from));
    if (len === 0) return new ArrayBuffer(0);
    handle = await fs.open(filePath, 'r');
    const buf = Buffer.allocUnsafe(len);
    const { bytesRead } = await handle.read(buf, 0, len, from);
    const out = buf.subarray(0, bytesRead);
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
  } catch {
    return new ArrayBuffer(0);
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
});

ipcMain.handle('library:readText', async (_e, filePath) => {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
});

ipcMain.handle('library:exists', async (_e, filePath) => {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('app:mediaUrl', (_e, filePath) => `media://local/?p=${encodeURIComponent(filePath)}`);

/* ---------------- 歌词背景 ---------------- */
// 手动选一张图/一段视频当歌词页背景
ipcMain.handle('lyrics:pickBg', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择歌词背景',
    properties: ['openFile'],
    filters: [
      { name: '图片或视频', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'mp4', 'm4v', 'webm', 'mov', 'ogv'] },
      { name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] },
      { name: '视频', extensions: ['mp4', 'm4v', 'webm', 'mov', 'ogv'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
  return { ok: true, path: r.filePaths[0] };
});

/** Wallpaper Engine 的配置可能在任意一个 Steam 库里，按常见位置找一遍 */
function findWeConfig() {
  const roots = [];
  const driveLetters = ['C', 'D', 'E', 'F', 'G', 'H'];
  for (const d of driveLetters) {
    roots.push(`${d}:\\Program Files (x86)\\Steam\\steamapps\\common\\wallpaper_engine\\config.json`);
    roots.push(`${d}:\\Program Files\\Steam\\steamapps\\common\\wallpaper_engine\\config.json`);
    roots.push(`${d}:\\Steam\\steamapps\\common\\wallpaper_engine\\config.json`);
    roots.push(`${d}:\\SteamLibrary\\steamapps\\common\\wallpaper_engine\\config.json`);
  }
  for (const p of roots) {
    if (fssync.existsSync(p)) return p;
  }
  // 自定义库：从 Steam 的 libraryfolders.vdf 里捞 steamapps 路径
  const vdf = 'C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf';
  try {
    const txt = fssync.readFileSync(vdf, 'utf8');
    for (const m of txt.matchAll(/"path"\s+"([^"]+)"/g)) {
      const p = path.join(m[1], 'steamapps', 'common', 'wallpaper_engine', 'config.json');
      if (fssync.existsSync(p)) return p;
    }
  } catch {}
  return null;
}

// 读 WE 当前壁纸：只有视频类（mp4/webm/…）能直接播，
// scene.pkg 是它自家的场景包、project.json 是 web/scene 工程，都得 WE 运行时来渲染
ipcMain.handle('lyrics:weWallpaper', async () => {
  const cfgPath = findWeConfig();
  if (!cfgPath) return { ok: false, reason: 'no-we' };
  let cfg;
  try {
    cfg = JSON.parse(fssync.readFileSync(cfgPath, 'utf8'));
  } catch {
    return { ok: false, reason: 'bad-config' };
  }
  // 顶层键是用户名（外加一个 ?installdirectory），取带 general.wallpaperconfig 的那个
  let node = null;
  for (const [k, v] of Object.entries(cfg)) {
    if (k.startsWith('?') || !v || typeof v !== 'object') continue;
    if (v.general && v.general.wallpaperconfig) {
      node = v.general.wallpaperconfig;
      break;
    }
  }
  if (!node) return { ok: false, reason: 'bad-config' };
  const monitors = node.selectedwallpapers || {};
  const first = Object.keys(monitors)[0];
  const file = first && monitors[first] && monitors[first].file;
  if (!file) return { ok: false, reason: 'no-wallpaper' };

  const ext = path.extname(file).toLowerCase();
  const isVideo = !!VIDEO_MIME[ext];
  const isImage = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'].includes(ext);
  const exists = fssync.existsSync(file);
  return {
    ok: isVideo || isImage,
    path: file,
    kind: isVideo ? 'video' : isImage ? 'image' : ext === '.pkg' ? 'scene' : 'web',
    exists,
    configPath: cfgPath,
  };
});

/* ---------------- 背景库 ----------------
   导入式背景：不做实时渲染，只把「浏览器能直接播」的资产复制进 userData/backgrounds。
   图片和视频零额外依赖；scene.pkg 是壁纸引擎的私有场景包，外部画不了，
   扫库时如实标成导不了，并给「在壁纸引擎里录一段」的路子。 */
const BG_IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'];
const BG_MAX_ITEMS = 400;

function bgRoot() {
  return path.join(app.getPath('userData'), 'backgrounds');
}
function bgIndexFile() {
  return path.join(bgRoot(), 'index.json');
}
function bgKindOf(p) {
  const ext = path.extname(String(p || '')).toLowerCase();
  if (VIDEO_MIME[ext]) return 'video';
  if (BG_IMAGE_EXT.includes(ext)) return 'image';
  return null;
}
function bgSafeName(s) {
  return (
    String(s || '')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || 'background'
  );
}
async function bgReadIndex() {
  try {
    const raw = JSON.parse(await fs.readFile(bgIndexFile(), 'utf8'));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}
async function bgWriteIndex(list) {
  await fs.mkdir(bgRoot(), { recursive: true });
  await fs.writeFile(bgIndexFile(), JSON.stringify(list, null, 2), 'utf8');
}

/** 工坊目录：WE 安装所在的库，外加 libraryfolders.vdf 里登记的所有库 */
function workshopRoots() {
  const out = [];
  const push = (steamRoot) => {
    if (!steamRoot) return;
    const p = path.join(steamRoot, 'steamapps', 'workshop', 'content', '431960');
    if (fssync.existsSync(p) && !out.includes(p)) out.push(p);
  };
  const cfg = findWeConfig();
  if (cfg) push(path.resolve(cfg, '../../../..'));
  try {
    const txt = fssync.readFileSync('C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf', 'utf8');
    for (const m of txt.matchAll(/"path"\s+"([^"]+)"/g)) push(m[1].replace(/\\\\/g, '\\'));
  } catch {}
  return out;
}

/** 扫一遍工坊目录，每条给出「能不能导」和导不了的原因 */
async function scanWeLibrary() {
  const roots = workshopRoots();
  if (!roots.length) return { ok: false, reason: 'no-we', items: [] };
  const items = [];
  const seen = new Set();
  for (const root of roots) {
    let dirs = [];
    try {
      dirs = await fs.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirs) {
      if (!d.isDirectory() || seen.has(d.name)) continue;
      seen.add(d.name);
      const dir = path.join(root, d.name);
      let proj = null;
      try {
        proj = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'));
      } catch {}
      const declared = String((proj && proj.type) || '').toLowerCase();
      let fileAbs = null;
      if (proj && proj.file) {
        const cand = path.join(dir, String(proj.file));
        if (fssync.existsSync(cand)) fileAbs = cand;
      }
      if (!fileAbs) {
        // project.json 缺字段或干脆没有：只捡视频。
        // 场景工程的目录里一般躺着 preview.jpg，按图片捡会把场景壁纸误判成「一张图」
        let names = [];
        try {
          names = await fs.readdir(dir);
        } catch {}
        const pick = names.find((n) => VIDEO_MIME[path.extname(n).toLowerCase()]);
        if (pick) fileAbs = path.join(dir, pick);
      }
      const kind = fileAbs ? bgKindOf(fileAbs) : null;
      let why = '';
      if (!kind) {
        const declFile = String((proj && proj.file) || '');
        if (declared === 'scene' || /\.pkg$/i.test(declFile)) {
          why = '场景壁纸（scene.pkg）只有壁纸引擎自己能画，导不了；可以在壁纸引擎里录成 mp4 再导';
        } else if (declared === 'web') {
          why = '网页壁纸是网页工程，导不了';
        } else if (declared === 'application') {
          why = '应用类壁纸要启动第三方程序，导不了';
        } else {
          why = '这个工程里没找到能播的图片或视频';
        }
      }
      let size = 0;
      if (kind) {
        try {
          size = (await fs.stat(fileAbs)).size;
        } catch {}
      }
      let preview = null;
      if (proj && proj.preview) {
        const p = path.join(dir, String(proj.preview));
        if (fssync.existsSync(p)) preview = p;
      }
      if (!preview && kind === 'image') preview = fileAbs;
      if (!preview) {
        for (const n of ['preview.jpg', 'preview.png', 'preview.gif']) {
          const p = path.join(dir, n);
          if (fssync.existsSync(p)) {
            preview = p;
            break;
          }
        }
      }
      items.push({
        id: d.name,
        title: (proj && proj.title) || d.name,
        kind,
        why,
        file: fileAbs,
        preview,
        size,
      });
    }
  }
  // 能导的排前面，其余按标题排
  items.sort((a, b) => (b.kind ? 1 : 0) - (a.kind ? 1 : 0) || String(a.title).localeCompare(String(b.title)));
  return { ok: true, items: items.slice(0, BG_MAX_ITEMS) };
}

/** 复制一份进背景库，原文件删了也不影响 */
async function bgAddFile(src, meta) {
  const kind = bgKindOf(src);
  if (!kind) return null;
  await fs.mkdir(bgRoot(), { recursive: true });
  const ext = path.extname(src).toLowerCase();
  const id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const dest = path.join(bgRoot(), `${id}_${bgSafeName(meta.name)}${ext}`);
  await fs.copyFile(src, dest);
  let bytes = 0;
  try {
    bytes = (await fs.stat(dest)).size;
  } catch {}
  let thumb = null;
  if (meta.preview && meta.preview !== src && fssync.existsSync(meta.preview)) {
    const tExt = path.extname(meta.preview).toLowerCase() || '.jpg';
    const tDest = path.join(bgRoot(), `${id}.thumb${tExt}`);
    try {
      await fs.copyFile(meta.preview, tDest);
      thumb = tDest;
    } catch {}
  }
  return {
    id,
    name: meta.name || '背景',
    file: dest,
    type: kind,
    thumb,
    src: meta.src || 'file',
    srcKey: meta.srcKey || null,
    bytes,
    addedAt: Date.now(),
  };
}

ipcMain.handle('bg:weLibrary', async () => scanWeLibrary());

ipcMain.handle('bg:list', async () => {
  const index = await bgReadIndex();
  const out = [];
  for (const row of index) {
    if (row && row.file && fssync.existsSync(row.file)) out.push(row);
  }
  // 手动丢进目录的文件也认，省得非要走导入流程
  try {
    const names = await fs.readdir(bgRoot());
    for (const n of names) {
      if (n === 'index.json' || /\.thumb\./i.test(n)) continue;
      const p = path.join(bgRoot(), n);
      if (out.some((r) => r.file === p)) continue;
      const kind = bgKindOf(n);
      if (!kind) continue;
      let bytes = 0;
      try {
        bytes = (await fs.stat(p)).size;
      } catch {}
      out.push({
        id: n,
        name: n.replace(/\.[^.]+$/, '').replace(/^b[a-z0-9]+_/i, ''),
        file: p,
        type: kind,
        thumb: null,
        src: 'file',
        bytes,
        addedAt: 0,
      });
    }
  } catch {}
  out.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  if (out.length !== index.length) await bgWriteIndex(out);
  return { ok: true, items: out, dir: bgRoot() };
});

ipcMain.handle('bg:importWe', async (_e, ids) => {
  const want = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
  const scan = await scanWeLibrary();
  if (!scan.ok) return scan;
  const index = await bgReadIndex();
  const done = new Set(index.map((r) => r && r.srcKey).filter(Boolean));
  const added = [];
  const skipped = [];
  for (const it of scan.items) {
    if (!want.has(String(it.id))) continue;
    if (!it.kind || !it.file) {
      skipped.push({ id: it.id, title: it.title, why: it.why });
      continue;
    }
    if (done.has(it.id)) {
      skipped.push({ id: it.id, title: it.title, why: '已经导入过了' });
      continue;
    }
    const row = await bgAddFile(it.file, { name: it.title, src: 'we', srcKey: it.id, preview: it.preview });
    if (row) {
      index.push(row);
      done.add(it.id);
      added.push(row);
    }
  }
  await bgWriteIndex(index);
  return { ok: true, added, skipped, items: index };
});

ipcMain.handle('bg:importFiles', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '导入背景',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '图片或视频', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'mp4', 'm4v', 'webm', 'mov', 'ogv'] },
      { name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] },
      { name: '视频', extensions: ['mp4', 'm4v', 'webm', 'mov', 'ogv'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
  const index = await bgReadIndex();
  const added = [];
  for (const p of r.filePaths) {
    const name = path.basename(p, path.extname(p));
    const row = await bgAddFile(p, { name, src: 'file' });
    if (row) {
      index.push(row);
      added.push(row);
    }
  }
  await bgWriteIndex(index);
  return { ok: true, added, items: index };
});

ipcMain.handle('bg:remove', async (_e, id) => {
  const index = await bgReadIndex();
  const hit = index.find((r) => r && (r.id === id || r.file === id));
  if (!hit) return { ok: false };
  try {
    await fs.unlink(hit.file);
  } catch {}
  if (hit.thumb) {
    try {
      await fs.unlink(hit.thumb);
    } catch {}
  }
  const rest = index.filter((r) => r && r.id !== hit.id);
  await bgWriteIndex(rest);
  return { ok: true, items: rest };
});

ipcMain.handle('bg:reveal', async (_e, id) => {
  const index = await bgReadIndex();
  const hit = index.find((r) => r && r.id === id);
  shell.showItemInFolder(hit && hit.file ? hit.file : bgRoot());
  return { ok: true };
});

/* ---------------- config persistence ---------------- */
function configPath() {
  return path.join(app.getPath('userData'), 'muonium-state.json');
}

ipcMain.handle('state:load', async () => {
  try {
    return JSON.parse(await fs.readFile(configPath(), 'utf8'));
  } catch {
    return null;
  }
});

ipcMain.handle('state:save', async (_e, data) => {
  try {
    await fs.mkdir(path.dirname(configPath()), { recursive: true });
    await fs.writeFile(configPath(), JSON.stringify(data), 'utf8');
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('app:openExternal', (_e, url) => {
  if (/^https?:/.test(url)) shell.openExternal(url);
});

ipcMain.handle('app:platform', () => process.platform);
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('app:minimizeToTrayHint', () => true);

/* ---------------- streaming source plugins ---------------- */
const sources = new SourceHost(path.join(app.getPath('userData'), 'sources'));

ipcMain.handle('source:list', async (_e, reload) => {
  if (reload) await sources.loadAll();
  return sources.list();
});

ipcMain.handle('source:search', async (_e, keyword) => {
  if (!sources.sources.size) await sources.loadAll();
  return sources.search(String(keyword || ''));
});

ipcMain.handle('source:url', async (_e, sourceId, song) => {
  try {
    const out = await sources.getUrl(sourceId, song);
    return {
      ok: true,
      url: out.url,
      proxy: `media://remote/?u=${encodeURIComponent(out.url)}`,
      quality: { label: out.quality || '', bitrate: out.bitrate || 0, format: out.format || '', size: out.size || 0, trial: !!out.trial },
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle('source:lyric', async (_e, sourceId, song) => {
  try {
    return await sources.getLyric(sourceId, song);
  } catch {
    return null;
  }
});

ipcMain.handle('source:openDir', async () => {
  await sources.ensureDir();
  shell.openPath(sources.dir);
  return sources.dir;
});

/* 账号歌单：插件可选能力，未登录时返回带 error 的项让界面提示 */
ipcMain.handle('source:account', async (_e, sourceId) => {
  if (!sources.sources.size) await sources.loadAll();
  return sources.getAccount(sourceId || null);
});

ipcMain.handle('source:playlists', async (_e, sourceId) => {
  if (!sources.sources.size) await sources.loadAll();
  return sources.listPlaylists(sourceId || null);
});

ipcMain.handle('source:playlistTracks', async (_e, sourceId, listId, page) => {
  try {
    return { ok: true, list: await sources.getPlaylistTracks(sourceId, listId, page) };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle('source:dir', () => sources.dir);

/* ---------------- 音源登录 ----------------
   统一入口：扫码、轮询、退出都走这里。凭据由插件自己写本地文件，
   宿主只负责把二维码和状态转给界面，不保存 token。 */
ipcMain.handle('source:loginStart', async (_e, sourceId) => {
  try {
    if (!sources.sources.size) await sources.loadAll();
    const r = await sources.loginStart(sourceId);
    return { ok: true, ...(r || {}) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle('source:loginPoll', async (_e, sourceId, key) => {
  try {
    const r = await sources.loginPoll(sourceId, key);
    return { ok: true, ...(r || {}) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle('source:loginCancel', (_e, sourceId, key) => sources.loginCancel(sourceId, key));

ipcMain.handle('source:loginStatus', async (_e, sourceId) => {
  if (!sources.sources.size) await sources.loadAll();
  return sources.loginStatus(sourceId);
});

ipcMain.handle('source:logout', async (_e, sourceId) => {
  try {
    return await sources.logout(sourceId);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* ---------------- desktop mini player IPC ---------------- */

ipcMain.handle('mini:open', (_e, opts) => {
  try {
    createMini(opts);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle('mini:close', () => {
  closeMini();
  return { ok: true };
});

ipcMain.handle('mini:sync', (_e, opts) => {
  try {
    syncMini(opts);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle('mini:info', () => {
  if (!miniWin || miniWin.isDestroyed()) return { open: false };
  const b = miniWin.getBounds();
  return { open: true, x: b.x, y: b.y, w: b.width, h: b.height };
});

// 播放状态：主窗口 -> 悬浮窗
ipcMain.on('mini:expand', (_e, on) => {
  if (!miniWin || miniWin.isDestroyed()) return;
  const next = !!on;
  if (miniExpanded === next) return;
  miniExpanded = next;
  syncMini({});
});

ipcMain.on('mini:push', (_e, payload) => {
  if (miniWin && !miniWin.isDestroyed()) miniWin.webContents.send('mini:state', payload);
});

// 控制指令：悬浮窗 -> 主窗口
ipcMain.on('mini:cmd', (_e, cmd) => {
  if (win && !win.isDestroyed()) win.webContents.send('mini:cmd', cmd);
});

ipcMain.on('mini:move', (_e, x, y) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  placeMini(Math.round(x), Math.round(y));
});

// 拖动结束提交一次位置。setBounds 是程序化移动，Electron 不会发 'moved'，
// 不主动同步的话关掉重开就回到默认角落了。
ipcMain.on('mini:commit', () => {
  if (!miniWin || miniWin.isDestroyed()) return;
  const b = miniWin.getBounds();
  if (win && !win.isDestroyed()) win.webContents.send('mini:moved', { x: b.x, y: b.y });
});

/* ---------------- listen-together room ---------------- */
const party = new PartyServer();

ipcMain.handle('party:start', async (_e, port) => {
  try {
    const info = await party.start(port);
    return Object.assign({ ok: true }, info);
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle('party:stop', () => {
  party.stop();
  return { ok: true };
});

ipcMain.handle('party:info', () => ({ port: party.port, clients: party.clients.size, running: !!party.server }));

ipcMain.handle('net:localIp', () => {
  try {
    const os = require('node:os');
    const nets = os.networkInterfaces();
    const candidates = [];
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        if (net.family !== 'IPv4' || net.internal) continue;
        candidates.push({ name, address: net.address });
      }
    }
    // prefer typical LAN ranges
    const lan = candidates.find((c) => /^192\.168\./.test(c.address)) || candidates.find((c) => /^10\./.test(c.address)) || candidates.find((c) => /^172\.(1[6-9]|2\d|3[01])\./.test(c.address));
    return (lan || candidates[0] || { address: '127.0.0.1' }).address;
  } catch {
    return '127.0.0.1';
  }
});

ipcMain.on('app:fullscreen', (_e, on) => {
  if (win) win.setFullScreen(!!on);
});

process.on('uncaughtException', (err) => {
  console.error('[main] uncaught', err);
});
