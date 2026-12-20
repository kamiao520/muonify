'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

/* 主进程把 userData 通过 additionalArguments 传进来：首启时状态 IPC 可能被
   Electron 建 profile 卡住十几秒，这里同步读一份快照，首页先画出来。
   主文件坏了就退回上一份完整备份，和主进程 state:load 的兜底一致。 */
function loadStateSnapshot() {
  const arg = process.argv.find((a) => a.startsWith('--muonify-user-data='));
  const dir = arg ? arg.slice('--muonify-user-data='.length) : '';
  if (!dir) return null;
  let found = false;
  for (const name of ['muonium-state.json', 'muonium-state.json.bak']) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) continue;
    found = true;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data && typeof data === 'object') return data;
    } catch {}
  }
  // 第一次安装还没有状态文件：明确返回空对象，按默认值直接启动，别再去等状态 IPC
  return found ? null : {};
}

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
  scanEntries: (roots) => ipcRenderer.invoke('library:scanEntries', roots),
  loadLibraryCache: () => ipcRenderer.invoke('library:cacheLoad'),
  saveLibraryCache: (data) => ipcRenderer.invoke('library:cacheSave', data),
  saveLibraryCover: (p, mime, data) => ipcRenderer.invoke('library:coverSave', p, mime, data),
  pruneLibraryCovers: (names) => ipcRenderer.invoke('library:coverPrune', names),
  readAudioFile: (p) => ipcRenderer.invoke('audio:readFile', p),
  fetchAudioBytes: (url) => ipcRenderer.invoke('audio:fetchBytes', url),
  loadBeatCache: () => ipcRenderer.invoke('beat:cacheLoad'),
  saveBeatCache: (data) => ipcRenderer.invoke('beat:cacheSave', data),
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
  // 播放前查一下这首歌有没有本地缓存（命中返回 media://cached?...）
  mediaCachedUrl: (q) => ipcRenderer.invoke('media:cachedUrl', q),
  // 离线下载：整首落盘 / 列表 / 删除 / 队列
  mediaDownload: (song) => ipcRenderer.invoke('media:download', song),
  mediaDownloads: () => ipcRenderer.invoke('media:downloads'),
  mediaDownloadRetry: (id) => ipcRenderer.invoke('media:downloadRetry', id),
  mediaList: () => ipcRenderer.invoke('media:list'),
  mediaRemove: (key) => ipcRenderer.invoke('media:remove', key),
  onMediaDownloads: (cb) => {
    const fn = (_e, list) => cb(list);
    ipcRenderer.on('media:downloads', fn);
    return () => ipcRenderer.removeListener('media:downloads', fn);
  },
  onMediaCleared: (cb) => {
    const fn = () => cb();
    ipcRenderer.on('media:cleared', fn);
    return () => ipcRenderer.removeListener('media:cleared', fn);
  },
  lyricsWeWallpaper: () => ipcRenderer.invoke('lyrics:weWallpaper'),

  // 背景库（导入式）
  bgLibrary: () => ipcRenderer.invoke('bg:list'),
  bgWeLibrary: () => ipcRenderer.invoke('bg:weLibrary'),
  bgImportWe: (ids) => ipcRenderer.invoke('bg:importWe', ids),
  bgImportFiles: () => ipcRenderer.invoke('bg:importFiles'),
  bgRemove: (id) => ipcRenderer.invoke('bg:remove', id),
  bgReveal: (id) => ipcRenderer.invoke('bg:reveal', id),

  // state
  loadStateSnapshot,
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (data) => ipcRenderer.invoke('state:save', data),
  // 关窗时用：同步等主进程写完，避免窗口销毁导致异步请求丢失
  saveStateSync: (data) => ipcRenderer.sendSync('state:save-sync', data),

  // 听歌统计（独立文件，写入频率与状态分开）
  loadStats: () => ipcRenderer.invoke('stats:load'),
  saveStats: (data) => ipcRenderer.invoke('stats:save', data),
  saveStatsSync: (data) => ipcRenderer.sendSync('stats:save-sync', data),

  // misc
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  version: () => ipcRenderer.invoke('app:version'),
  // 歌词分享：剪贴板、导出 LRC、保存分享卡片
  share: {
    copyText: (text) => ipcRenderer.invoke('share:copyText', text),
    saveText: (opts) => ipcRenderer.invoke('share:saveText', opts),
    saveImage: (opts) => ipcRenderer.invoke('share:saveImage', opts),
    fetchImage: (url) => ipcRenderer.invoke('share:fetchImage', url),
  },
  // 设置页的「清除缓存」：显示体积、按整组清理
  cache: {
    info: () => ipcRenderer.invoke('cache:info'),
    clear: () => ipcRenderer.invoke('cache:clear'),
  },
  partyStart: (port) => ipcRenderer.invoke('party:start', port),
  partyStop: () => ipcRenderer.invoke('party:stop'),
  partyInfo: () => ipcRenderer.invoke('party:info'),
  localIp: () => ipcRenderer.invoke('net:localIp'),

  // 酷狗一起听（房间在酷狗，两边连同一个房间号）
  kgParty: {
    status: () => ipcRenderer.invoke('party:kg:status'),
    create: (name, start) => ipcRenderer.invoke('party:kg:create', name, start),
    join: (invite) => ipcRenderer.invoke('party:kg:join', invite),
    leave: () => ipcRenderer.invoke('party:kg:leave'),
    state: () => ipcRenderer.invoke('party:kg:state'),
    members: () => ipcRenderer.invoke('party:kg:members'),
    square: (page) => ipcRenderer.invoke('party:kg:square', page),
    init: (songs) => ipcRenderer.invoke('party:kg:init', songs),
    add: (songs) => ipcRenderer.invoke('party:kg:add', songs),
    switch: (song) => ipcRenderer.invoke('party:kg:switch', song),
    progress: (ms) => ipcRenderer.invoke('party:kg:progress', ms),
    playstate: (playing) => ipcRenderer.invoke('party:kg:playstate', playing),
    heartbeat: () => ipcRenderer.invoke('party:kg:heartbeat'),
    chat: (text) => ipcRenderer.invoke('party:kg:chat', text),
    history: () => ipcRenderer.invoke('party:kg:history'),
    sendMeta: (meta) => ipcRenderer.invoke('party:kg:sendMeta', meta),
    lastMeta: () => ipcRenderer.invoke('party:kg:lastMeta'),
  },

  // 网易云一起听（房间在网易云，需要网易云登录）
  neParty: {
    status: () => ipcRenderer.invoke('party:ne:status'),
    create: (start) => ipcRenderer.invoke('party:ne:create', start),
    join: (invite) => ipcRenderer.invoke('party:ne:join', invite),
    leave: () => ipcRenderer.invoke('party:ne:leave'),
    state: () => ipcRenderer.invoke('party:ne:state'),
    sync: (ids) => ipcRenderer.invoke('party:ne:sync', ids),
    command: (cmd) => ipcRenderer.invoke('party:ne:command', cmd),
    heartbeat: (data) => ipcRenderer.invoke('party:ne:heartbeat', data),
    details: (ids) => ipcRenderer.invoke('party:ne:details', ids),
  },

  // streaming source plugins
  sources: {
    list: (reload) => ipcRenderer.invoke('source:list', reload),
    search: (kw, sourceId) => ipcRenderer.invoke('source:search', kw, sourceId),
    cover: (sourceId, song) => ipcRenderer.invoke('source:cover', sourceId, song),
    url: (sourceId, song, quality) => ipcRenderer.invoke('source:url', sourceId, song, quality),
    qualities: (sourceId) => ipcRenderer.invoke('source:qualities', sourceId),
    lyric: (sourceId, song) => ipcRenderer.invoke('source:lyric', sourceId, song),
    playlists: (sourceId) => ipcRenderer.invoke('source:playlists', sourceId),
    discovery: (sourceId) => ipcRenderer.invoke('source:discovery', sourceId),
    account: (sourceId) => ipcRenderer.invoke('source:account', sourceId),
    playlistTracks: (sourceId, listId, page) => ipcRenderer.invoke('source:playlistTracks', sourceId, listId, page),
    // 平台账号里的「我喜欢」
    likedSongs: (sourceId, page) => ipcRenderer.invoke('source:likedSongs', sourceId, page),
    likeSong: (sourceId, song, liked) => ipcRenderer.invoke('source:likeSong', sourceId, song, liked),
    likedIds: (sourceId) => ipcRenderer.invoke('source:likedIds', sourceId),
    openDir: () => ipcRenderer.invoke('source:openDir'),
    dir: () => ipcRenderer.invoke('source:dir'),
    // 插件管理器
    adminList: () => ipcRenderer.invoke('source:adminList'),
    setEnabled: (id, on) => ipcRenderer.invoke('source:setEnabled', id, on),
    importPlugins: () => ipcRenderer.invoke('source:import'),
    removePlugin: (id) => ipcRenderer.invoke('source:remove', id),
    revealPlugin: (id) => ipcRenderer.invoke('source:reveal', id),
    checkUpdates: () => ipcRenderer.invoke('source:checkUpdates'),
    applyUpdate: (id) => ipcRenderer.invoke('source:applyUpdate', id),
    subsonicGet: () => ipcRenderer.invoke('subsonic:get'),
    subsonicTest: (cfg) => ipcRenderer.invoke('subsonic:test', cfg),
    subsonicSave: (cfg) => ipcRenderer.invoke('subsonic:save', cfg),
    // 登录：扫码 / 轮询 / 取消 / 状态 / 退出
    loginStart: (sourceId, opts) => ipcRenderer.invoke('source:loginStart', sourceId, opts),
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
    // 锁定 = 整窗鼠标穿透，解锁走托盘或全局快捷键
    setLocked: (on) => ipcRenderer.invoke('mini:setLocked', on),
    setLockHotkey: (accel) => ipcRenderer.invoke('mini:setLockHotkey', accel),
    onUi: (cb) => {
      const fn = (_e, ui) => cb(ui);
      ipcRenderer.on('mini:ui', fn);
      return () => ipcRenderer.removeListener('mini:ui', fn);
    },
    onLocked: (cb) => {
      const fn = (_e, on) => cb(on);
      ipcRenderer.on('mini:locked', fn);
      return () => ipcRenderer.removeListener('mini:locked', fn);
    },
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

  // 桌面歌词（独立置顶窗口）
  lyricWindow: {
    open: (opts) => ipcRenderer.invoke('lyric:open', opts),
    close: () => ipcRenderer.invoke('lyric:close'),
    sync: (opts) => ipcRenderer.invoke('lyric:sync', opts),
    info: () => ipcRenderer.invoke('lyric:info'),
    move: (x, y) => ipcRenderer.send('lyric:move', x, y),
    commit: () => ipcRenderer.send('lyric:commit'),
    push: (payload) => ipcRenderer.send('lyric:push', payload),
    cmd: (cmd) => ipcRenderer.send('lyric:cmd', cmd),
    onState: (cb) => {
      const fn = (_e, s) => cb(s);
      ipcRenderer.on('lyric:state', fn);
      return () => ipcRenderer.removeListener('lyric:state', fn);
    },
    onUi: (cb) => {
      const fn = (_e, s) => cb(s);
      ipcRenderer.on('lyric:ui', fn);
      return () => ipcRenderer.removeListener('lyric:ui', fn);
    },
    onCmd: (cb) => {
      const fn = (_e, c) => cb(c);
      ipcRenderer.on('lyric:cmd', fn);
      return () => ipcRenderer.removeListener('lyric:cmd', fn);
    },
    onMoved: (cb) => {
      const fn = (_e, p) => cb(p);
      ipcRenderer.on('lyric:moved', fn);
      return () => ipcRenderer.removeListener('lyric:moved', fn);
    },
    onClosed: (cb) => {
      const fn = () => cb();
      ipcRenderer.on('lyric:closed', fn);
      return () => ipcRenderer.removeListener('lyric:closed', fn);
    },
    onOpened: (cb) => {
      const fn = () => cb();
      ipcRenderer.on('lyric:opened', fn);
      return () => ipcRenderer.removeListener('lyric:opened', fn);
    },
    onLocked: (cb) => {
      const fn = (_e, on) => cb(on);
      ipcRenderer.on('lyric:locked', fn);
      return () => ipcRenderer.removeListener('lyric:locked', fn);
    },
  },

  // Discord Rich Presence
  discord: {
    configure: (cfg) => ipcRenderer.invoke('discord:configure', cfg),
    activity: (a) => ipcRenderer.invoke('discord:activity', a),
    status: () => ipcRenderer.invoke('discord:status'),
    onStatus: (cb) => {
      const fn = (_e, s) => cb(s);
      ipcRenderer.on('discord:status', fn);
      return () => ipcRenderer.removeListener('discord:status', fn);
    },
  },

  // Last.fm / ListenBrainz
  scrobble: {
    configure: (cfg) => ipcRenderer.invoke('scrobble:configure', cfg),
    nowPlaying: (track) => ipcRenderer.invoke('scrobble:nowPlaying', track),
    commit: (track, startedAt) => ipcRenderer.invoke('scrobble:commit', track, startedAt),
    status: () => ipcRenderer.invoke('scrobble:status'),
    lastfmAuthStart: () => ipcRenderer.invoke('scrobble:lastfmAuthStart'),
    lastfmAuthComplete: (token) => ipcRenderer.invoke('scrobble:lastfmAuthComplete', token),
    lastfmValidate: () => ipcRenderer.invoke('scrobble:lastfmValidate'),
    listenbrainzValidate: () => ipcRenderer.invoke('scrobble:listenbrainzValidate'),
  },

  // 跨设备遥控（局域网网页）
  remote: {
    start: (cfg) => ipcRenderer.invoke('remote:start', cfg),
    stop: () => ipcRenderer.invoke('remote:stop'),
    pushState: (state) => ipcRenderer.invoke('remote:state', state),
    info: () => ipcRenderer.invoke('remote:info'),
    onCmd: (cb) => {
      const fn = (_e, c) => cb(c);
      ipcRenderer.on('remote:cmd', fn);
      return () => ipcRenderer.removeListener('remote:cmd', fn);
    },
  },

  // 应用级：托盘 / 关闭行为 / 更新检查
  app: {
    setCloseToTray: (on) => ipcRenderer.invoke('app:setCloseToTray', on),
    checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
    openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
    downloadUpdate: (info) => ipcRenderer.invoke('app:downloadUpdate', info),
    installUpdate: () => ipcRenderer.invoke('app:installUpdate'),
    updateState: () => ipcRenderer.invoke('app:updateState'),
    onUpdateState: (cb) => {
      const fn = (_e, s) => cb(s);
      ipcRenderer.on('update:state', fn);
      return () => ipcRenderer.removeListener('update:state', fn);
    },
    setShortcuts: (cfg) => ipcRenderer.invoke('app:setShortcuts', cfg),
    onCmd: (cb) => {
      const fn = (_e, cmd) => cb(cmd);
      ipcRenderer.on('app:cmd', fn);
      return () => ipcRenderer.removeListener('app:cmd', fn);
    },
  },
};

contextBridge.exposeInMainWorld('muonium', api);
