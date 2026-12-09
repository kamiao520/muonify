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
    lyricOffset: 0,
    showTranslation: true,
    // 当前音源：'' = 全部已安装音源一起搜；否则只搜这一个（音源面板里切换）
    sourceActive: '',
    // 桌面悬浮窗：位置和尺寸记在这里，下次打开原样恢复
    // bg = 卡片背景的不透明度（可以调到 0，只剩文字浮在桌面上）
    // opacity = 整个窗口的不透明度（连文字一起淡）
    mini: { on: false, w: 340, x: null, y: null, alwaysOnTop: true, opacity: 0.96, bg: 1, lyrics: false },
  };

  const state = Object.assign({}, DEFAULTS);
  let saveTimer = 0;
  let ready = false;

  const api = window.muonium;

  async function load() {
    let raw = null;
    if (api && api.loadState) {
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

  window.addEventListener('beforeunload', saveNow);

  MU.state = state;
  MU.store = { load, save, saveNow, set, get, DEFAULTS };
})();
