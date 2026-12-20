'use strict';

const { app, BrowserWindow, ipcMain, dialog, protocol, shell, net, screen, session, Tray, Menu, nativeImage, globalShortcut, clipboard } = require('electron');
const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fssync = require('node:fs');
const { Readable } = require('node:stream');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { PartyServer } = require('./party-server');
const { KugouParty } = require('./kugou-party');
const { NeteaseParty } = require('./netease-party');
const { SourceHost, proxyRemote, errText } = require('./source-host');
const { SourceAdmin } = require('./source-admin');
const { DiscordRPC } = require('./discord-rpc');
const { Scrobbler } = require('./scrobble');
const { createSubsonicApi, loadServerConfig, saveServerConfig, testSubsonic, normalizeBase } = require('./subsonic');
const { RemoteServer } = require('./remote-server');
const cacheManager = require('./cache-manager');
const mediaCache = require('./media-cache');

/* ---------------- 改名迁移：Muonium → Muonify ----------------
   旧目录叫 Muonium，新目录叫 Muonify；Electron 在 main.js 之前就把新目录的空壳建好了，
   所以整目录 rename 一定失败。改成「把孩子搬过去」：同盘 rename 每个子项，瞬时完成，
   不复制那 1.5G 缓存。同名且非空的（Cache 之类）留给新的。
   一个子项都搬不动（占用/权限）就退回旧目录 —— 宁可文件夹叫旧名，也不丢登录态。 */
(() => {
  const appData = app.getPath('appData');
  const nextDir = path.join(appData, 'Muonify');
  const prevDir = path.join(appData, 'Muonium');
  const nextState = path.join(nextDir, 'muonium-state.json');

  if (!fssync.existsSync(prevDir) || fssync.existsSync(nextState)) return; // 全新安装 / 已迁移

  const isEmptyDir = (dir) => {
    try {
      return fssync.statSync(dir).isDirectory() && fssync.readdirSync(dir).length === 0;
    } catch {
      return false;
    }
  };

  try {
    if (!fssync.existsSync(nextDir)) fssync.mkdirSync(nextDir, { recursive: true });
    let moved = 0;
    for (const entry of fssync.readdirSync(prevDir, { withFileTypes: true })) {
      const src = path.join(prevDir, entry.name);
      const dst = path.join(nextDir, entry.name);
      try {
        if (!fssync.existsSync(dst)) {
          fssync.renameSync(src, dst);
          moved++;
        } else if (entry.isDirectory() && isEmptyDir(dst)) {
          fssync.rmdirSync(dst);
          fssync.renameSync(src, dst);
          moved++;
        }
      } catch {}
    }
    if (!moved) app.setPath('userData', prevDir);
  } catch {
    app.setPath('userData', prevDir);
  }
})();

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

/* Discord Rich Presence：连接由渲染层下发配置，状态变化回推给设置页 */
const discord = new DiscordRPC((status) => {
  if (win && !win.isDestroyed()) win.webContents.send('discord:status', status);
});

/* 听歌记录上报：凭据由渲染层保存并下发，主进程只负责签名与请求 */
const scrobbler = new Scrobbler();

/* 跨设备遥控：命令回传给主窗口，播放状态仍只有一份 */
const remote = new RemoteServer((cmd, value) => {
  if (win && !win.isDestroyed()) win.webContents.send('remote:cmd', { cmd, value });
});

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
// 锁定后整窗鼠标穿透：游戏里鼠标划过这里不会挡住视角
let miniLocked = false;
// 解锁用的全局快捷键；Ctrl+Alt+M 常被别的软件占用，默认用更冷门的组合
let miniLockAccel = 'Ctrl+Alt+Shift+K';
let miniLockHotkeyOk = false;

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
  if (opts.locked !== undefined) miniLocked = !!opts.locked;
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
    applyMiniLock();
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
    if (!miniWin) return;
    miniWin.showInactive(); // 不抢主窗口/游戏的焦点
    applyMiniLock();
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
  opts = opts || {};
  if (opts.locked !== undefined) miniLocked = !!opts.locked;
  if (!miniWin || miniWin.isDestroyed()) return;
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
  if (opts.locked !== undefined) applyMiniLock();
}

/** 锁定后整窗鼠标穿透：鼠标能划过去，游戏照常收视角；解锁走托盘或 Ctrl+Alt+M */
function applyMiniLock() {
  if (!miniWin || miniWin.isDestroyed()) return;
  try {
    // forward:true 让移动消息仍然进页面，悬停高亮不受影响
    miniWin.setIgnoreMouseEvents(miniLocked, { forward: true });
  } catch {}
  if (miniWin.webContents && !miniWin.webContents.isDestroyed()) {
    miniWin.webContents.send('mini:ui', { locked: miniLocked, hotkey: miniLockAccel });
  }
  refreshTrayMenu();
}

