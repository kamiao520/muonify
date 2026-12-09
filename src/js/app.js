/* ============================================================
   app.js — wiring
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;
  const $ = U.$;
  const api = window.muonium;

  const app = {
    view: 'home',
    query: '',
    album: null,
    ready: false,
  };

  /* ==================== boot ==================== */
  async function boot() {
    await MU.store.load();

    // theme
    document.documentElement.dataset.theme = MU.state.theme || 'dark';
    syncThemeButton();
    if (MU.state.reduceMotion) document.documentElement.style.setProperty('--dur-4', '1ms');

    MU.island = new MU.Island();
    MU.player = new MU.Player();
    MU.lyricsView = new MU.LyricsView();

    MU.player.mode = MU.state.playMode || 'sequential';
    MU.player.volume = MU.state.volume != null ? MU.state.volume : 0.8;
    MU.player.muted = !!MU.state.muted;
    MU.player.audio.volume = MU.player.muted ? 0 : MU.player.volume;
    syncPlaybarVolume();
    syncModeButton();

    bindTitlebar();
    bindPlaybar();
    bindMini();
    bindRail();
    bindScrollbarHint();
    bindVisibilityMode();
    bindLibraryEvents();
    bindKeyboard();
    bindDrop();
    bindContextMenu();
    bindModal();

    // 音源账号：异步取，读不到就保持隐藏
    renderAccount();

    // first paint
    const params = new URLSearchParams(location.search);
    if (params.get('demo') === '1') MU.library.loadDemo();
    // 旧版本只存 id 不存快照，那些记录查不出来还占着位置，先清掉
    MU.library.dropOrphanRemote();
    render();
    if (params.get('view')) navigate(params.get('view'));
    if (params.get('play') === '1' && MU.library.lib.tracks.length) {
      const first = MU.library.lib.tracks.find((t) => t.isDemo) || MU.library.lib.tracks[0];
      setTimeout(() => {
        MU.views.playTrackIn(first, MU.library.lib.tracks.filter((t) => t.isDemo).length ? MU.library.lib.tracks.filter((t) => t.isDemo) : MU.library.lib.tracks);
      }, 260);
    }
    if (params.get('lyrics') === '1') {
      setTimeout(() => MU.lyricsView.openStage(), 1100);
    }
    if (params.get('style')) {
      setTimeout(() => MU.lyricsView.setStyle(params.get('style')), 1300);
    }

    // restore library
    if (api && api.isElectron && (MU.state.folders || []).length) {
      MU.library.restore().then(() => {
        render();
        restoreLastTrack();
      });
    } else {
      MU.island.notify('Muonium 已就绪', 'info');
    }

    app.ready = true;
  }

  function restoreLastTrack() {
    const id = MU.state.lastTrack;
    if (!id) return;
    const track = MU.library.findTrack(id);
    if (!track) return;
    // stage it without autoplay
    MU.player.current = track;
    // 在线曲目要现取流，这里只恢复信息；播放时 play() 会补一次 load
    if (!track.isRemote) MU.player.audio.src = track.url;
    MU.bus.emit('player:track', track);
    const pos = MU.state.positions && MU.state.positions[id];
    if (pos > 3) MU.player._pendingSeek = pos;
  }

  /* 最小化 / 隐藏时降级：挂上 is-background，把 17 处 backdrop-filter 和循环动画
     停掉（主进程同时会把 backgroundThrottling 打开，Chromium 才肯回收合成层）。
     这里不清封面 blob 缓存 —— 正在显示的 <img> 引用的 URL 一旦 revoke 就裂图，
     而 240 张的缓存有上限，不值得冒这个险。 */
  function bindVisibilityMode() {
    const setMode = (live) => {
      document.body.classList.toggle('is-background', !live);
    };
    if (api && api.onVisibility) api.onVisibility((s) => setMode(!!(s && s.visible)));
    // 浏览器预览时标签页切走也走同一套
    document.addEventListener('visibilitychange', () => setMode(!document.hidden));
  }

  /* ==================== titlebar ==================== */
  function bindTitlebar() {
    const isElectron = !!(api && api.isElectron);
    if (!isElectron) {
      ['win-min', 'win-max', 'win-full', 'win-close'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
      });
      document.body.classList.add('is-web');
    } else {
      $('#win-min').addEventListener('click', () => api.minimize());
      $('#win-max').addEventListener('click', () => api.toggleMaximize().then(updateMaxIcon));
      $('#win-full').addEventListener('click', () => toggleFullscreen());
      $('#full-exit').addEventListener('click', () => setFullscreen(false));
      $('#win-close').addEventListener('click', () => {
        MU.store.saveNow();
        api.close();
      });
      api.onWindowState((s) => {
        updateMaxIcon(s && s.maximized);
        syncFullState(!!(s && s.fullscreen));
      });
      api.getWindowState().then((s) => {
        updateMaxIcon(s && s.maximized);
        syncFullState(!!(s && s.fullscreen));
      });
    }

    $('#btn-theme').addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      MU.bus.emit('ui:theme', next);
    });
    $('#btn-party').addEventListener('click', () => navigate('party'));
  }

  function toggleFullscreen() {
    setFullscreen(!document.body.classList.contains('is-fullscreen'));
  }

  function setFullscreen(on) {
    if (!api || !api.isElectron || !api.setFullscreen) return;
    api.setFullscreen(!!on);
    syncFullState(!!on); // 先自己切一次，窗口事件回来再校一遍
  }

  /** 全屏时把标题栏让出来：标题栏一藏就没法拖窗口，所以给一个常驻的退出按钮 */
  function syncFullState(on) {
    document.body.classList.toggle('is-fullscreen', on);
    MU.bus.emit('ui:fullscreen', on); // 歌词页顶部那枚全屏键要跟着换图标
    const full = $('#win-full');
    if (full) {
      full.replaceChildren(U.icon(on ? 'collapse' : 'expand'));
      full.title = on ? '退出全屏（Esc）' : '全屏（F11）';
    }
    // 全屏下「最大化」没有意义
    const max = $('#win-max');
    if (max) max.style.display = on ? 'none' : '';
    const exit = $('#full-exit');
    if (exit) exit.hidden = !on;
  }

  function updateMaxIcon(maximized) {
    const btn = $('#win-max');
    if (!btn) return;
    btn.replaceChildren(U.icon(maximized ? 'restore' : 'max'));
  }

  function syncThemeButton() {
    const light = document.documentElement.dataset.theme === 'light';
    const btn = $('#btn-theme');
    if (btn) btn.replaceChildren(U.icon(light ? 'sun' : 'moon'));
  }

  /* ==================== rail ==================== */
  function bindRail() {
    for (const btn of U.$$('.rail__item')) {
      btn.addEventListener('click', () => navigate(btn.dataset.view));
    }
    $('#btn-add-folder').addEventListener('click', addFolder);
    $('#btn-add-folder-2').addEventListener('click', addFolder);
    const srcBtn = $('#btn-sources');
    if (srcBtn) {
      srcBtn.addEventListener('click', () => {
        if (MU.sources && MU.sources.available()) MU.sources.openDir();
        else MU.sources.openDir();
      });
    }

    MU.bus.on('ui:navigate', (v, params) => navigate(v, params));
    MU.bus.on('ui:openAlbum', (a) => {
      app.album = a;
      render();
      $('#stage').scrollTop = 0;
    });
    MU.bus.on('ui:addFolder', addFolder);
    MU.bus.on('ui:search', (q) => {
      app.query = q;
      if (app.view !== 'library') app.view = 'library';
      render(true);
    });
    MU.bus.on('ui:theme', (t) => {
      document.documentElement.dataset.theme = t;
      MU.store.set('theme', t, true);
      syncThemeButton();
      MU.island.notify(t === 'light' ? '已切换到浅色' : '已切换到深色', 'info');
      // repaint palette for the new mode
      const cur = MU.player.current;
      if (cur) MU.theme.fromUrl(MU.tags.coverUrl(cur), cur.id + ':' + t);
    });
    MU.bus.on('library:changed', () => {
      if (app.ready) render();
    });
    MU.bus.on('library:scanstart', () => {
      MU.island.notify('正在扫描音乐…', 'info');
      showProgress();
    });
    MU.bus.on('library:progress', ({ done, total }) => {
      updateProgress(done, total);
    });
    MU.bus.on('library:scanend', ({ added }) => {
      hideProgress();
      if (added != null) MU.island.notify(`扫描完成 · ${added} 首`, 'done');
      render();
    });
    MU.bus.on('library:hydrated', ({ track }) => {
      if (!track) return;
      // update visible rows lazily
      const node = document.querySelector(`tr[data-id="${track.id}"] .song__title`);
      if (node) node.textContent = track.title;
    });
    MU.bus.on('search:query', (q) => {
      app.query = q;
      app.view = 'library';
      render(true);
    });
    MU.bus.on('search:close', () => {
      app.query = '';
      render();
    });
    MU.bus.on('search:commit', (q) => {
      if (q) MU.island.closeSearch();
    });
    MU.bus.on('ui:openLyrics', () => MU.lyricsView.openStage());
  }

  function navigate(view, params) {
    // bus.emit 只转发一个参数，带参数的跳转用 { view, params } 形式
    if (view && typeof view === 'object') {
      params = view.params;
      view = view.view;
    }
    if (view === 'party') {
      app.view = 'party';
    } else {
      app.view = view;
    }
    app.album = null;
    app.onlineList = view === 'onlineList' && params ? params : null;
    // 歌单详情页仍让「在线歌单」这一项保持高亮
    const railView = view === 'onlineList' ? 'online' : view;
    for (const b of U.$$('.rail__item')) b.classList.toggle('is-active', b.dataset.view === railView);
    render();
    const stage = $('#stage');
    if (stage) stage.scrollTop = 0;
  }

  /* ==================== render ==================== */
  function render(keepScroll) {
    const stage = $('#stage');
    if (!stage) return;
    const scrollTop = keepScroll ? stage.scrollTop : 0;

    if (app.view === 'home') MU.views.renderHome(stage);
    else if (app.view === 'library') MU.views.renderLibrary(stage, app.query);
    else if (app.view === 'liked') MU.views.renderLiked(stage);
    else if (app.view === 'recent') MU.views.renderRecent(stage);
    else if (app.view === 'playlists') MU.views.renderPlaylists(stage);
    else if (app.view === 'online') MU.views.renderSourcePlaylists(stage);
    else if (app.view === 'onlineList' && app.onlineList) MU.views.renderSourcePlaylist(stage, app.onlineList);
    else if (app.view === 'party') MU.views.renderParty(stage);
    else if (app.view === 'album' && app.album) MU.views.renderAlbum(stage, app.album);
    else MU.views.renderHome(stage);

    renderFolders();
    stage.scrollTop = scrollTop;
    MU.views.syncCurrentRows();
    syncHomeBg();
  }

  /* ==================== 首页背景 ==================== */
  function syncHomeBg() {
    const host = $('#stage-bg');
    if (!host) return;
    const cfg = MU.state.homeBg || { mode: 'cover', path: null };
    const path = MU.BgLayer.pathOf(cfg);
    const show = app.view === 'home' && !!path;
    document.body.classList.toggle('has-home-bg', show);
    if (!path) {
      MU.BgLayer.play(host, false);
      return;
    }
    MU.BgLayer.apply(host, cfg);
    MU.BgLayer.play(host, show);
  }

  function setHomeBg(cfg) {
    MU.state.homeBg = Object.assign({ mode: 'cover', path: null }, cfg || {});
    MU.store.set('homeBg', MU.state.homeBg, true);
    syncHomeBg();
  }

  /** 侧栏底部的音源账号卡：未登录时也留一张，点进去就是登录面板 */
  async function renderAccount() {
    const box = $('#rail-account');
    if (!box || !MU.sources) return;
    let info = null;
    try {
      info = await MU.sources.account();
    } catch {}

    const openPanel = () => {
      if (MU.SourcePanel) MU.SourcePanel.open({ onClose: () => renderAccount() });
    };

    if (!info || info.error || !info.nickname) {
      // 以前这里直接 hidden，导致未登录的人根本找不到登录入口
      box.hidden = false;
      box.classList.remove('is-vip');
      box.replaceChildren();
      const avatar = U.el('div', { class: 'rail__account-avatar' });
      avatar.appendChild(U.icon('disc'));
      box.appendChild(avatar);
      const text = U.el('div', { class: 'rail__account-text' });
      text.appendChild(U.el('div', { class: 'rail__account-name truncate', text: '音源' }));
      text.appendChild(U.el('div', { class: 'rail__account-sub truncate', text: '未登录 · 点此登录' }));
      box.appendChild(text);
      box.appendChild(U.icon('chevron-right'));
      box.title = '登录音源、切换当前音源';
      box.onclick = openPanel;
      return;
    }

    box.hidden = false;
    box.replaceChildren();
    box.classList.toggle('is-vip', !!info.isVip);

    const avatar = U.el('div', { class: 'rail__account-avatar' });
    if (info.avatar) avatar.appendChild(U.el('img', { src: info.avatar, alt: '' }));
    else avatar.appendChild(U.icon('users'));
    box.appendChild(avatar);

    const text = U.el('div', { class: 'rail__account-text' });
    text.appendChild(U.el('div', { class: 'rail__account-name truncate', text: info.nickname }));
    let sub = '未开通会员';
    if (info.isVip) {
      sub = info.vipLevel > 0 ? `SVIP ${info.vipLevel}` : 'VIP';
      if (info.vipEndTime) sub += ` · 至 ${String(info.vipEndTime).slice(0, 10)}`;
    }
    text.appendChild(U.el('div', { class: 'rail__account-sub truncate', text: sub }));
    box.appendChild(text);
    box.appendChild(U.icon('chevron-right'));

    box.title = [info.nickname, info.sourceName, info.userid].filter(Boolean).join(' · ') + ' · 点击管理音源';
    box.onclick = openPanel;
  }

  function renderFolders() {
    const nav = $('#rail-folders');
    if (!nav) return;
    // remove existing rows
    for (const row of nav.querySelectorAll('.folder-row')) row.remove();
    const folders = MU.state.folders || [];
    for (const f of folders) {
      const row = U.el('button', { class: 'folder-row' });
      row.appendChild(U.icon('folder'));
      row.appendChild(U.el('span', { text: f.name || f.path }));
      row.appendChild(U.el('em', { text: countIn(f.path) + '' }));
      row.addEventListener('click', () => {
        navigate('library');
        MU.island.notify(f.name || f.path, 'info');
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        MU.bus.emit('ui:contextmenu', {
          x: e.clientX,
          y: e.clientY,
          items: [{ icon: 'close', label: '移除这个文件夹', fn: () => MU.library.removeFolder(f.path) }],
        });
      });
      nav.appendChild(row);
    }
    const addBtn = $('#btn-add-folder-2');
    if (addBtn) addBtn.style.display = 'flex';
  }

  function countIn(folderPath) {
    const sep = folderPath.includes('\\') ? '\\' : '/';
    const prefix = folderPath.endsWith(sep) ? folderPath : folderPath + sep;
    return MU.library.lib.tracks.filter((t) => t.path.startsWith(prefix)).length;
  }

  /* ==================== add folder ==================== */
  async function addFolder() {
    if (api && api.isElectron) {
      const res = await MU.library.addFolderElectron();
      if (res && res.added === 0) MU.island.notify('这个文件夹里没有音频文件', 'info');
      render();
      return;
    }
    // web fallback
    const picker = $('#file-picker');
    picker.value = '';
    picker.click();
  }

  /* ==================== playbar ==================== */
  /* ==================== mini player ==================== */

  const miniState = { open: false };

  function miniConfig() {
    const m = MU.state.mini || {};
    return {
      on: !!m.on,
      w: Math.round(Math.min(560, Math.max(240, m.w || 340))),
      x: Number.isFinite(m.x) ? m.x : null,
      y: Number.isFinite(m.y) ? m.y : null,
      alwaysOnTop: m.alwaysOnTop !== false,
      opacity: typeof m.opacity === 'number' ? m.opacity : 0.96,
      // 背景单独一档：0 = 完全透明，只剩文字和封面
      bg: typeof m.bg === 'number' ? m.bg : 1,
      lyrics: !!m.lyrics,
    };
  }

  function saveMini(patch) {
    MU.state.mini = Object.assign(miniConfig(), patch);
    MU.store.save();
    return MU.state.mini;
  }

  // 本地封面是 blob: URL，跨窗口用不了；转成 data URL 才能塞给悬浮窗
  const miniCoverCache = new Map();

  function miniCover(track) {
    if (!track) return '';
    if (track.coverUrl && /^https?:/i.test(track.coverUrl)) return track.coverUrl;
    const url = MU.tags.coverUrl(track);
    if (/^https?:/i.test(url)) return url;
    if (!track.cover || !track.cover.data) return '';
    if (miniCoverCache.has(track.id)) return miniCoverCache.get(track.id);
    try {
      const data = track.cover.data;
      const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
      let bin = '';
      const CHUNK = 0x8000;
      for (let i = 0; i < buf.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, buf.subarray(i, i + CHUNK));
      }
      const dataUrl = `data:${track.cover.mime || 'image/jpeg'};base64,` + btoa(bin);
      // 太大的图走 IPC 会卡，宁可不显示
      if (dataUrl.length < 900000) {
        miniCoverCache.set(track.id, dataUrl);
        return dataUrl;
      }
    } catch {}
    return '';
  }

  function miniPayload() {
    const t = MU.player.current;
    const cfg = miniConfig();
    return {
      track: t
        ? { id: t.id, title: t.title || t.name, artist: t.artist, album: t.album, duration: t.duration }
        : null,
      cover: miniCover(t),
      playing: !!MU.player.playing,
      position: MU.player.audio.currentTime || 0,
      duration: MU.player.audio.duration || (t && t.duration) || 0,
      bg: cfg.bg,
      lyrics: cfg.lyrics,
      // 只传当前行 + 下一行，两行文本比整份歌词轻得多
      line: cfg.lyrics ? miniLyricLine(t, MU.player.audio.currentTime || 0) : null,
    };
  }

  /* 歌词只切当前行，不在小窗里做逐字动画：
     逐字要跟 30fps 的画面同步，跨窗口传字级进度没有意义还会抖。 */
  const lyricCache = new Map(); // trackId -> { key, doc }

  function miniLyricLine(track, pos) {
    if (!track) return null;
    // 歌词页关掉翻译时小窗也别显示，两处保持一致
    const showTr = MU.state.showTranslation !== false;
    const raw = track.lyricsRaw || '';
    if (!raw) return { cur: '', next: '', tr: '', pending: true };
    const key = raw.length + ':' + (track.lyricsSource || '');
    let entry = lyricCache.get(track.id);
    if (!entry || entry.key !== key) {
      entry = { key, doc: MU.lyricParser.parse(raw) };
      lyricCache.set(track.id, entry);
      if (lyricCache.size > 60) lyricCache.delete(lyricCache.keys().next().value);
    }
    const doc = entry.doc;
    if (!doc.synced || !doc.lines.length) {
      const first = doc.lines[0];
      return first
        ? { cur: first.text || '', next: '', tr: showTr ? first.translation || '' : '' }
        : { cur: '', next: '', tr: '' };
    }
    const i = MU.lyricParser.activeIndex(doc.lines, pos);
    if (i < 0) return { cur: '', next: doc.lines[0].text || '', tr: '' };
    const cur = doc.lines[i] || {};
    const next = doc.lines[i + 1] || {};
    return { cur: cur.text || '', next: next.text || '', tr: showTr ? cur.translation || '' : '' };
  }

  let miniPushTimer = 0;

  /** force=true 用于切歌/暂停这类关键变化，false 走 400ms 节流陪进度 */
  function pushMini(force) {
    if (!miniState.open || !api || !api.mini) return;
    if (force) {
      clearTimeout(miniPushTimer);
      miniPushTimer = 0;
      api.mini.push(miniPayload());
      return;
    }
    if (miniPushTimer) return;
    miniPushTimer = setTimeout(() => {
      miniPushTimer = 0;
      if (miniState.open) api.mini.push(miniPayload());
    }, 400);
  }

  async function openMini() {
    if (!api || !api.mini) {
      MU.island.notify('悬浮窗需要桌面版', 'error');
      return;
    }
    const cfg = miniConfig();
    const res = await api.mini.open(cfg);
    if (!res || !res.ok) {
      MU.island.notify('悬浮窗打不开：' + ((res && res.error) || '未知错误'), 'error');
      return;
    }
    miniState.open = true;
    saveMini({ on: true });
    syncMiniButton();
    pushMini(true);
    MU.island.notify('悬浮窗已开启', 'done');
  }

  async function closeMini(quiet) {
    if (api && api.mini) await api.mini.close();
    miniState.open = false;
    saveMini({ on: false });
    syncMiniButton();
    if (!quiet) MU.island.notify('悬浮窗已关闭', 'info');
  }

  function toggleMini() {
    if (miniState.open) closeMini();
    else openMini();
  }

  function syncMiniButton() {
    const btn = $('#pb-mini');
    if (!btn) return;
    btn.classList.toggle('is-active', miniState.open);
    btn.title = miniState.open ? '关闭桌面悬浮窗' : '打开桌面悬浮窗';
  }

  /** 歌词开关：主窗口和悬浮窗上的按钮都走这里，保证只有一份状态 */
  function setMiniLyrics(on) {
    saveMini({ lyrics: !!on });
    if (miniState.open && api && api.mini) {
      // 行数变了，窗口高度要跟着改
      api.mini.sync({ lyrics: !!on });
      pushMini(true);
    }
  }

  /** 设置里的开关（复用主界面的 .switch 样式） */
  function switchEl(checked, onChange) {
    const el = U.el('button', { class: 'switch' + (checked ? ' is-on' : ''), type: 'button' });
    el.setAttribute('role', 'switch');
    el.setAttribute('aria-checked', checked ? 'true' : 'false');
    el.addEventListener('click', () => {
      const on = !el.classList.contains('is-on');
      el.classList.toggle('is-on', on);
      el.setAttribute('aria-checked', on ? 'true' : 'false');
      onChange(on);
    });
    return { el };
  }

  /** 把滑块当前值画到轨道上（--fill 供 css 渐变使用） */
  function paintRange(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const v = Number(input.value);
    input.style.setProperty('--fill', (max > min ? ((v - min) / (max - min)) * 100 : 0) + '%');
  }

  /* ==================== settings ==================== */
  /** 背景来源：跟随封面 / 背景库（导入式，见 bg-lib.js） */
  function bgPickerRow(label, hint, getCfg, onChange) {
    const row = U.el('div', { class: 'modal__row modal__row--stack' });
    const head = U.el('div', { class: 'set-head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { text: label }));
    if (hint) left.appendChild(U.el('small', { text: hint }));
    head.appendChild(left);

    // 标题和分段放在同一行，设置面板能短一截
    const seg = U.el('div', { class: 'seg seg--inline' });
    const note = U.el('small', { class: 'set-note' });

    const paint = () => {
      const cur = getCfg() || { mode: 'cover' };
      const isLib = (cur.mode || 'cover') !== 'cover';
      for (const b of seg.children) b.classList.toggle('is-active', (b.dataset.mode === 'lib') === isLib);
      const p = MU.BgLayer.pathOf(cur);
      note.textContent = p ? cur.name || MU.BgLayer.shortPath(p) : '把封面糊成一层底图';
    };

    const cover = U.el('button', { class: 'seg__btn', text: '跟随封面' });
    cover.dataset.mode = 'cover';
    cover.addEventListener('click', () => {
      onChange({ mode: 'cover', path: null });
      paint();
    });

    const lib = U.el('button', { class: 'seg__btn', text: '背景库…' });
    lib.dataset.mode = 'lib';
    lib.addEventListener('click', () => {
      MU.BgLibUI.open({
        current: getCfg,
        onPick: (cfg) => {
          onChange(cfg);
          paint();
        },
      });
    });
    seg.append(cover, lib);

    head.appendChild(seg);
    row.appendChild(head);
    row.appendChild(note);
    paint();
    return row;
  }

  function openSettings() {
    const cfg = miniConfig();
    const body = U.el('div', { class: 'settings' });
    body.appendChild(U.el('div', { class: 'modal__title', text: '设置' }));
    body.appendChild(U.el('div', { class: 'set-sec__title', text: '桌面悬浮窗' }));

    // 开关
    const onRow = U.el('div', { class: 'modal__row' });
    const onLeft = U.el('div');
    onLeft.appendChild(U.el('div', { text: '显示悬浮窗' }));
    onLeft.appendChild(U.el('small', { text: '一个独立小窗，压在其他窗口上面' }));
    onRow.appendChild(onLeft);
    const onSw = switchEl(cfg.on, (v) => {
      if (v) openMini();
      else closeMini();
    });
    onRow.appendChild(onSw.el);
    body.appendChild(onRow);

    // 歌词开关（和小窗里那颗按钮同一份状态）
    const lyrRow = U.el('div', { class: 'modal__row' });
    const lyrLeft = U.el('div');
    lyrLeft.appendChild(U.el('div', { text: '显示歌词' }));
    lyrLeft.appendChild(U.el('small', { text: '显示当前一行和下一行，窗口会自动加高' }));
    lyrRow.appendChild(lyrLeft);
    const lyrSw = switchEl(cfg.lyrics, (v) => {
      setMiniLyrics(v);
      // 让小窗上的那颗按钮也点亮，别两边对不上
      pushMini(true);
    });
    lyrRow.appendChild(lyrSw.el);
    body.appendChild(lyrRow);

    // 宽度
    const sizeRow = U.el('div', { class: 'modal__row modal__row--stack' });
    const sizeHead = U.el('div', { class: 'set-head' });
    sizeHead.appendChild(U.el('div', { text: '宽度' }));
    const sizeVal = U.el('small', { class: 'num', text: `${cfg.w} px` });
    sizeHead.appendChild(sizeVal);
    sizeRow.appendChild(sizeHead);
    const range = U.el('input', {
      type: 'range',
      class: 'slider',
      min: '240',
      max: '560',
      step: '10',
      value: String(cfg.w),
    });
    sizeRow.appendChild(range);
    body.appendChild(sizeRow);

    paintRange(range);
    range.addEventListener('input', () => {
      const w = parseInt(range.value, 10);
      sizeVal.textContent = `${w} px`;
      paintRange(range);
      saveMini({ w });
      if (miniState.open && api && api.mini) api.mini.sync({ w });
    });

    // 置顶
    // 背景不透明度：这一档只管卡片那层底板，文字始终清晰，调到 0 就只剩字浮在桌面上
    const bgRow = U.el('div', { class: 'modal__row modal__row--stack' });
    const bgHead = U.el('div', { class: 'set-head' });
    bgHead.appendChild(U.el('div', { text: '背景' }));
    const bgVal = U.el('small', { class: 'num', text: `${Math.round(cfg.bg * 100)}%` });
    bgHead.appendChild(bgVal);
    bgRow.appendChild(bgHead);
    const bgRange = U.el('input', {
      type: 'range',
      class: 'slider',
      min: '0',
      max: '100',
      step: '1',
      value: String(Math.round(cfg.bg * 100)),
    });
    bgRow.appendChild(bgRange);
    body.appendChild(bgRow);

    paintRange(bgRange);
    bgRange.addEventListener('input', () => {
      const v = parseInt(bgRange.value, 10);
      bgVal.textContent = v === 0 ? '0%（只剩文字）' : `${v}%`;
      paintRange(bgRange);
      saveMini({ bg: v / 100 });
      pushMini(true); // 背景由渲染层画，走状态推送
    });

    // 不透明度（0-100 满量程，数值和滑块位置一一对应）
    const OP_MIN = 12; // 和主进程 MIN_OPACITY 一致：再低窗口就看不见了
    const opRow = U.el('div', { class: 'modal__row modal__row--stack' });
    const opHead = U.el('div', { class: 'set-head' });
    opHead.appendChild(U.el('div', { text: '窗口不透明度' }));
    const opPct = (v) => Math.max(OP_MIN, v);
    const opText = (v) => (v < OP_MIN ? `${v}% → 实际 ${OP_MIN}%` : `${v}%`);
    const opVal = U.el('small', { class: 'num', text: opText(Math.round(cfg.opacity * 100)) });
    opHead.appendChild(opVal);
    opRow.appendChild(opHead);
    const opRange = U.el('input', {
      type: 'range',
      class: 'slider',
      min: '0',
      max: '100',
      step: '1',
      value: String(Math.round(cfg.opacity * 100)),
    });
    opRow.appendChild(opRange);
    body.appendChild(opRow);

    paintRange(opRange);
    opRange.addEventListener('input', () => {
      const v = parseInt(opRange.value, 10);
      opVal.textContent = opText(v);
      paintRange(opRange);
      saveMini({ opacity: opPct(v) / 100 });
      if (miniState.open && api && api.mini) api.mini.sync({ opacity: opPct(v) / 100 });
    });

    // 置顶
    const topRow = U.el('div', { class: 'modal__row' });
    const topLeft = U.el('div');
    topLeft.appendChild(U.el('div', { text: '始终置顶' }));
    topLeft.appendChild(U.el('small', { text: '关掉后可以被其他窗口盖住' }));
    topRow.appendChild(topLeft);
    const topSw = switchEl(cfg.alwaysOnTop, (v) => {
      saveMini({ alwaysOnTop: v });
      if (miniState.open && api && api.mini) api.mini.sync({ alwaysOnTop: v });
    });
    topRow.appendChild(topSw.el);
    body.appendChild(topRow);

    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '背景调到 0% 就只剩文字和封面浮在桌面上。拖动小窗可以移动位置，双击收起；播放条上的小窗图标也能随时开关。',
      })
    );

    /* ---------------- 歌词页 / 首页 背景 ---------------- */
    body.appendChild(U.el('div', { class: 'set-sec__title', text: '歌词页' }));
    body.appendChild(
      bgPickerRow('背景', null, () => MU.state.lyricBg, (c) => MU.lyricsView.setBg(c))
    );

    body.appendChild(U.el('div', { class: 'set-sec__title', text: '首页' }));
    body.appendChild(
      bgPickerRow('背景', null, () => MU.state.homeBg, (c) => setHomeBg(c))
    );
    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '背景库是「导入」式的：图片和视频壁纸复制一份进 Muonium，原文件动都不影响；3D 场景包（scene.pkg）只有壁纸引擎自己能画，导入时会标出来，可以在壁纸引擎里录成 mp4 再导。',
      })
    );

    const foot = U.el('div', { class: 'modal__foot' });
    const ok = U.el('button', { class: 'btn btn--primary', text: '完成' });
    ok.addEventListener('click', () => MU.bus.emit('ui:modalClose'));
    foot.appendChild(ok);
    body.appendChild(foot);

    MU.bus.emit('ui:modal', { content: body });
  }

  function bindMini() {
    const btn = $('#pb-mini');
    if (btn) btn.addEventListener('click', toggleMini);

    const setBtn = $('#btn-settings');
    if (setBtn) setBtn.addEventListener('click', openSettings);

    if (!api || !api.mini) {
      syncMiniButton();
      return;
    }

    // 悬浮窗上的控制：转发回主窗口执行，两个窗口永远只有一份播放状态
    api.mini.onCmd((cmd) => {
      if (!cmd) return;
      if (cmd === 'prev') MU.player.prev();
      else if (cmd === 'next') MU.player.next();
      else if (cmd === 'toggle') MU.player.toggle();
      else if (typeof cmd === 'object') {
        if (cmd.type === 'seek' && typeof cmd.ratio === 'number') MU.player.seekRatio(cmd.ratio);
        else if (cmd.type === 'hello') pushMini(true);
        else if (cmd.type === 'toggleLyrics') setMiniLyrics(!miniConfig().lyrics);
      }
    });

    api.mini.onMoved(({ x, y }) => saveMini({ x, y }));

    api.mini.onClosed(() => {
      miniState.open = false;
      saveMini({ on: false });
      syncMiniButton();
    });

    // 上次是开着的话，启动时自动恢复
    if (miniConfig().on) {
      setTimeout(() => openMini(), 1000);
    }
    syncMiniButton();
  }

  function bindPlaybar() {
    $('#pb-play').addEventListener('click', () => MU.player.toggle());
    $('#pb-prev').addEventListener('click', () => MU.player.prev());
    $('#pb-next').addEventListener('click', () => MU.player.next());
    $('#pb-mode').addEventListener('click', () => {
      MU.player.cycleMode();
      syncModeButton();
    });
    $('#pb-mute').addEventListener('click', () => MU.player.toggleMute());
    $('#pb-lyrics').addEventListener('click', () => MU.lyricsView.toggle());
    $('#pb-cover').addEventListener('click', () => MU.lyricsView.openLyrics ? MU.lyricsView.openLyrics() : MU.lyricsView.openStage());

    $('#pb-like').addEventListener('click', () => {
      const cur = MU.player.current;
      if (!cur) return;
      const liked = MU.library.toggleLike(cur);
      syncLikeButton(liked);
    });

    const vol = $('#pb-vol');
    vol.addEventListener('input', () => {
      const v = parseInt(vol.value, 10) / 100;
      MU.player.setVolume(v);
      syncPlaybarVolume();
    });

    // progress drag
    const track = $('#pb-track');
    let dragging = false;
    const seekFromEvent = (e) => {
      const rect = track.getBoundingClientRect();
      const r = U.clamp((e.clientX - rect.left) / rect.width, 0, 1);
      setProgressVisual(r);
      return r;
    };
    track.addEventListener('pointerdown', (e) => {
      dragging = true;
      track.setPointerCapture(e.pointerId);
      seekFromEvent(e);
    });
    track.addEventListener('pointermove', (e) => {
      if (dragging) seekFromEvent(e);
    });
    track.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      const r = seekFromEvent(e);
      MU.player.seekRatio(r);
    });
    track.addEventListener('pointercancel', () => {
      dragging = false;
    });

    // queue drawer
    $('#pb-queue').addEventListener('click', toggleQueue);
    $('#queue-close').addEventListener('click', () => closeQueue());

    MU.bus.on('player:track', (t) => {
      syncNowPlaying(t);
      renderQueue();
      MU.views.syncCurrentRows();
      pushMini(true);      if (t && MU.state.accentMode !== 'fixed') {
        MU.theme.fromUrl(MU.tags.coverUrl(t), t.id + ':' + document.documentElement.dataset.theme);
      }
      if (t) {
        // lazily resolve duration
        resolveDuration(t);
      }
    });
    MU.bus.on('player:time', ({ current, duration }) => {
      const cur = $('#pb-cur');
      const dur = $('#pb-dur');
      if (cur) cur.textContent = U.fmtTime(current);
      if (dur) dur.textContent = U.fmtTime(duration);
      if (duration > 0 && !dragging) {
        setProgressVisual(current / duration);
      }
      pushMini(false);
    });
    MU.bus.on('player:playstate', (playing) => {
      document.body.classList.toggle('is-playing', playing);
      pushMini(true);
    });
    // 歌词取回来之后要补一次，否则小窗一直停在「暂无歌词」
    MU.bus.on('player:lyric', () => pushMini(true));
    MU.bus.on('player:queue', () => {
      renderQueue();
    });
    MU.bus.on('player:volume', () => syncPlaybarVolume());
    MU.bus.on('player:error', () => {
      MU.island.notify('这首播放不了，已跳过', 'error');
    });
    MU.bus.on('player:buffering', (on) => {
      if (on) MU.island.notify('正在缓冲…', 'info');
    });
    MU.bus.on('library:like', ({ id, liked }) => {
      if (MU.player.current && MU.player.current.id === id) syncLikeButton(liked);
    });
    // 取流完成后才有真实音质，这时把播放条的徽标补上
    MU.bus.on('player:quality', (t) => {
      if (t && MU.player.current && t.id === MU.player.current.id) syncNowPlaying(t);
    });
  }

  function setProgressVisual(r) {
    const fill = $('#pb-fill');
    if (fill) fill.style.width = (r * 100).toFixed(2) + '%';
  }

  function syncNowPlaying(t) {
    const title = $('#pb-title');
    const artist = $('#pb-artist');
    const img = $('#pb-cover-img');
    const badge = $('#pb-quality');
    if (!t) {
      title.textContent = '没有正在播放的歌曲';
      artist.textContent = '添加一个音乐文件夹开始';
      img.removeAttribute('src');
      if (badge) badge.hidden = true;
      syncLikeButton(false);
      return;
    }
    title.textContent = t.title || t.name;
    artist.textContent = [t.artist, t.album].filter(Boolean).join(' · ') || '未知歌手';
    img.src = U.artUrl(t);
    if (badge) {
      const q = U.qualityOf(t);
      if (q) {
        badge.textContent = q.text;
        badge.dataset.kind = q.kind;
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    }
    syncLikeButton(MU.library.isLiked(t.id));
  }

  function syncLikeButton(liked) {
    const btn = $('#pb-like');
    if (!btn) return;
    btn.replaceChildren(U.icon(liked ? 'heart-fill' : 'heart'));
    btn.classList.toggle('is-liked', liked);
    btn.classList.toggle('is-active', liked);
  }

  function syncPlaybarVolume() {
    const vol = $('#pb-vol');
    if (vol) vol.value = String(Math.round(MU.player.volume * 100));
    const mute = $('#pb-mute');
    if (mute) mute.replaceChildren(U.icon(MU.player.muted || MU.player.volume === 0 ? 'volume-mute' : 'volume'));
    const slider = $('#pb-vol');
    if (slider) {
      const v = MU.player.muted ? 0 : MU.player.volume;
      const pct = Math.round(v * 100);
      slider.style.background = `linear-gradient(90deg, var(--tx-2) ${pct}%, rgba(255,255,255,0.14) ${pct}%)`;
    }
    // 进度条填充色交给样式表（accent 渐变），这里再写一次内联色会把它盖掉
  }

  function syncModeButton() {
    const btn = $('#pb-mode');
    if (!btn) return;
    const map = { sequential: 'repeat', 'repeat-all': 'repeat', 'repeat-one': 'repeat-one', shuffle: 'shuffle' };
    btn.replaceChildren(U.icon(map[MU.player.mode] || 'repeat'));
    btn.classList.toggle('is-active', MU.player.mode !== 'sequential');
    btn.title = { sequential: '顺序播放', 'repeat-all': '列表循环', 'repeat-one': '单曲循环', shuffle: '随机播放' }[MU.player.mode];
  }

  function resolveDuration(track) {
    if (track.duration) return;
    const probe = new Audio();
    probe.preload = 'metadata';
    probe.src = track.url;
    const done = () => {
      if (isFinite(probe.duration) && probe.duration > 0) {
        track.duration = probe.duration;
        const cell = document.querySelector(`tr[data-id="${track.id}"] .song__dur`);
        if (cell) cell.textContent = U.fmtTime(track.duration);
        if (MU.player.current && MU.player.current.id === track.id) {
          MU.bus.emit('player:duration', track.duration);
        }
      }
      probe.removeAttribute('src');
    };
    probe.addEventListener('loadedmetadata', done, { once: true });
    probe.addEventListener('error', () => probe.removeAttribute('src'), { once: true });
  }

  /* ==================== queue drawer ==================== */
  function toggleQueue() {
    const q = $('#queue');
    if (q.classList.contains('is-open')) closeQueue();
    else {
      renderQueue();
      q.classList.add('is-open');
      $('#pb-queue').classList.add('is-active');
    }
  }
  function closeQueue() {
    $('#queue').classList.remove('is-open');
    $('#pb-queue').classList.remove('is-active');
  }

  function renderQueue() {
    const list = $('#queue-list');
    if (!list) return;
    const q = MU.player.queue || [];
    $('#queue-sub').textContent = `${q.length} 首` + (MU.player.index >= 0 ? ` · 正在播放第 ${MU.player.index + 1} 首` : '');
    if (!q.length) {
      list.replaceChildren(U.el('div', { class: 'empty', style: 'padding:40px 10px' }, [U.el('div', { class: 'empty__title', text: '队列是空的' })]));
      return;
    }
    const frag = document.createDocumentFragment();
    q.forEach((t, i) => {
      const row = U.el('button', { class: 'queue-row' });
      if (i === MU.player.index) row.classList.add('is-current');
      const art = U.el('div', { class: 'queue-row__art' });
      art.appendChild(U.el('img', { src: U.artUrl(t), alt: '' }));
      row.appendChild(art);
      const text = U.el('div', { class: 'queue-row__text' });
      text.appendChild(U.el('div', { class: 'queue-row__title truncate', text: t.title || t.name }));
      text.appendChild(U.el('div', { class: 'queue-row__sub truncate', text: t.artist || '未知歌手' }));
      row.appendChild(text);
      row.appendChild(U.el('span', { class: 'queue-row__dur', text: t.duration ? U.fmtTime(t.duration) : '' }));
      row.addEventListener('click', () => MU.player.playAt(i));
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        MU.bus.emit('ui:contextmenu', {
          x: e.clientX,
          y: e.clientY,
          items: [
            { icon: 'play', label: '播放这首', fn: () => MU.player.playAt(i) },
            { icon: 'close', label: '从队列移除', fn: () => MU.player.removeAt(i) },
          ],
        });
      });
      frag.appendChild(row);
    });
    list.replaceChildren(frag);
    const cur = list.querySelector('.is-current');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }

  /* ==================== library events ==================== */
  function bindLibraryEvents() {
    const picker = $('#file-picker');
    if (picker) {
      picker.addEventListener('change', async () => {
        if (!picker.files || !picker.files.length) return;
        MU.island.notify('正在读取文件…', 'info');
        const res = await MU.library.importFromInput(picker.files);
        if (res.added === 0) MU.island.notify('没有发现新的音频文件', 'info');
        render();
      });
    }
  }

  /* ==================== drag & drop ==================== */
  function bindDrop() {
    let overlay = null;
    const show = () => {
      if (overlay) return;
      overlay = U.el('div', { class: 'dropveil' });
      overlay.appendChild(U.el('div', { class: 'dropveil__card' }, [U.icon('folder'), U.el('div', { class: 'dropveil__title', text: '松手导入' }), U.el('div', { class: 'dropveil__sub', text: '支持整个文件夹，mp3 / flac / m4a / wav / ogg' })]));
      document.body.appendChild(overlay);
    };
    const hide = () => {
      if (overlay) overlay.remove();
      overlay = null;
    };
    let depth = 0;
    document.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      depth++;
      show();
    });
    document.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) hide();
    });
    document.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    document.addEventListener('drop', async (e) => {
      e.preventDefault();
      depth = 0;
      hide();
      const items = e.dataTransfer && e.dataTransfer.items;
      if (!items) return;
      MU.island.notify('正在导入…', 'info');
      const res = await MU.library.importDropped(items);
      if (res.added === 0) MU.island.notify('没有发现新的音频文件', 'info');
      render();
    });
  }

  /* ==================== context menu ==================== */
  function bindContextMenu() {
    const menu = $('#ctxmenu');
    const close = () => {
      menu.classList.remove('is-open');
      setTimeout(() => {
        if (!menu.classList.contains('is-open')) menu.hidden = true;
      }, 180);
    };
    MU.bus.on('ui:contextmenu', ({ x, y, items }) => {
      menu.replaceChildren();
      for (const it of items) {
        if (it.sep) {
          menu.appendChild(U.el('hr'));
          continue;
        }
        const b = U.el('button', {}, [U.icon(it.icon), U.el('span', { text: it.label })]);
        b.addEventListener('click', () => {
          close();
          it.fn();
        });
        menu.appendChild(b);
      }
      menu.hidden = false;
      const rect = menu.getBoundingClientRect();
      const px = Math.min(x, window.innerWidth - rect.width - 12);
      const py = Math.min(y, window.innerHeight - rect.height - 12);
      menu.style.left = px + 'px';
      menu.style.top = py + 'px';
      requestAnimationFrame(() => menu.classList.add('is-open'));
    });
    document.addEventListener('click', close);
    document.addEventListener('contextmenu', (e) => {
      if (!e.target.closest('.song') && !e.target.closest('.queue-row') && !e.target.closest('.folder-row')) {
        // let native/empty menu be suppressed
        if (e.target.closest('#stage') || e.target.closest('.rail')) e.preventDefault();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
    });
  }

  /* ==================== modal ==================== */
  function bindModal() {
    const scrim = $('#scrim');
    scrim.addEventListener('click', closeModal);
    MU.bus.on('ui:modal', ({ content, onMount }) => openModal(content, onMount));
    MU.bus.on('ui:modalClose', closeModal);
  }

  function openModal(content, onMount) {
    const modal = $('#modal');
    const body = $('#modal-body');
    body.replaceChildren(content);
    modal.hidden = false;
    $('#scrim').classList.add('is-open');
    requestAnimationFrame(() => modal.classList.add('is-open'));
    if (onMount) onMount(body);
  }

  function closeModal() {
    const modal = $('#modal');
    modal.classList.remove('is-open');
    $('#scrim').classList.remove('is-open');
    setTimeout(() => {
      if (!modal.classList.contains('is-open')) modal.hidden = true;
    }, 260);
  }

  /* ==================== progress banner ==================== */
  function showProgress() {
    if ($('#scan-banner')) return;
    const b = U.el('div', { class: 'scan-banner glass', id: 'scan-banner' });
    b.appendChild(U.el('span', { class: 'scan-banner__text', text: '正在读取元数据…' }));
    const bar = U.el('div', { class: 'scan-banner__track' });
    const fill = U.el('i', { id: 'scan-fill' });
    bar.appendChild(fill);
    b.appendChild(bar);
    document.body.appendChild(b);
  }
  function updateProgress(done, total) {
    const fill = $('#scan-fill');
    const text = document.querySelector('.scan-banner__text');
    if (fill) fill.style.width = total ? (done / total) * 100 + '%' : '0%';
    if (text) text.textContent = `正在读取元数据 ${done}/${total}`;
  }
  function hideProgress() {
    const b = $('#scan-banner');
    if (b) {
      b.classList.add('is-done');
      setTimeout(() => b.remove(), 500);
    }
  }

  /* ==================== keyboard ==================== */
  function bindKeyboard() {
    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        MU.island.openSearch();
        return;
      }
      if (e.key === 'Escape') {
        if (MU.lyricsView.open) MU.lyricsView.close();
        else if ($('#queue').classList.contains('is-open')) closeQueue();
        else if (MU.island.state === 'search') MU.island.closeSearch();
        else if (!$('#modal').hidden) closeModal();
        // 弹层都关完了还有全屏，就退出全屏（不然标题栏没了，人容易以为卡死）
        else if (document.body.classList.contains('is-fullscreen')) setFullscreen(false);
        return;
      }
      if (typing) return;

      if (e.key === 'F11') {
        e.preventDefault();
        toggleFullscreen();
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        MU.player.toggle();
      } else if (e.key === 'ArrowRight' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        MU.player.next();
      } else if (e.key === 'ArrowLeft' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        MU.player.prev();
      } else if (e.key === 'ArrowRight') {
        MU.player.seek(MU.player.audio.currentTime + 5);
      } else if (e.key === 'ArrowLeft') {
        MU.player.seek(MU.player.audio.currentTime - 5);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        MU.player.setVolume(MU.player.volume + 0.05);
        MU.island.notify('音量 ' + Math.round(MU.player.volume * 100) + '%', 'volume', MU.player.volume);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        MU.player.setVolume(MU.player.volume - 0.05);
        MU.island.notify('音量 ' + Math.round(MU.player.volume * 100) + '%', 'volume', MU.player.volume);
      } else if (e.key.toLowerCase() === 'l' && !e.ctrlKey && !e.metaKey) {
        MU.lyricsView.toggle();
      } else if (e.key.toLowerCase() === 'm') {
        MU.player.toggleMute();
      }
    });
  }

  /* ==================== go ==================== */
  // 滚动条静止时几乎透明，滚动中才显形。捕获阶段监听，任何滚动容器都管得到
  function bindScrollbarHint() {
    let timer = 0;
    const root = document.documentElement;
    document.addEventListener(
      'scroll',
      () => {
        if (!root.classList.contains('is-scrolling')) root.classList.add('is-scrolling');
        clearTimeout(timer);
        timer = setTimeout(() => root.classList.remove('is-scrolling'), 520);
      },
      true
    );
  }

  MU.mini = {
    open: openMini,
    close: closeMini,
    toggle: toggleMini,
    settings: openSettings,
    state: miniState,
    push: pushMini,
    payload: miniPayload, // 调试/测试用：看当前会推给悬浮窗什么
    lyrics: setMiniLyrics,
  };

  // 歌词页顶部那枚键要能切全屏，把能力露出去（主界面标题栏用同一套逻辑）
  MU.fullscreen = {
    toggle: toggleFullscreen,
    isOn: () => document.body.classList.contains('is-fullscreen'),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
