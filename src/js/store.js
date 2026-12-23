/* ============================================================
   store.js — persistent settings + app state
   Electron: userData/muonium-state.json | Web: localStorage
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const DEFAULTS = {
    folders: [],            // [{ id, path, name, count }]
    theme: 'dark',
    accentMode: 'cover',    // cover | fixed
    fixedAccent: '#7c6cff',
    lyricStyle: 'classic',
    // 纯音乐歌词页：显示歌词约 5 秒后自动进入四轨节奏画面
    rhythmAuto: true,
    // 节奏画面样式：highway=四轨音符；pulse=环形频谱
    rhythmScene: 'highway',
    // 歌词页背景：cover=跟着封面糊一层；file=本地图片/视频；we=壁纸引擎的视频壁纸
    lyricBg: { mode: 'cover', path: null },
    // 首页背景：同样的三种来源，只在首页显示
    homeBg: { mode: 'cover', path: null },
    volume: 0.8,
    muted: false,
    playMode: 'sequential', // sequential | repeat-one | shuffle
    liked: [],              // track ids (local + src:)
    recent: [],             // track ids (most recent first)
    remoteTracks: {},       // id -> 在线曲目精简快照（本地库里没有这些歌）
    positions: {},          // trackId -> seconds
    lastTrack: null,
    queue: [],
    queueIndex: -1,
    reduceMotion: false,
    // 节日皮肤：none | winter | xmas | auto；chosen 记用户最后明确选的那一档，declined 记拒绝过的季节
    fest: { mode: 'none', motion: true, chosen: '', declined: '' },
    lyricOffset: 0,
    showTranslation: true,
    // 当前音源：'' = 全部已安装音源一起搜；否则只搜这一个（音源面板里切换）
    sourceActive: '',
    // 每个音源记住自己选的音质档位：{ kugou: '320', netease: 'exhigh' }
    qualityBySource: {},
    // 播放速度（1 = 原速，保持音高）
    rate: 1,
    // 上次清缓存的时刻（设置页显示「上次清理：x 前」）
    cacheClearedAt: 0,
    // 桌面悬浮窗：位置和尺寸记在这里，下次打开原样恢复
    // bg = 卡片背景的不透明度（可以调到 0，只剩文字浮在桌面上）
    // opacity = 整个窗口的不透明度（连文字一起淡）
    mini: { on: false, w: 340, x: null, y: null, alwaysOnTop: true, opacity: 0.96, bg: 1, lyrics: false, locked: false, lockHotkey: 'Ctrl+Alt+Shift+K' },
    // 桌面歌词：独立的置顶歌词条，位置/字号/锁定都记住
    lyricDesk: { on: false, x: null, y: null, fontSize: 30, locked: false, opacity: 0.96 },
    // 关闭主窗口时留在托盘（默认关：点 × 就该退出）
    closeToTray: false,
    // 全局快捷键：on 关闭时不占用任何组合键
    shortcuts: {
      on: false,
      playPause: 'Ctrl+Alt+Space',
      prev: 'Ctrl+Alt+Left',
      next: 'Ctrl+Alt+Right',
      showMain: 'Ctrl+Alt+Shift+M',
    },
    // 联动：Discord Rich Presence（Client ID 来自用户自己的 Discord Application）
    discord: { on: false, clientId: '' },
    // 听歌记录上报：Last.fm（API Key/Secret + 授权后的 session）与 ListenBrainz（token）
    scrobble: {
      lastfm: { on: false, apiKey: '', apiSecret: '', sessionKey: '', username: '' },
      listenbrainz: { on: false, token: '', username: '' },
    },
    // 跨设备遥控：局域网网页遥控，token 首次开启时生成
    remote: { on: false, port: 47800, token: '' },
    // 设置页分类的展开状态：{ desktop: true, audio: false, ... }
    settingsGroups: {},
  };

  const state = Object.assign({}, DEFAULTS);
  let saveTimer = 0;
  let ready = false;

  const api = window.muonium;

  async function load() {
    let raw = null;
    // 桌面版：preload 直接同步读快照。正常启动快一点，首启也不用等
    // 被 Electron 建 profile 卡住的状态 IPC。
    if (api && api.loadStateSnapshot) {
      try {
        raw = api.loadStateSnapshot();
      } catch {
        raw = null;
      }
    }
    if (!raw && api && api.loadState) {
      try {
        raw = await api.loadState();
      } catch {
        raw = null;
      }
    }
    if (!raw) {
      try {
        const s = localStorage.getItem('muonium-state');
        if (s) raw = JSON.parse(s);
      } catch {
        raw = null;
      }
    }
    if (raw && typeof raw === 'object') {
      for (const k in DEFAULTS) {
        if (raw[k] !== undefined) state[k] = raw[k];
      }
    }
    ready = true;
    return state;
  }

  function saveNow() {
    if (!ready) return;
    const data = {};
    for (const k in DEFAULTS) data[k] = state[k];
    if (api && api.saveState) {
      api.saveState(data).catch(() => {});
    } else {
      try {
        localStorage.setItem('muonium-state', JSON.stringify(data));
      } catch {}
    }
  }

  function saveNowSync() {
    if (!ready) return;
    const data = {};
    for (const k in DEFAULTS) data[k] = state[k];
    /* 关窗时渲染进程马上就要销毁，invoke 的异步回包很可能来不及送达，
       所以走同步通道把最后一份状态写下去。 */
    if (api && api.saveStateSync) {
      try {
        api.saveStateSync(data);
        return;
      } catch {}
    }
    saveNow();
  }

  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  };

  function set(key, value, silent) {
    state[key] = value;
    save();
    if (!silent) MU.bus.emit('state', { key, value });
  }

  function get(key) {
    return state[key];
  }

  window.addEventListener('beforeunload', () => {
    /* 顺序不能反：先把当前位置写进 state，再同步落盘。
       反过来的话写下去的还是上一次 play/pause 时的旧位置。 */
    try {
      if (MU.player && typeof MU.player.persistPosition === 'function') MU.player.persistPosition();
    } catch {}
    saveNowSync();
  });

  MU.state = state;
  MU.store = { load, save, saveNow, saveNowSync, set, get, DEFAULTS };
})();