function setMiniLocked(on) {
  miniLocked = !!on;
  applyMiniLock();
  if (win && !win.isDestroyed()) win.webContents.send('mini:locked', miniLocked);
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
      // 首启时主进程会被 Electron 建 profile 占住，状态 IPC 要排队；
      // 把 userData 传给 preload，让它直接同步读状态快照，首页不用等 IPC
      additionalArguments: ['--muonify-user-data=' + app.getPath('userData')],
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
    closeLyric();
  });

  /* 设置里开了「关闭时留在托盘」，点 × 只是把窗口收起来：
     播放、悬浮窗、桌面歌词都照常，托盘菜单可以再唤回来。 */
  win.on('close', (e) => {
    if (quitting || !closeToTray) return;
    e.preventDefault();
    win.hide();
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

/* 把一个本地文件按 Range 回给渲染层。缓存命中时走这里，
   和直接放本地文件是同一条路径，seek 行为完全一致。 */
async function fileResponse(filePath, mime, range) {
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    return null;
  }
  const base = { 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
    if (!isFinite(start) || start < 0) start = 0;
    if (!isFinite(end) || end >= stat.size) end = stat.size - 1;
    if (start > end) {
      return new Response('bad range', { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
    }
    return new Response(Readable.toWeb(fssync.createReadStream(filePath, { start, end })), {
      status: 206,
      headers: Object.assign({}, base, {
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      }),
    });
  }
  return new Response(Readable.toWeb(fssync.createReadStream(filePath)), {
    status: 200,
    headers: Object.assign({}, base, { 'Content-Length': String(stat.size) }),
  });
}

/* 播了 4 秒还在听同一首，才后台下整首：
   快速跳歌的列表不会把没听的歌全下一遍。 */
let prefetchTimer = 0;
let prefetchTarget = '';
let prefetchKey = '';
function schedulePrefetch(target, contentType, trackKey) {
  if (prefetchTarget === target) {
    // 同一首又换了 track key（音质切换）：补最新的，别用旧 key 记缓存
    if (trackKey) prefetchKey = trackKey;
    return;
  }
  clearTimeout(prefetchTimer);
  prefetchTarget = target;
  prefetchKey = trackKey || '';
  prefetchTimer = setTimeout(() => {
    if (mediaCache.lookup(target)) return;
    mediaCache.prefetch(target, contentType, prefetchKey).catch(() => {});
  }, 4000);
}

let mediaReady = null;

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;

  // 在线歌曲的磁盘缓存目录（跟随 userData，卸载时不残留）
  mediaReady = mediaCache.init(path.join(app.getPath('userData'), 'media-cache')).catch(() => {});

  protocol.handle('media', async (request) => {
    try {
      const url = new URL(request.url);

      // remote streaming source: proxied so the renderer stays same-origin
      if (url.host === 'remote') {
        const target = url.searchParams.get('u');
        if (!target) return new Response('missing url', { status: 400 });
        // 稳定的「音源:曲目:音质」键，落缓存时一起记下来，下次切歌直接查
        const trackKey = url.searchParams.get('t') || '';
        const range = request.headers.get('range');
        if (mediaReady) await mediaReady; // 索引还没读完就查，会白跑一趟网络

        // 命中本地缓存：直接当本地文件发，秒开、断网也能放
        const hit = mediaCache.lookup(target);
        if (hit) {
          if (trackKey) mediaCache.bindTrack(hit.key, trackKey);
          mediaCache.touch(target);
          const cached = await fileResponse(hit.file, MIME['.' + hit.type] || 'audio/mpeg', range);
          if (cached) return cached;
        }

        const upstream = await proxyRemote(target, range);
        const headers = {
          'Content-Type': upstream.headers['content-type'] || 'audio/mpeg',
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        };
        for (const k of ['content-length', 'content-range']) {
          if (upstream.headers[k]) headers[k === 'content-length' ? 'Content-Length' : 'Content-Range'] = upstream.headers[k];
        }

        /* 播放照常走代理，另外安排一次后台整首下载。
           延迟 4 秒再下：用户快速跳歌时不会把没听的歌全下一遍。 */
        schedulePrefetch(target, headers['Content-Type'], trackKey);

        return new Response(Readable.toWeb(upstream), { status: upstream.statusCode || 200, headers });
      }

      /* 已缓存的曲目直接按 key 取本地文件：渲染层命中 track 缓存后走这里，
         不碰网络，也就没有「正在取流…」的等待 */
      if (url.host === 'cached') {
        const key = url.searchParams.get('k') || '';
        if (mediaReady) await mediaReady;
        const hit = key ? mediaCache.fileFor(key) : null;
        if (!hit) return new Response('not found', { status: 404 });
        mediaCache.touchKey(key);
        const range = request.headers.get('range');
        const cached = await fileResponse(hit.file, MIME['.' + hit.type] || 'audio/mpeg', range);
        return cached || new Response('not found', { status: 404 });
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
  createTray();
  registerLyricShortcut();
  registerMiniShortcut();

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

/* 和 library:scan 同一批文件，但带上 size/mtime：
   渲染层用它判断元数据缓存是否还有效，有效就不再逐首读 1MB。
   单独开一个通道，旧的 library:scan 继续返回字符串，避免影响现有调用方。 */
ipcMain.handle('library:scanEntries', async (_e, roots) => {
  const dirs = Array.isArray(roots) ? roots : [roots].filter(Boolean);
  const files = [];
  for (const d of dirs) {
    if (typeof d === 'string' && d) await walk(d, files);
  }
  const out = [];
  for (let i = 0; i < files.length; i += 64) {
    const chunk = files.slice(i, i + 64);
    const rows = await Promise.all(
      chunk.map(async (p) => {
        try {
          const st = await fs.stat(p);
          return { path: p, size: st.size, mtime: st.mtimeMs };
        } catch {
          return null;
        }
      })
    );
    for (const r of rows) if (r) out.push(r);
  }
  return out;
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

/* ---------------- 本地库元数据缓存 ----------------
   缓存只是加速层：文件 size/mtime 一变就回退到重新解析，读失败/删掉缓存都能重建。 */
function libraryCachePath() {
  return path.join(app.getPath('userData'), 'library-cache.json');
}
function libraryCoverDir() {
  return path.join(app.getPath('userData'), 'library-covers');
}
const LIBRARY_COVER_EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

ipcMain.handle('library:cacheLoad', async () => {
  try {
    return JSON.parse(await fs.readFile(libraryCachePath(), 'utf8'));
  } catch {
    return null;
  }
});

ipcMain.handle('library:cacheSave', async (_e, data) => {
  try {
    const file = libraryCachePath();
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
    await fs.rename(tmp, file);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* 封面字节落盘：重启后只带路径，不再把每张图都读进内存 */
ipcMain.handle('library:coverSave', async (_e, filePath, mime, data) => {
  try {
    const dir = libraryCoverDir();
    await fs.mkdir(dir, { recursive: true });
    const ext = LIBRARY_COVER_EXT[String(mime || '').toLowerCase()] || 'jpg';
    const name = crypto.createHash('sha1').update(String(filePath)).digest('hex') + '.' + ext;
    const out = path.join(dir, name);
    await fs.writeFile(out, Buffer.from(data));
    return { ok: true, path: out, name };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle('library:coverPrune', async (_e, keepNames) => {
  try {
    const dir = libraryCoverDir();
    let names = [];
    try {
      names = await fs.readdir(dir);
    } catch {
      return { ok: true, removed: 0 };
    }
    const keep = new Set((Array.isArray(keepNames) ? keepNames : []).map(String));
    let removed = 0;
    for (const n of names) {
      if (keep.has(n)) continue;
      try {
        await fs.rm(path.join(dir, n), { force: true });
        removed++;
      } catch {}
    }
    return { ok: true, removed };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* ---------------- 离线节拍分析用的音频读取 / 网格缓存 ----------------
   只为节奏模式服务：拿不到就返回 null，渲染层继续用实时兜底。 */
const MAX_AUDIO_BYTES = 120 * 1024 * 1024;

ipcMain.handle('audio:readFile', async (_e, filePath) => {
  try {
    const st = await fs.stat(filePath);
    if (!st.isFile() || st.size > MAX_AUDIO_BYTES) return null;
    return await fs.readFile(filePath);
  } catch {
    return null;
  }
});

ipcMain.handle('audio:fetchBytes', async (_e, url) => {
  try {
    const u = String(url || '');
    if (!/^https?:/i.test(u)) return null;
    // 复用媒体缓存：已经听过/缓存过的歌不再重复下载
    let hit = mediaCache.lookup(u);
    if (!hit) {
      await mediaCache.prefetch(u, 'audio/mpeg').catch(() => false);
      hit = mediaCache.lookup(u);
    }
    if (!hit || hit.size > MAX_AUDIO_BYTES) return null;
    return await fs.readFile(hit.file);
  } catch {
    return null;
  }
});

function beatCachePath() {
  return path.join(app.getPath('userData'), 'beat-cache.json');
}

ipcMain.handle('beat:cacheLoad', async () => {
  try {
    return JSON.parse(await fs.readFile(beatCachePath(), 'utf8'));
  } catch {
    return null;
  }
});

ipcMain.handle('beat:cacheSave', async (_e, data) => {
  try {
    const file = beatCachePath();
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
    await fs.rename(tmp, file);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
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

/* ---------------- config persistence ----------------
   状态文件用「临时文件 + rename」原子替换，并保留上一份完整备份。
   直接 writeFile 到目标文件时，进程在写入中途被结束会留下截断的 JSON，
   下次启动就回落成默认值，设置、当前音源和播放位置会一起丢。 */
function configPath() {
  return path.join(app.getPath('userData'), 'muonium-state.json');
}

function configBackupPath() {
  return configPath() + '.bak';
}

async function readConfigJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

function readConfigJsonSync(file) {
  try {
    return JSON.parse(fssync.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function writeConfigAtomic(data) {
  const target = configPath();
  const tmp = target + '.tmp';
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
  // 只在旧文件仍是合法 JSON 时备份，避免把一份已经写坏的文件覆盖到好备份上
  try {
    if (await readConfigJson(target)) await fs.copyFile(target, configBackupPath());
  } catch {}
  await fs.rename(tmp, target);
}

function writeConfigAtomicSync(data) {
  const target = configPath();
  const tmp = target + '.tmp';
  fssync.mkdirSync(path.dirname(target), { recursive: true });
  fssync.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  try {
    if (readConfigJsonSync(target)) fssync.copyFileSync(target, configBackupPath());
  } catch {}
  fssync.renameSync(tmp, target);
}

ipcMain.handle('state:load', async () => {
  // 主文件被写坏/截断时退回上一份完整备份，避免整份状态被默认值覆盖
  return (await readConfigJson(configPath())) || (await readConfigJson(configBackupPath())) || null;
});

ipcMain.handle('state:save', async (_e, data) => {
  try {
    await writeConfigAtomic(data);
    return true;
  } catch {
    return false;
  }
});

/* 退出时的同步落盘：渲染进程调 sendSync，主进程写完才回包。
   异步版本在窗口销毁时可能来不及执行，播放位置就是那样丢的。 */
ipcMain.on('state:save-sync', (e, data) => {
  try {
    writeConfigAtomicSync(data);
    e.returnValue = true;
  } catch {
    e.returnValue = false;
  }
});

/* ---------------- 听歌统计持久化 ----------------
   独立文件，不放进设置状态：统计写入频率高，混在一起会让状态文件的
   重写次数成倍上升，异常退出时也容易一起损坏。 */
function statsPath() {
  return path.join(app.getPath('userData'), 'listen-stats.json');
}

async function writeStatsAtomic(data) {
  const target = statsPath();
  const tmp = target + '.tmp';
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
  await fs.rename(tmp, target);
}

function writeStatsAtomicSync(data) {
  const target = statsPath();
  const tmp = target + '.tmp';
  fssync.mkdirSync(path.dirname(target), { recursive: true });
  fssync.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fssync.renameSync(tmp, target);
}

ipcMain.handle('stats:load', async () => {
  try {
    return JSON.parse(await fs.readFile(statsPath(), 'utf8'));
  } catch {
    return null;
  }
});

ipcMain.handle('stats:save', async (_e, data) => {
  try {
    await writeStatsAtomic(data);
    return true;
  } catch {
    return false;
  }
});

/* 关窗时同步落盘，避免统计的最后一段丢失 */
ipcMain.on('stats:save-sync', (e, data) => {
  try {
    writeStatsAtomicSync(data);
    e.returnValue = true;
  } catch {
    e.returnValue = false;
  }
});

ipcMain.handle('app:openExternal', (_e, url) => {
  if (/^https?:/.test(url)) shell.openExternal(url);
});

/* ---------------- 歌词分享 ----------------
   复制走主进程剪贴板（渲染层失焦时 navigator.clipboard 会失败）；
   图片/文本保存统一走保存对话框；封面由主进程取回 dataURL，避免 canvas 跨域污染。 */
function shareName(raw, fallback) {
  const s = String(raw || '')
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .trim()
    .slice(0, 80);
  return s || fallback;
}

ipcMain.handle('share:copyText', (_e, text) => {
  clipboard.writeText(String(text || ''));
  return { ok: true };
});

ipcMain.handle('share:saveText', async (_e, opts) => {
  try {
    const o = opts || {};
    const r = await dialog.showSaveDialog(win || undefined, {
      title: '导出歌词',
      defaultPath: shareName(o.name, 'lyrics') + '.lrc',
      filters: [
        { name: 'LRC 歌词', extensions: ['lrc'] },
        { name: '文本', extensions: ['txt'] },
      ],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    await fs.writeFile(r.filePath, String(o.text || ''), 'utf8');
    return { ok: true, path: r.filePath };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('share:saveImage', async (_e, opts) => {
  try {
    const o = opts || {};
    const raw = String(o.dataUrl || '');
    const m = /^data:image\/png;base64,(.+)$/i.exec(raw);
    if (!m) return { ok: false, error: '图片数据无效' };
    const r = await dialog.showSaveDialog(win || undefined, {
      title: '保存分享卡片',
      defaultPath: shareName(o.name, 'muonify-share') + '.png',
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    await fs.writeFile(r.filePath, Buffer.from(m[1], 'base64'));
    return { ok: true, path: r.filePath };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('share:fetchImage', async (_e, url) => {
  try {
    const u = String(url || '');
    if (!/^https?:/i.test(u)) return { ok: false, error: '地址无效' };
    const res = await net.fetch(u, { headers: { 'User-Agent': 'Muonify/1.0' } });
    if (!res.ok) return { ok: false, error: '封面返回 ' + res.status };
    const type = res.headers.get('content-type') || 'image/jpeg';
    if (!/^image\//i.test(type)) return { ok: false, error: '不是图片' };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 8 * 1024 * 1024) return { ok: false, error: '图片过大' };
    return { ok: true, dataUrl: `data:${type.split(';')[0]};base64,${buf.toString('base64')}` };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('app:version', () => app.getVersion());

/* ---------------- 缓存（设置页） ---------------- */
const cacheBase = () => app.getPath('userData');

/* 播放前先问一句：这首歌（音源 + 曲目 + 音质）有没有落过盘？
   有就直接给 media://cached，渲染层跳过平台取流，切歌不再卡「取流中」 */
ipcMain.handle('media:cachedUrl', async (_e, q) => {
  if (!q || !q.sourceId || !q.id) return '';
  if (mediaReady) await mediaReady;
  const trackKey = `${q.sourceId}:${q.id}:${q.quality || ''}`;
  const hit = mediaCache.lookupTrack(trackKey);
  return hit ? 'media://cached?k=' + encodeURIComponent(hit.key) : '';
});

/* ---------------- 下载队列 ----------------
   并发 2 路，进度节流回推；失败留在列表里可以重试。
   prefetch 失败会自己删掉 .part（见 media-cache.js fail()），不会留半截文件。 */
const DL_MAX = 2;
const downloadJobs = new Map(); // id -> job
const dlQueue = [];
let dlRunning = 0;
let dlSeq = 0;

function dlSnapshot(job) {
  return {
    id: job.id,
    title: job.title,
    artist: job.artist,
    quality: job.quality,
    state: job.state,
    received: job.received || 0,
    total: job.total || 0,
    error: job.error || '',
    key: job.key || '',
    at: job.at || 0,
  };
}

function emitDownloads() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('media:downloads', Array.from(downloadJobs.values()).map(dlSnapshot));
  }
}

/** 已完成/失败的只留最近 30 条，别让内存里的任务表无限长 */
function pruneDownloadJobs() {
  const list = Array.from(downloadJobs.values()).filter((j) => j.state === 'done' || j.state === 'failed');
  if (list.length <= 30) return;
  list.sort((a, b) => (a.at || 0) - (b.at || 0));
  for (const job of list.slice(0, list.length - 30)) downloadJobs.delete(job.id);
}

function enqueueDownload(song) {
  const job = {
    id: 'dl' + ++dlSeq,
    song,
    title: song.title || '未知歌曲',
    artist: song.artist || '',
    quality: song.quality || '',
    state: 'queued',
    received: 0,
    total: 0,
    error: '',
    key: '',
    at: Date.now(),
  };
  downloadJobs.set(job.id, job);
  dlQueue.push(job);
  pruneDownloadJobs();
  emitDownloads();
  pumpDownloads();
  return job;
}

function pumpDownloads() {
  while (dlRunning < DL_MAX && dlQueue.length) {
    const job = dlQueue.shift();
    if (!job || job.state !== 'queued') continue;
    runDownload(job);
  }
}

async function runDownload(job) {
  dlRunning += 1;
  job.state = 'downloading';
  emitDownloads();
  const song = job.song || {};
  try {
    if (mediaReady) await mediaReady;
    if (!sources.sources.size) await sources.loadAll();
    const quality = song.quality || '';
    const trackKey = `${song.sourceId}:${song.id}:${quality}`;
    const hit = mediaCache.lookupTrack(trackKey);
    if (hit) {
      job.state = 'done';
      job.key = hit.key;
      job.received = hit.size;
      job.total = hit.size;
      job.at = Date.now();
      return;
    }

    // getUrl 回 { url, quality, bitrate, format, size, trial }
    const out = await sources.getUrl(song.sourceId, { id: song.id, title: song.title, raw: song.raw }, quality);
    if (!out || !out.url) throw new Error('取流失败');

    // 缓存文件靠扩展名出 MIME：优先用平台报的格式，拿不到再让 url 自己决定
    const fmt = String(out.format || '').toLowerCase();
    const typeByFmt = {
      mp3: 'audio/mpeg',
      flac: 'audio/flac',
      m4a: 'audio/mp4',
      mp4: 'audio/mp4',
      aac: 'audio/aac',
      ogg: 'audio/ogg',
      opus: 'audio/ogg',
      wav: 'audio/wav',
    };
    const ok = await mediaCache.prefetch(
      out.url,
      typeByFmt[fmt] || '',
      trackKey,
      {
        title: song.title || '',
        artist: song.artist || '',
        album: song.album || '',
        sourceId: song.sourceId,
        quality: out.quality || quality,
        manual: true,
      },
      (received, total) => {
        job.received = received;
        job.total = total;
        emitDownloads();
      }
    );
    if (!ok) throw new Error('下载失败');
    const saved = mediaCache.lookup(out.url);
    job.state = 'done';
    job.key = mediaCache.keyOf(out.url);
    job.received = saved ? saved.size : job.received;
    job.total = saved ? saved.size : job.total;
    job.at = Date.now();
  } catch (err) {
    job.state = 'failed';
    job.error = (err && err.message) || '下载失败';
    job.at = Date.now();
  } finally {
    dlRunning -= 1;
    emitDownloads();
    pumpDownloads();
  }
}

ipcMain.handle('media:download', (_e, song) => {
  if (!song || !song.sourceId || !song.id) return { ok: false, error: '缺少曲目信息' };
  // 同一首正在排队/下载：不重复建任务
  for (const job of downloadJobs.values()) {
    if (
      job.state !== 'done' &&
      job.state !== 'failed' &&
      job.song &&
      job.song.sourceId === song.sourceId &&
      job.song.id === song.id
    ) {
      return { ok: true, job: dlSnapshot(job), duplicate: true };
    }
  }
  return { ok: true, job: dlSnapshot(enqueueDownload(song)) };
});

ipcMain.handle('media:downloads', () => Array.from(downloadJobs.values()).map(dlSnapshot));

ipcMain.handle('media:downloadRetry', (_e, id) => {
  const job = downloadJobs.get(id);
  if (!job || job.state !== 'failed') return { ok: false, error: '没有可重试的任务' };
  job.state = 'queued';
  job.error = '';
  job.received = 0;
  job.total = 0;
  job.at = Date.now();
  dlQueue.push(job);
  emitDownloads();
  pumpDownloads();
  return { ok: true, job: dlSnapshot(job) };
});

ipcMain.handle('media:list', async () => {
  if (mediaReady) await mediaReady;
  return { ok: true, list: mediaCache.list(), stats: await mediaCache.stats() };
});

ipcMain.handle('media:remove', async (_e, key) => {
  const ok = await mediaCache.remove(key);
  return { ok, stats: await mediaCache.stats() };
});

/* 两部分合起来算一份：Chromium 的网页缓存 + 我们自己落的音乐缓存 */
async function cacheSnapshot() {
  const snap = await cacheManager.stats(cacheBase());
  const media = await mediaCache.stats();
  const gb = (media.limit / 1024 / 1024 / 1024).toFixed(0);
  snap.groups.push({
    key: 'media',
    label: '音乐缓存',
    bytes: media.bytes,
    hits: media.hits || 0,
    note: media.count ? `${media.count} 首 · 上限 ${gb} GB` : `上限 ${gb} GB`,
  });
  snap.total += media.bytes;
  return snap;
}

ipcMain.handle('cache:info', async () => {
  try {
    return Object.assign({ ok: true }, await cacheSnapshot());
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('cache:clear', async () => {
  try {
    const mediaBefore = (await mediaCache.stats()).bytes;
    // 正在后台下的也停掉，不然清完马上又被写回来
    mediaCache.cancelAll();
    clearTimeout(prefetchTimer);
    prefetchTarget = '';
    const res = await cacheManager.clear(cacheBase(), session.defaultSession);
    const freedMedia = await mediaCache.clear();
    // 队列/当前曲目里可能还留着 media://cached 的地址，清完要让渲染层作废，
    // 否则下一次播到那首会 404 直接跳过。
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.isDestroyed()) continue;
      w.webContents.send('media:cleared');
    }
    return Object.assign({ ok: true }, res, {
      freed: res.freed + freedMedia,
      beforeTotal: res.beforeTotal + mediaBefore,
      after: await cacheSnapshot(),
    });
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

/* ---------------- streaming source plugins ---------------- */
const sources = new SourceHost(path.join(app.getPath('userData'), 'sources'));

/* 首次启动把随包音源种子装进用户音源目录。
   只拷 *.native.cjs 和 node_modules，绝不带会话、设备指纹这些个人文件；
   已存在的文件不覆盖（用户自己改过/换过版本就保持原样），装完写 .seed-v1 标记，
   以后用户删插件也不会被重新塞回来。 */
async function seedSources() {
  const dest = path.join(app.getPath('userData'), 'sources');
  const seed = path.join(process.resourcesPath, 'sources-seed');
  const marker = path.join(dest, '.seed-v1');
  try {
    if (fssync.existsSync(marker) || !fssync.existsSync(seed)) return;
    await fs.mkdir(dest, { recursive: true });
    for (const ent of await fs.readdir(seed, { withFileTypes: true })) {
      if (ent.isDirectory() && ent.name === 'node_modules') {
        await fs.cp(path.join(seed, ent.name), path.join(dest, ent.name), {
          recursive: true,
          force: false,
          errorOnExist: false,
        });
      } else if (ent.isFile() && /\.native\.cjs$/i.test(ent.name)) {
        const to = path.join(dest, ent.name);
        if (!fssync.existsSync(to)) await fs.copyFile(path.join(seed, ent.name), to);
      }
    }
    await fs.writeFile(marker, String(Date.now()));
    console.log('[sources] seeded from', seed);
  } catch (err) {
    console.error('[sources] seed failed', err && err.message);
  }
}

sources.ready = seedSources();

/* 插件管理器：启停配置、导入、删除、版本更新都走它 */
const sourceAdmin = new SourceAdmin(sources, app.getPath('userData'));
const sourceAdminReady = sourceAdmin.init().catch((err) => {
  console.error('[sources] admin init failed', err && err.message);
});

/* Subsonic / Navidrome：内置音源，配置存在 userData/server-config.json */
let subsonicCfg = null;
let subsonicReady = Promise.resolve();

async function applySubsonic(cfg) {
  await sourceAdminReady;
  subsonicCfg = cfg || {};
  if (subsonicCfg.enabled && subsonicCfg.url && subsonicCfg.username) {
    const api = createSubsonicApi(subsonicCfg);
    sources.registerBuiltin('subsonic', api, { name: subsonicCfg.name || 'Subsonic', version: '' });
  } else {
    sources.unmountBuiltin('subsonic');
  }
  return { enabled: !!(subsonicCfg.enabled && subsonicCfg.url) };
}

subsonicReady = (async () => {
  try {
    const all = await loadServerConfig(app.getPath('userData'));
    await applySubsonic(all.subsonic || {});
  } catch (err) {
    console.error('[subsonic] init failed', err && err.message);
  }
})();

ipcMain.handle('source:list', async (_e, reload) => {
  await subsonicReady;
  if (reload) {
    await sources.loadAll();
    const cfg = await sourceAdmin.readConfig();
    sources.setDisabled(cfg.disabled || []);
  }
  return sources.list();
});

ipcMain.handle('source:search', async (_e, keyword, sourceId) => {
  if (!sources.sources.size) await sources.loadAll();
  return sources.search(String(keyword || ''), sourceId || null);
});

/* 平台没给封面的曲目：跨音源找一张对得上的 */
ipcMain.handle('source:cover', async (_e, sourceId, song) => {
  try {
    return { ok: true, url: await sources.findCover(sourceId, song) };
  } catch (err) {
    return { ok: false, url: '', error: errText(err) };
  }
});

ipcMain.handle('source:url', async (_e, sourceId, song, quality) => {
  try {
    const out = await sources.getUrl(sourceId, song, quality);
    return {
      ok: true,
      url: out.url,
      proxy: `media://remote/?u=${encodeURIComponent(out.url)}`,
      quality: { label: out.quality || '', bitrate: out.bitrate || 0, format: out.format || '', size: out.size || 0, trial: !!out.trial },
    };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

/* 音质档位：每个音源自己报，界面按当前音源渲染菜单 */
ipcMain.handle('source:qualities', async (_e, sourceId) => {
  try {
    return { ok: true, list: await sources.qualities(sourceId) };
  } catch (err) {
    return { ok: false, error: errText(err), list: [] };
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

/* ---------------- 插件管理器 ---------------- */
ipcMain.handle('source:adminList', async () => {
  await sourceAdminReady;
  await subsonicReady;
  return sourceAdmin.list();
});

ipcMain.handle('source:setEnabled', async (_e, id, on) => {
  try {
    await sourceAdminReady;
    // 返回形状要和 adminList / remove / applyUpdate 一致：list 里再套 { dir, list }
    return { ok: true, list: await sourceAdmin.setEnabled(String(id || ''), !!on) };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('source:import', async () => {
  try {
    await sourceAdminReady;
    const r = await sourceAdmin.importFiles(win);
    return Object.assign({ ok: false }, r);
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('source:remove', async (_e, id) => {
  try {
    await sourceAdminReady;
    return await sourceAdmin.remove(String(id || ''));
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('source:reveal', async (_e, id) => {
  try {
    await sourceAdminReady;
    return await sourceAdmin.reveal(String(id || ''));
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('source:checkUpdates', async () => {
  try {
    await sourceAdminReady;
    return { ok: true, list: await sourceAdmin.checkUpdates() };
  } catch (err) {
    return { ok: false, error: errText(err), list: [] };
  }
});

ipcMain.handle('source:applyUpdate', async (_e, id) => {
  try {
    await sourceAdminReady;
    return await sourceAdmin.applyUpdate(String(id || ''));
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

/* ---------------- Subsonic / Navidrome ---------------- */
ipcMain.handle('subsonic:get', async () => {
  await subsonicReady;
  const cfg = subsonicCfg || {};
  return { ok: true, cfg: { enabled: !!cfg.enabled, url: cfg.url || '', username: cfg.username || '', password: cfg.password || '', name: cfg.name || 'Subsonic' } };
});

ipcMain.handle('subsonic:test', async (_e, cfg) => {
  try {
    const c = cfg || {};
    const base = normalizeBase(c.url);
    if (!base) return { ok: false, error: '还没有填服务器地址' };
    if (!c.username || !c.password) return { ok: false, error: '用户名和密码都要填' };
    const r = await testSubsonic({ url: base, username: c.username, password: c.password, name: c.name || 'Subsonic' });
    return { ok: !!r.ok, version: r.version || '', error: r.ok ? '' : '服务器返回 failed' };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('subsonic:save', async (_e, cfg) => {
  try {
    const c = cfg || {};
    const next = {
      enabled: !!c.enabled,
      url: normalizeBase(c.url),
      username: String(c.username || ''),
      password: String(c.password || ''),
      name: String(c.name || 'Subsonic'),
    };
    if (next.enabled) {
      if (!next.url) return { ok: false, error: '还没有填服务器地址' };
      if (!next.username || !next.password) return { ok: false, error: '用户名和密码都要填' };
      const ping = await testSubsonic(next);
      if (!ping.ok) return { ok: false, error: '服务器连上了，但返回的不是正常状态' };
    }
    const all = await loadServerConfig(app.getPath('userData'));
    all.subsonic = next;
    await saveServerConfig(app.getPath('userData'), all);
    await applySubsonic(next);
    return { ok: true, cfg: next, version: '' };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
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

ipcMain.handle('source:discovery', async (_e, sourceId) => {
  return sources.discovery(sourceId || null);
});

ipcMain.handle('source:playlistTracks', async (_e, sourceId, listId, page) => {
  try {
    return { ok: true, list: await sources.getPlaylistTracks(sourceId, listId, page) };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

/* 平台账号里的「我喜欢」：读列表和写红心都走这里。
   没指定音源就所有音源各回一段，界面按音源分段。 */
ipcMain.handle('source:likedSongs', async (_e, sourceId, page) => {
  try {
    return { ok: true, groups: await sources.likedSongs(sourceId || null, page || 1) };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('source:likeSong', async (_e, sourceId, song, liked) => {
  try {
    return Object.assign({ ok: true }, await sources.likeSong(sourceId, song, liked));
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('source:likedIds', async (_e, sourceId) => {
  try {
    return Object.assign({ ok: true }, await sources.likedIds(sourceId));
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('source:dir', () => sources.dir);

/* ---------------- 音源登录 ----------------
   统一入口：扫码、轮询、退出都走这里。凭据由插件自己写本地文件，
   宿主只负责把二维码和状态转给界面，不保存 token。 */
ipcMain.handle('source:loginStart', async (_e, sourceId, opts) => {
  try {
    if (!sources.sources.size) await sources.loadAll();
    const r = await sources.loginStart(sourceId, opts);
    return { ok: true, ...(r || {}) };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('source:loginPoll', async (_e, sourceId, key) => {
  try {
    const r = await sources.loginPoll(sourceId, key);
    return { ok: true, ...(r || {}) };
  } catch (err) {
    return { ok: false, error: errText(err) };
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
    return { ok: false, error: errText(err) };
  }
});

/* ---------------- desktop mini player IPC ---------------- */

ipcMain.handle('mini:open', (_e, opts) => {
  try {
    createMini(opts);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errText(err) };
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
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('mini:info', () => {
  if (!miniWin || miniWin.isDestroyed()) return { open: false };
  const b = miniWin.getBounds();
  return { open: true, x: b.x, y: b.y, w: b.width, h: b.height, locked: miniLocked };
});

ipcMain.handle('mini:setLocked', (_e, on) => {
  setMiniLocked(!!on);
  return { ok: true, locked: miniLocked };
});

// 锁定/解锁快捷键可换：和游戏或别的软件撞了就换一个
ipcMain.handle('mini:setLockHotkey', (_e, accel) => {
  const registered = registerMiniShortcut(accel);
  if (miniWin && !miniWin.isDestroyed() && miniWin.webContents && !miniWin.webContents.isDestroyed()) {
    miniWin.webContents.send('mini:ui', { locked: miniLocked, hotkey: miniLockAccel });
  }
  return { ok: true, registered, accel: miniLockAccel, hotkeyOk: miniLockHotkeyOk };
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

/* ==================== 桌面歌词 ====================
   和悬浮窗同一套分工：主进程管窗口几何与鼠标穿透，歌词文本由主窗口
   按播放进度推过来。锁定后整窗鼠标穿透，解锁走托盘菜单或 Ctrl+Alt+L。 */

let lyricWin = null;
let lyricCfg = { locked: false, fontSize: 30, opacity: 0.96 };
const LYRIC_W = 820;
// 拖动时不能从窗口回读宽高：高 DPI 下 setBounds 会按缩放顺手改尺寸，
// 回读再写回会一帧一帧把窗口拉长。尺寸只由这里说了算。
let lyricSize = { w: LYRIC_W, h: 124 };

function lyricHeight(fontSize) {
  // 一行主歌词 + 译文 + 下一句 + 上下留白
  return Math.round(fontSize * 2.6 + 46);
}

function defaultLyricPos(w, h) {
  const area = screen.getPrimaryDisplay().workArea;
  return { x: area.x + Math.round((area.width - w) / 2), y: area.y + area.height - h - 96 };
}

/** 锁定状态/p 字号都通过 'lyric:ui' 同步给歌词窗自己画按钮 */
function applyLyricLock() {
  if (!lyricWin || lyricWin.isDestroyed()) return;
  try {
    // forward:true 让鼠标移动消息仍然进页面，锁定后悬停也能看到高亮变化
    lyricWin.setIgnoreMouseEvents(!!lyricCfg.locked, { forward: true });
  } catch {}
  if (lyricWin.webContents && !lyricWin.webContents.isDestroyed()) {
    lyricWin.webContents.send('lyric:ui', { locked: !!lyricCfg.locked, fontSize: lyricCfg.fontSize });
  }
  refreshTrayMenu();
}

function createLyric(opts) {
  opts = opts || {};
  const fs = Math.min(56, Math.max(18, Math.round(Number(opts.fontSize) || lyricCfg.fontSize || 30)));
  lyricCfg.fontSize = fs;
  // 上次是锁定状态的话，重开时直接按锁定来，别先让鼠标能点到一下
  if (opts.locked != null) lyricCfg.locked = !!opts.locked;
  const w = LYRIC_W;
  const h = lyricHeight(fs);
  lyricSize = { w, h };
  let pos = { x: opts.x, y: opts.y };
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) pos = defaultLyricPos(w, h);
  pos = clampToWorkArea(pos.x, pos.y, w, h);

  if (lyricWin && !lyricWin.isDestroyed()) {
    lyricWin.setBounds({ x: pos.x, y: pos.y, width: w, height: h });
    const again = lyricWin.getBounds();
    lyricSize = { w: again.width || w, h: again.height || h };
    lyricWin.setOpacity(clampOpacity(opts.opacity != null ? opts.opacity : lyricCfg.opacity));
    if (!lyricWin.isVisible()) lyricWin.showInactive();
    applyLyricLock();
    return lyricWin;
  }

  lyricWin = new BrowserWindow({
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
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  lyricCfg.opacity = clampOpacity(opts.opacity != null ? opts.opacity : lyricCfg.opacity);
  lyricWin.setOpacity(lyricCfg.opacity);
  // 记下创建后的真实外框尺寸（Windows 可能带 1-2px 非客户区），
  // 拖动时一直用它，既不回读也不让尺寸漂移
  const created = lyricWin.getBounds();
  lyricSize = { w: created.width || w, h: created.height || h };
  lyricWin.setAlwaysOnTop(true, 'screen-saver');
  lyricWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  lyricWin.loadFile(path.join(__dirname, '..', 'src', 'desktop-lyric.html'));

  lyricWin.once('ready-to-show', () => {
    if (!lyricWin) return;
    lyricWin.showInactive(); // 别抢当前窗口/游戏的焦点
    applyLyricLock();
  });

  lyricWin.on('moved', () => {
    if (!lyricWin) return;
    const [x, y] = lyricWin.getPosition();
    if (win && !win.isDestroyed()) win.webContents.send('lyric:moved', { x, y });
  });

  lyricWin.on('closed', () => {
    lyricWin = null;
    if (win && !win.isDestroyed()) win.webContents.send('lyric:closed');
    refreshTrayMenu();
  });

  return lyricWin;
}

function closeLyric() {
  if (lyricWin && !lyricWin.isDestroyed()) lyricWin.close();
}

function syncLyric(opts) {
  opts = opts || {};
  if (!lyricWin || lyricWin.isDestroyed()) return;
  if (opts.locked != null && !!opts.locked !== lyricCfg.locked) {
    lyricCfg.locked = !!opts.locked;
    applyLyricLock();
  }
  if (opts.opacity != null) {
    lyricCfg.opacity = clampOpacity(opts.opacity);
    lyricWin.setOpacity(lyricCfg.opacity);
  }
  if (opts.fontSize != null) {
    const fs = Math.min(56, Math.max(18, Math.round(Number(opts.fontSize) || 30)));
    if (fs !== lyricCfg.fontSize) {
      const deltaH = lyricHeight(fs) - lyricHeight(lyricCfg.fontSize);
      const h = Math.max(40, (lyricSize.h || lyricHeight(fs)) + deltaH);
      lyricCfg.fontSize = fs;
      lyricSize = { w: lyricSize.w || LYRIC_W, h };
      // 底边固定：字号变大时向上长，不会顶到任务栏
      const b = lyricWin.getBounds();
      const pos = clampToWorkArea(b.x, b.y + b.height - h, lyricSize.w, h);
      lyricWin.setBounds({ x: pos.x, y: pos.y, width: lyricSize.w, height: h });
      if (!lyricWin.webContents.isDestroyed()) {
        lyricWin.webContents.send('lyric:ui', { locked: !!lyricCfg.locked, fontSize: fs });
      }
    }
  }
}

/** 和悬浮窗一样：Windows 高 DPI 下移动会顺手改尺寸。
    这里直接用主进程记的固定宽高，绝不从窗口回读，避免误差逐帧累加。 */
function placeLyric(x, y) {
  if (!lyricWin || lyricWin.isDestroyed()) return;
  const w = lyricSize.w || LYRIC_W;
  const h = lyricSize.h || lyricHeight(lyricCfg.fontSize);
  const pos = clampToWorkArea(Math.round(x), Math.round(y), w, h);
  lyricWin.setBounds({ x: pos.x, y: pos.y, width: w, height: h }, false);
}

ipcMain.handle('lyric:open', (_e, opts) => {
  try {
    createLyric(opts);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('lyric:close', () => {
  closeLyric();
  return { ok: true };
});

ipcMain.handle('lyric:sync', (_e, opts) => {
  try {
    syncLyric(opts);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('lyric:info', () => {
  if (!lyricWin || lyricWin.isDestroyed()) return { open: false };
  const b = lyricWin.getBounds();
  return { open: true, x: b.x, y: b.y, w: b.width, h: b.height };
});

// 歌词内容：主窗口 -> 歌词窗
ipcMain.on('lyric:push', (_e, payload) => {
  if (lyricWin && !lyricWin.isDestroyed()) lyricWin.webContents.send('lyric:state', payload);
});

// 控制指令：歌词窗 -> 主窗口
ipcMain.on('lyric:cmd', (_e, cmd) => {
  if (win && !win.isDestroyed()) win.webContents.send('lyric:cmd', cmd);
});

ipcMain.on('lyric:move', (_e, x, y) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  placeLyric(Math.round(x), Math.round(y));
});

ipcMain.on('lyric:commit', () => {
  if (!lyricWin || lyricWin.isDestroyed()) return;
  const b = lyricWin.getBounds();
  if (win && !win.isDestroyed()) win.webContents.send('lyric:moved', { x: b.x, y: b.y });
});

/* ==================== 托盘 / 关闭到托盘 ==================== */

let tray = null;
let closeToTray = false;
let quitting = false;

function showMainWindow() {
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
}

function sendAppCmd(cmd) {
  if (win && !win.isDestroyed()) win.webContents.send('app:cmd', cmd);
}

function refreshTrayMenu() {
  if (!tray) return;
  const lyricOpen = !!(lyricWin && !lyricWin.isDestroyed());
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开 Muonify', click: showMainWindow },
      { type: 'separator' },
      { label: '播放 / 暂停', click: () => sendAppCmd('toggle') },
      { label: '上一首', click: () => sendAppCmd('prev') },
      { label: '下一首', click: () => sendAppCmd('next') },
      { type: 'separator' },
      {
        label: '桌面歌词',
        type: 'checkbox',
        checked: lyricOpen,
        click: (item) => {
          if (item.checked) {
            createLyric({ fontSize: lyricCfg.fontSize });
            if (win && !win.isDestroyed()) win.webContents.send('lyric:opened');
          } else {
            closeLyric();
          }
        },
      },
      {
        label: '锁定桌面歌词',
        type: 'checkbox',
        checked: !!lyricCfg.locked,
        enabled: lyricOpen,
        click: (item) => {
          lyricCfg.locked = !!item.checked;
          applyLyricLock();
          if (win && !win.isDestroyed()) win.webContents.send('lyric:locked', lyricCfg.locked);
        },
      },
      {
        label: '锁定悬浮窗（鼠标穿透）',
        type: 'checkbox',
        checked: miniLocked,
        enabled: !!(miniWin && !miniWin.isDestroyed()),
        click: (item) => setMiniLocked(!!item.checked),
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ])
  );
}

function createTray() {
  if (tray) return;
  // 打包后 build/ 不进 asar，托盘图标要用 src/assets 里那份
  const iconPath = path.join(__dirname, '..', 'src', 'assets', 'logo.png');
  let img = nativeImage.createFromPath(iconPath);
  if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 });
  if (img.isEmpty()) return; // 没有图标就别建空托盘，宁可少一个入口
  tray = new Tray(img);
  tray.setToolTip('Muonify');
  tray.on('double-click', showMainWindow);
  refreshTrayMenu();
}

ipcMain.handle('app:setCloseToTray', (_e, on) => {
  closeToTray = !!on;
  return closeToTray;
});

/* ---------------- 更新检查 ----------------
   不做静默自动安装：安装包没有签名，后台替换 exe 反而更危险。
   这里只查 GitHub Releases 的最新版本，把下载页交给用户点。 */
const UPDATE_REPO = 'kamiao520/muonify';

function cmpVersion(a, b) {
  const pa = String(a || '').split('.').map((n) => Number(n) || 0);
  const pb = String(b || '').split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

ipcMain.handle('app:checkUpdate', async () => {
  try {
    const res = await net.fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
      headers: { 'User-Agent': 'Muonify', Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return { ok: false, error: 'HTTP ' + res.status };
    const data = await res.json();
    const latest = String((data && data.tag_name) || '').replace(/^v/i, '');
    const current = app.getVersion();
    const assets = Array.isArray(data && data.assets) ? data.assets : [];
    // 优先找 x64 安装包；release 里可能还挂着源码包
    const setup =
      assets.find((a) => /^Muonify-Setup-.*-x64\.exe$/i.test(a.name || '')) ||
      assets.find((a) => /\.exe$/i.test(a.name || ''));
    return {
      ok: true,
      current,
      latest,
      newer: !!latest && cmpVersion(latest, current) > 0,
      url: (data && data.html_url) || '',
      name: (data && data.name) || '',
      published: (data && data.published_at) || '',
      assetUrl: setup ? setup.browser_download_url || '' : '',
      assetSize: setup ? Number(setup.size) || 0 : 0,
    };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

/* ---------------- 应用内下载安装包 ----------------
   下载到 userData/updates，校验 MZ 头和字节数后交给 NSIS。
   不做「无感替换」：perMachine 安装需要 UAC，安装程序本身会弹出来。 */
let updateState = { state: 'idle', received: 0, total: 0, file: '', error: '', version: '' };

function emitUpdateState() {
  if (win && !win.isDestroyed()) win.webContents.send('update:state', updateState);
}

ipcMain.handle('app:updateState', () => updateState);

ipcMain.handle('app:downloadUpdate', async (_e, info) => {
  try {
    if (!info || typeof info.url !== 'string' || !/^https:\/\//i.test(info.url)) {
      return { ok: false, error: '下载地址无效' };
    }
    if (updateState.state === 'downloading') return { ok: true, state: updateState };

    const dir = path.join(app.getPath('userData'), 'updates');
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'Muonify-Setup-' + (info.latest || 'new') + '-x64.exe');
    updateState = {
      state: 'downloading',
      received: 0,
      total: Number(info.size) || 0,
      file,
      error: '',
      version: info.latest || '',
    };
    emitUpdateState();

    const res = await net.fetch(info.url, { headers: { 'User-Agent': 'Muonify' } });
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);

    const total = Number(res.headers.get('content-length')) || updateState.total || 0;
    updateState.total = total;
    const ws = fssync.createWriteStream(file);
    const reader = Readable.fromWeb(res.body);
    let received = 0;
    let last = 0;
    for await (const chunk of reader) {
      received += chunk.length;
      if (!ws.write(chunk)) await new Promise((r) => ws.once('drain', r));
      updateState.received = received;
      updateState.total = total || received;
      const now = Date.now();
      if (now - last > 250) {
        last = now;
        emitUpdateState();
      }
    }
    await new Promise((resolve, reject) => {
      ws.on('error', reject);
      ws.end(resolve);
    });
    // 有 content-encoding（gzip）时 content-length 是压缩后长度，不能直接比；
    // 安装包本身是二进制，正常不会压缩，这里只对未压缩响应做完整性校验。
    const encoded = !!res.headers.get('content-encoding');
    if (!encoded && total && received !== total) throw new Error('下载不完整');

    // Windows 可执行文件一定是 MZ 开头；下到一半的 HTML 错误页会被挡在这里
    const fd = await fs.open(file, 'r');
    const head = Buffer.alloc(2);
    await fd.read(head, 0, 2, 0);
    await fd.close();
    if (head.toString('ascii') !== 'MZ') throw new Error('安装包校验失败');

    updateState = {
      state: 'ready',
      received,
      total: received,
      file,
      error: '',
      version: updateState.version,
    };
    emitUpdateState();
    return { ok: true, state: updateState };
  } catch (err) {
    updateState.state = 'failed';
    updateState.error = errText(err);
    try {
      // 下了一半的 exe 别留着，下次重下会覆盖
      if (updateState.file) await fs.rm(updateState.file, { force: true });
    } catch {}
    updateState.file = '';
    emitUpdateState();
    return { ok: false, error: updateState.error };
  }
});

ipcMain.handle('app:installUpdate', () => {
  if (updateState.state !== 'ready' || !updateState.file) {
    return { ok: false, error: '还没有下载好的安装包' };
  }
  try {
    // 先退出应用再让安装程序覆盖文件，避免 exe 被占用
    quitting = true;
    const child = spawn(updateState.file, [], { detached: true, stdio: 'ignore' });
    child.unref();
    setTimeout(() => app.quit(), 400);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', () => {
  try {
    globalShortcut.unregisterAll();
  } catch {}
  try {
    discord.destroy();
  } catch {}
  try {
    remote.stop();
  } catch {}
});

/** 锁定后鼠标点不到歌词窗，留一个全局快捷键当解锁出口 */
function registerLyricShortcut() {
  try {
    globalShortcut.register('CommandOrControl+Alt+L', () => {
      if (!lyricWin || lyricWin.isDestroyed()) return;
      lyricCfg.locked = !lyricCfg.locked;
      applyLyricLock();
      if (win && !win.isDestroyed()) win.webContents.send('lyric:locked', lyricCfg.locked);
    });
  } catch {}
}

/** 悬浮窗锁定后同样点不到自己，靠这个组合键切回来；被占用时返回 false */
function registerMiniShortcut(accel) {
  const next = String(accel == null ? miniLockAccel : accel).trim();
  try {
    if (miniLockAccel) globalShortcut.unregister(miniLockAccel);
  } catch {}
  miniLockAccel = next;
  miniLockHotkeyOk = false;
  if (!next) return false;
  try {
    miniLockHotkeyOk = globalShortcut.register(next, () => {
      if (!miniWin || miniWin.isDestroyed()) return;
      setMiniLocked(!miniLocked);
    });
  } catch {
    miniLockHotkeyOk = false;
  }
  if (!miniLockHotkeyOk) console.warn('[mini] 锁定快捷键被占用：' + next);
  return miniLockHotkeyOk;
}

/* ---------------- 全局快捷键（设置里可改） ---------------- */
let shortcutAccels = [];

function applyShortcuts(cfg) {
  for (const accel of shortcutAccels) {
    try {
      globalShortcut.unregister(accel);
    } catch {}
  }
  shortcutAccels = [];
  if (!cfg || !cfg.on) return { ok: true, registered: 0, failed: [] };

  const bindings = [
    ['playPause', 'toggle', cfg.playPause],
    ['prev', 'prev', cfg.prev],
    ['next', 'next', cfg.next],
    ['showMain', 'show', cfg.showMain],
  ];
  const failed = [];
  let registered = 0;
  for (const [name, cmd, accel] of bindings) {
    if (!accel || typeof accel !== 'string') continue;
    let ok = false;
    try {
      ok = globalShortcut.register(accel, () => {
        if (cmd === 'show') showMainWindow();
        else sendAppCmd(cmd);
      });
    } catch {
      ok = false;
    }
    if (ok) {
      shortcutAccels.push(accel);
      registered += 1;
    } else {
      failed.push(name);
    }
  }
  return { ok: failed.length === 0, registered, failed };
}

ipcMain.handle('app:setShortcuts', (_e, cfg) => {
  try {
    return Object.assign({ ok: true }, applyShortcuts(cfg));
  } catch (err) {
    return { ok: false, error: errText(err), failed: [] };
  }
});

/* ---------------- Discord Rich Presence ---------------- */
ipcMain.handle('discord:configure', (_e, cfg) => {
  try {
    return Object.assign({ ok: true }, discord.configure(cfg));
  } catch (err) {
    return { ok: false, error: errText(err), connected: false };
  }
});

ipcMain.handle('discord:activity', (_e, activity) => {
  try {
    discord.setActivity(activity);
    return Object.assign({ ok: true }, discord.status());
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('discord:status', () => discord.status());

/* ---------------- Last.fm / ListenBrainz ---------------- */
ipcMain.handle('scrobble:configure', (_e, cfg) => {
  try {
    return Object.assign({ ok: true }, scrobbler.configure(cfg));
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('scrobble:nowPlaying', async (_e, track) => {
  try {
    return Object.assign({ ok: true }, await scrobbler.nowPlaying(track));
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('scrobble:commit', async (_e, track, startedAt) => {
  try {
    return Object.assign({ ok: true }, await scrobbler.scrobble(track, startedAt));
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('scrobble:status', () => scrobbler.status());
ipcMain.handle('scrobble:lastfmAuthStart', () => scrobbler.lastfmAuthStart());
ipcMain.handle('scrobble:lastfmAuthComplete', (_e, token) => scrobbler.lastfmAuthComplete(token));
ipcMain.handle('scrobble:lastfmValidate', () => scrobbler.lastfmValidate());
ipcMain.handle('scrobble:listenbrainzValidate', () => scrobbler.listenbrainzValidate());

/* ---------------- 跨设备遥控 ---------------- */
ipcMain.handle('remote:start', async (_e, cfg) => {
  try {
    const info = await remote.start(cfg);
    return Object.assign({ ok: true }, info);
  } catch (err) {
    return { ok: false, error: errText(err) };
  }
});

ipcMain.handle('remote:stop', () => {
  remote.stop();
  remote.setState({});
  return { ok: true, running: false };
});

ipcMain.handle('remote:state', (_e, state) => {
  remote.setState(state);
  return { ok: true };
});

ipcMain.handle('remote:info', () => Object.assign({ ok: true }, remote.info()));

/* ---------------- listen-together room ---------------- */
const party = new PartyServer();

/* 酷狗一起听：房间建在酷狗，播放状态走 youth/v1/genting/*
   —— 两个 Muonify 客户端连同一个房间号，等于拿酷狗当转站，
   不用公网 IP，也不用谁先开门。 */
const kgParty = new KugouParty(path.join(app.getPath('userData'), 'sources'));

ipcMain.handle('party:kg:status', () => kgParty.status());
ipcMain.handle('party:kg:create', (_e, name, start) => kgParty.create(name, start));
ipcMain.handle('party:kg:join', (_e, invite) => kgParty.join(invite));
ipcMain.handle('party:kg:leave', () => kgParty.leave());
ipcMain.handle('party:kg:state', () => kgParty.snapshot());
ipcMain.handle('party:kg:members', () => kgParty.members());
ipcMain.handle('party:kg:square', (_e, page) => kgParty.square(page || 1));
ipcMain.handle('party:kg:init', (_e, songs) => kgParty.initPlaylist(songs));
ipcMain.handle('party:kg:add', (_e, songs) => kgParty.addSongs(songs));
ipcMain.handle('party:kg:switch', (_e, song) => kgParty.switchSong(song));
ipcMain.handle('party:kg:progress', (_e, ms) => kgParty.reportProgress(ms));
ipcMain.handle('party:kg:playstate', (_e, playing) => kgParty.reportPlayState(!!playing));
ipcMain.handle('party:kg:heartbeat', () => kgParty.heartbeat());
ipcMain.handle('party:kg:chat', (_e, text) => kgParty.sendChat(text));
ipcMain.handle('party:kg:history', () => kgParty.chatHistory());
// 跨音源：房主用网易云/QQ 时，靠房间聊天传歌名与进度
ipcMain.handle('party:kg:sendMeta', (_e, meta) => kgParty.sendMeta(meta));
ipcMain.handle('party:kg:lastMeta', () => kgParty.lastMeta());

/* 网易云一起听：房间建在网易云，播放状态走 listen/together/*
   —— 不再借酷狗房间转接，登录的是用户本来就要登录的网易云。 */
const neParty = new NeteaseParty(path.join(app.getPath('userData'), 'sources'));

ipcMain.handle('party:ne:status', () => neParty.status());
ipcMain.handle('party:ne:create', (_e, start) => neParty.create(start));
ipcMain.handle('party:ne:join', (_e, invite) => neParty.join(invite));
ipcMain.handle('party:ne:leave', () => neParty.leave());
ipcMain.handle('party:ne:state', () => neParty.state());
ipcMain.handle('party:ne:sync', (_e, ids) => neParty.sync(ids));
ipcMain.handle('party:ne:command', (_e, cmd) => neParty.command(cmd));
ipcMain.handle('party:ne:heartbeat', (_e, data) => neParty.heartbeat(data));
ipcMain.handle('party:ne:details', (_e, ids) => neParty.details(ids));

ipcMain.handle('party:start', async (_e, port) => {
  try {
    const info = await party.start(port);
    return Object.assign({ ok: true }, info);
  } catch (err) {
    return { ok: false, error: errText(err) };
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
