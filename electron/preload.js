'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const api = {
  isElectron: true,
  platform: process.platform,

  // window
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  getWindowState: () => ipcRenderer.invoke('window:state'),
  onWindowState: (cb) => {
    const fn = (_e, s) => cb(s);
    ipcRenderer.on('window:state', fn);
    return () => ipcRenderer.removeListener('window:state', fn);
  },
  setFullscreen: (on) => ipcRenderer.send('app:fullscreen', on),
  // 主窗口最小化 / 隐藏时通知渲染进程降级（停掉模糊合成和循环动画）
  onVisibility: (cb) => {
    const fn = (_e, s) => cb(s);
    ipcRenderer.on('window:visibility', fn);
    return () => ipcRenderer.removeListener('window:visibility', fn);
  },

  // library
  pickFolder: () => ipcRenderer.invoke('library:pickFolder'),
  scan: (roots) => ipcRenderer.invoke('library:scan', roots),
  readFile: (p) => ipcRenderer.invoke('library:readFile', p),
  readRange: (p, start, len) => ipcRenderer.invoke('library:readRange', p, start, len),
  stat: (p) => ipcRenderer.invoke('library:stat', p),
  readText: (p) => ipcRenderer.invoke('library:readText', p),
  exists: (p) => ipcRenderer.invoke('library:exists', p),
  // built synchronously: the renderer needs it as a plain string for <audio src>
  mediaUrl: (p) => `media://local/?p=${encodeURIComponent(String(p))}`,
  // 同一套协议，但按 video/* 回（.mp4 在音频侧是 audio/mp4）
  videoUrl: (p) => `media://local/?v=1&p=${encodeURIComponent(String(p))}`,

  // 歌词背景
  lyricsPickBg: () => ipcRenderer.invoke('lyrics:pickBg'),
  lyricsWeWallpaper: () => ipcRenderer.invoke('lyrics:weWallpaper'),

  // 背景库（导入式）
  bgLibrary: () => ipcRenderer.invoke('bg:list'),
  bgWeLibrary: () => ipcRenderer.invoke('bg:weLibrary'),
  bgImportWe: (ids) => ipcRenderer.invoke('bg:importWe', ids),
  bgImportFiles: () => ipcRenderer.invoke('bg:importFiles'),
  bgRemove: (id) => ipcRenderer.invoke('bg:remove', id),
  bgReveal: (id) => ipcRenderer.invoke('bg:reveal', id),

  // state
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (data) => ipcRenderer.invoke('state:save', data),

  // misc
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  version: () => ipcRenderer.invoke('app:version'),
  partyStart: (port) => ipcRenderer.invoke('party:start', port),
  partyStop: () => ipcRenderer.invoke('party:stop'),
  partyInfo: () => ipcRenderer.invoke('party:info'),
  localIp: () => ipcRenderer.invoke('net:localIp'),

  // streaming source plugins
  sources: {
    list: (reload) => ipcRenderer.invoke('source:list', reload),
    search: (kw) => ipcRenderer.invoke('source:search', kw),
    url: (sourceId, song) => ipcRenderer.invoke('source:url', sourceId, song),
    lyric: (sourceId, song) => ipcRenderer.invoke('source:lyric', sourceId, song),
    playlists: (sourceId) => ipcRenderer.invoke('source:playlists', sourceId),
    account: (sourceId) => ipcRenderer.invoke('source:account', sourceId),
    playlistTracks: (sourceId, listId, page) => ipcRenderer.invoke('source:playlistTracks', sourceId, listId, page),
    openDir: () => ipcRenderer.invoke('source:openDir'),
    dir: () => ipcRenderer.invoke('source:dir'),
    // 登录：扫码 / 轮询 / 取消 / 状态 / 退出
    loginStart: (sourceId) => ipcRenderer.invoke('source:loginStart', sourceId),
    loginPoll: (sourceId, key) => ipcRenderer.invoke('source:loginPoll', sourceId, key),
    loginCancel: (sourceId, key) => ipcRenderer.invoke('source:loginCancel', sourceId, key),
    loginStatus: (sourceId) => ipcRenderer.invoke('source:loginStatus', sourceId),
    logout: (sourceId) => ipcRenderer.invoke('source:logout', sourceId),
  },
  pathSep: process.platform === 'win32' ? '\\' : '/',
  joinPath: (...parts) => parts.filter(Boolean).join(process.platform === 'win32' ? '\\' : '/'),

  // 桌面悬浮窗
  mini: {
    open: (opts) => ipcRenderer.invoke('mini:open', opts),
    close: () => ipcRenderer.invoke('mini:close'),
    sync: (opts) => ipcRenderer.invoke('mini:sync', opts),
    info: () => ipcRenderer.invoke('mini:info'),
    move: (x, y) => ipcRenderer.send('mini:move', x, y),
    // 悬停展开详情 / 离开收起：只改窗口高度，底边不动
    expand: (on) => ipcRenderer.send('mini:expand', on),
    // 松手时提交一次位置：程序化 setBounds 不会触发 Electron 的 moved 事件
    commit: () => ipcRenderer.send('mini:commit'),
    push: (payload) => ipcRenderer.send('mini:push', payload),
    cmd: (cmd) => ipcRenderer.send('mini:cmd', cmd),
    onMoved: (cb) => {
      const fn = (_e, p) => cb(p);
      ipcRenderer.on('mini:moved', fn);
      return () => ipcRenderer.removeListener('mini:moved', fn);
    },
    onState: (cb) => {
      const fn = (_e, s) => cb(s);
      ipcRenderer.on('mini:state', fn);
      return () => ipcRenderer.removeListener('mini:state', fn);
    },
    onCmd: (cb) => {
      const fn = (_e, c) => cb(c);
      ipcRenderer.on('mini:cmd', fn);
      return () => ipcRenderer.removeListener('mini:cmd', fn);
    },
    onClosed: (cb) => {
      const fn = () => cb();
      ipcRenderer.on('mini:closed', fn);
      return () => ipcRenderer.removeListener('mini:closed', fn);
    },
  },
};

contextBridge.exposeInMainWorld('muonium', api);
