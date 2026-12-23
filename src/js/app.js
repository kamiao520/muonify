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
    if (MU.fest) MU.fest.init();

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
    bindDesktopLyric();
    bindSleepTimer();
    bindAppShell();
    bindDownloads();
    bindRail();
    bindScrollbarHint();
    bindVisibilityMode();
    bindLibraryEvents();
    bindKeyboard();
    bindDrop();
    bindContextMenu();
    bindModal();

    /* 音源：先把插件列表读进来，activeId() 才知道「当前是哪一家」。
       顺序反过来会把用户选好的音源当成已卸载插件清掉——之前登录网易云后
       侧栏还挂着酷狗，就是这个原因。 */
    if (MU.sources && MU.sources.available()) {
      MU.sources.init(false).then(() => {
        MU.sources.activeId();
        renderAccount();
      });
    } else {
      renderAccount();
    }

    // 切换/登录音源：账号卡、当前页、喜欢缓存全部跟着换
    MU.bus.on('source:active', () => {
      if (MU.sources) MU.sources.invalidateLiked();
      renderAccount();
      if (app.ready) render();
    });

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

    /* 即使没有本地文件夹也要恢复上次那首：在线曲目的续播位置同样存在
       state.positions 里，之前卡在「有 folders」这个条件上，只听在线歌就
       永远走不到 restoreLastTrack。 */
    if (api && api.isElectron) {
      MU.library.restore().then(() => {
        render();
        restoreLastTrack();
      });
    } else {
      MU.island.notify('Muonify 已就绪', 'info');
    }

    app.ready = true;
  }

  function restoreLastTrack() {
    const id = MU.state.lastTrack;
    /* 进度只对「上次那首」有效：旧版本给每首都存过位置，重启后听了别的歌
       再点回来还会接着旧位置播。这里只留下 lastTrack，其余一律作废。 */
    if (MU.state.positions) {
      for (const k of Object.keys(MU.state.positions)) {
        if (!id || k !== id) delete MU.state.positions[k];
      }
    }
    if (!id) return;
    const track = MU.library.findTrack(id);
    if (!track) return;
    // stage it without autoplay
    MU.player.current = track;
    // 在线曲目要现取流，这里只恢复信息；播放时 play() 会补一次 load
    if (!track.isRemote) {
      MU.player.audio.src = track.url;
      MU.player._loadedId = track.id;
    }
    /* 队列也要一并还原：只恢复 current 的话，这首放完 next() 会因为队列为空
       直接停住，表现就是「重启后听完不跳下一首」。只存 id，用 findTrack 还原。 */
    const rawQueue = Array.isArray(MU.state.queue) ? MU.state.queue : [];
    const ids = rawQueue.map((x) => (typeof x === 'string' ? x : x && x.id)).filter(Boolean);
    let queue = ids.map((qid) => MU.library.findTrack(qid)).filter(Boolean);
    // 老版本没存过队列：用最近播放兜底，免得升级后的第一次仍然听完就停
    if (!queue.length && typeof MU.library.recentTracks === 'function') queue = MU.library.recentTracks();
    if (queue.length) {
      let at = queue.findIndex((t) => t && t.id === track.id);
      if (at < 0) {
        queue.unshift(track);
        at = 0;
      }
      MU.player.setQueue(queue, at);
    }
    MU.bus.emit('player:track', track);
    const pos = MU.state.positions && MU.state.positions[id];
    const dur = Number(track.duration) || 0;
    // 停在结尾的不算进度，否则恢复出来一按播放就跳下一首；听过一会儿就恢复
    if (pos > 0.5 && (!dur || pos < dur - 4)) {
      MU.player._pendingSeek = pos;
      /* 还没 load 音频时不会走 player:time，底部进度条会停在 0:00。
         单独发一个 restore 事件，只让播放条把上次的位置画出来。 */
      MU.bus.emit('player:restore', { current: pos, duration: dur || Number(track.duration) || 0 });
    }
  }

  /* 最小化 / 隐藏时降级：挂上 is-background，把 17 处 backdrop-filter 和循环动画
     停掉（主进程同时会把 backgroundThrottling 打开，Chromium 才肯回收合成层）。
     这里不清封面 blob 缓存 —— 正在显示的 <img> 引用的 URL 一旦 revoke 就裂图，
     而 240 张的缓存有上限，不值得冒这个险。 */
  function bindVisibilityMode() {
    const setMode = (live) => {
      document.body.classList.toggle('is-background', !live);
      // 窗口藏起来后视频没必要继续解码；回到前台按当前播放状态恢复
      if (MU.lyricsView && MU.lyricsView.open) {
        MU.lyricsView.setBgVideo(!!(live && MU.player && MU.player.playing));
      }
      // 全局背景视频同理：最小化/隐藏时暂停，回前台再放
      syncAppBg();
      if (!live && MU.tags && MU.tags.dropCoverCache) {
        /* 只放掉当前 DOM 不再引用的封面：正在显示的 blob <img> 一旦 revoke 就裂图。
           历史上浏览过的列表留下的缓存条目大多已经不在 DOM 里，可以安全释放。 */
        const keep = new Set();
        for (const img of document.images) {
          const src = img.getAttribute('src') || '';
          if (src.startsWith('blob:')) {
            keep.add(src);
            keep.add(img.src);
          }
        }
        MU.tags.dropCoverCache(keep);
      }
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

    $('#btn-theme').addEventListener('click', (ev) => {
      const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      const r = ev.currentTarget.getBoundingClientRect();
      MU.bus.emit('ui:theme', next, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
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
    MU.bus.on('ui:openAlbum', (a) => navigate({ view: 'album', params: { album: a } }));
    // 鼠标侧键 / Alt+← 也能返回：桌面播放器该有的手感
    window.addEventListener('mouseup', (e) => {
      if (e.button === 3) {
        e.preventDefault();
        goBack();
      }
    });
    window.addEventListener('keydown', (e) => {
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        goBack();
      }
    });
    MU.bus.on('ui:addFolder', addFolder);
    MU.bus.on('ui:search', (q) => {
      app.query = q;
      if (app.view !== 'library') app.view = 'library';
      render(true);
    });
    MU.bus.on('ui:theme', (t, origin) => {
      if (document.documentElement.dataset.theme === t) return;
      // 视频背景在快照里可能截到黑帧，直接走硬切
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const hasVideo = !!document.querySelector('#stage-bg video');
      if (reduce || hasVideo || typeof document.startViewTransition !== 'function') {
        applyTheme(t);
        return;
      }
      /* 从点击位置向外圆形揭示：半径取到最远角，时长随距离增长。
         大屏上不会「唰」一下太快，按钮旁边也不会拖沓。 */
      const pt = origin && isFinite(origin.x) ? origin : { x: window.innerWidth / 2, y: 56 };
      const r = Math.ceil(
        Math.hypot(Math.max(pt.x, window.innerWidth - pt.x), Math.max(pt.y, window.innerHeight - pt.y))
      );
      const dur = Math.round(Math.min(680, Math.max(380, r * 0.55)));
      const root = document.documentElement;
      root.style.setProperty('--vt-x', pt.x + 'px');
      root.style.setProperty('--vt-y', pt.y + 'px');
      root.style.setProperty('--vt-r', r + 'px');
      root.style.setProperty('--vt-dur', dur + 'ms');
      const vt = document.startViewTransition(() => applyTheme(t));
      if (vt && vt.finished && vt.finished.catch) vt.finished.catch(() => {});
    });

    function applyTheme(t) {
      document.documentElement.dataset.theme = t;
      // 节奏画布的颜色是运行时算的，切主题后要重取一次
      if (MU.rhythm && MU.rhythm.refreshTheme) MU.rhythm.refreshTheme();
      MU.store.set('theme', t, true);
      syncThemeButton();
      MU.island.notify(t === 'light' ? '已切换到浅色' : '已切换到深色', 'info');
      // repaint palette for the new mode（同步重算，别在揭示结束后再跳一次色）
      if (MU.theme && MU.theme.repaint) {
        MU.theme.repaint();
      } else {
        const cur = MU.player.current;
        if (cur) MU.theme.fromUrl(MU.tags.coverUrl(cur), cur.id + ':' + t);
      }
      // 主色已经按新主题重算，悬浮窗那份旧颜色得跟着换
      pushMini(true);
      pushDesktopLyric(true);
    }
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
    // 歌词页打开/关闭时，全局背景视频跟着暂停/恢复，避免两层视频一起解码
    MU.bus.on('ui:lyricsOpened', () => syncAppBg());
    MU.bus.on('ui:lyricsClosed', () => syncAppBg());
  }

  /* 详情页才需要「返回来处」：从首页点进榜单向回走，回到的是首页，不是在线歌单。 */
  const DETAIL_VIEWS = new Set(['onlineList', 'album', 'onlineLiked']);
  const navStack = [];
  let navSilent = false;

  /* ---------- 滚动位置 ----------
     .stage 带 scroll-behavior: smooth，直接赋值 scrollTop 也会变成一段
     从顶部落下来的动画；而首页的榜单/推荐是异步填的，返回瞬间高度不够，
     目标位置会被夹到顶部。所以这里：瞬时落位 + 短窗口内校正，用户一动
     手就立刻放弃，不抢滚动。 */
  let restoreToken = 0;

  function setStageTop(stage, top) {
    if (!stage) return;
    // .stage 是 scroll-behavior: smooth，普通赋值会变成动画；
    // behavior: 'instant' 能绕过 CSS 设置，直接落位
    try {
      stage.scrollTo({ top, behavior: 'instant' });
    } catch {
      const prev = stage.style.scrollBehavior;
      stage.style.scrollBehavior = 'auto';
      stage.scrollTop = top;
      stage.style.scrollBehavior = prev;
    }
  }

  function restoreStageTop(target) {
    const stage = $('#stage');
    if (!stage || !(target > 0)) return;
    const token = ++restoreToken;
    const delays = [0, 150, 350, 700, 1200, 2000];
    let i = 0;
    const stop = () => {
      window.removeEventListener('wheel', cancel, true);
      window.removeEventListener('touchstart', cancel, true);
      window.removeEventListener('mousedown', cancel, true);
      window.removeEventListener('keydown', cancel, true);
    };
    const cancel = () => {
      stop();
      if (restoreToken === token) restoreToken++;
    };
    const step = () => {
      if (restoreToken !== token) {
        stop();
        return;
      }
      // 不因为「这次到位了」就提前收手：首页的榜单/推荐会在几百毫秒内
      // 再次改变高度，位置还会被重新夹住，所以整个窗口内持续对齐
      setStageTop(stage, target);
      i++;
      if (i < delays.length) setTimeout(step, delays[i] - delays[i - 1]);
      else stop();
    };
    window.addEventListener('wheel', cancel, true);
    window.addEventListener('touchstart', cancel, true);
    window.addEventListener('mousedown', cancel, true);
    window.addEventListener('keydown', cancel, true);
    step();
  }

  function currentEntry() {
    const stage = $('#stage');
    return { view: app.view, onlineList: app.onlineList, album: app.album, scrollTop: stage ? stage.scrollTop : 0 };
  }

  function sameEntry(a, b) {
    if (!a || !b || a.view !== b.view) return false;
    if (a.view === 'onlineList') return (a.onlineList && a.onlineList.listId) === (b.onlineList && b.onlineList.listId);
    if (a.view === 'album') return (a.album && a.album.id) === (b.album && b.album.id);
    return true;
  }

  function navigate(view, params) {
    // bus.emit 只转发一个参数，带参数的跳转用 { view, params } 形式
    if (view && typeof view === 'object') {
      params = view.params;
      view = view.view;
    }

    // 记下「从哪来」：详情页入栈，点侧栏等于重新开始，栈清空
    if (!navSilent) {
      if (DETAIL_VIEWS.has(view)) {
        const from = currentEntry();
        const to = {
          view,
          onlineList: view === 'onlineList' ? params : null,
          album: view === 'album' && params ? params.album : null,
        };
        if (from.view && !sameEntry(from, to)) {
          navStack.push(from);
          if (navStack.length > 20) navStack.shift();
        }
      } else {
        navStack.length = 0;
      }
    }

    // 新的跳转会打断还没走完的滚动恢复
    restoreToken++;
    if (view === 'party') {
      app.view = 'party';
    } else {
      app.view = view;
    }
    app.album = view === 'album' && params && params.album ? params.album : null;
    app.onlineList = view === 'onlineList' && params ? params : null;
    // 歌单详情页仍让「在线歌单」这一项保持高亮；平台喜欢页归到「我喜欢的音乐」名下
    const railView = view === 'onlineList' ? 'online' : view === 'onlineLiked' ? 'liked' : view;
    for (const b of U.$$('.rail__item')) b.classList.toggle('is-active', b.dataset.view === railView);
    // 换页先清掉上一页的歌单上下文：随机播放不能还拿着上一页的歌
    if (MU.player && MU.player.clearPageContext) MU.player.clearPageContext();
    render();
    setStageTop($('#stage'), 0);
  }

  /** 返回上一页；没有历史就退回 fallback（详情页兜底回它所属的列表） */
  function goBack(fallbackView) {
    const entry = navStack.pop();
    if (!entry) {
      if (fallbackView) navigate(fallbackView);
      return;
    }
    navSilent = true;
    navigate(
      entry.view,
      entry.view === 'onlineList' ? entry.onlineList : entry.view === 'album' ? { album: entry.album } : undefined
    );
    navSilent = false;
    restoreStageTop(entry.scrollTop);
  }

  MU.nav = { back: goBack, canBack: () => navStack.length > 0 };

  /* ==================== render ==================== */
  function render(keepScroll) {
    const stage = $('#stage');
    if (!stage) return;
    document.body.dataset.view = app.view;
    const scrollTop = keepScroll ? stage.scrollTop : 0;

    if (app.view === 'home') MU.views.renderHome(stage);
    else if (app.view === 'library') MU.views.renderLibrary(stage, app.query);
    else if (app.view === 'liked') MU.views.renderLiked(stage);
    else if (app.view === 'recent') MU.views.renderRecent(stage);
    else if (app.view === 'stats') MU.statsView.render(stage);
    else if (app.view === 'playlists') MU.views.renderPlaylists(stage);
    else if (app.view === 'online') MU.views.renderSourcePlaylists(stage);
    else if (app.view === 'onlineList' && app.onlineList) MU.views.renderSourcePlaylist(stage, app.onlineList);
    else if (app.view === 'onlineLiked') MU.views.renderOnlineLiked(stage);
    else if (app.view === 'party') MU.views.renderParty(stage);
    else if (app.view === 'album' && app.album) MU.views.renderAlbum(stage, app.album);
    else MU.views.renderHome(stage);

    renderFolders();
    setStageTop(stage, scrollTop);
    // 新页面已经替换掉旧内容，这里把刚摘下来的表格从同步表里清掉
    if (MU.views.pruneTables) MU.views.pruneTables();
    MU.views.syncCurrentRows();
    syncAppBg();
  }

  /* ==================== 全局应用背景 ====================
     以前只给首页用；现在选中的图片/视频在首页、歌单、专辑、统计等
     所有主页面都生效。歌词页有自己的背景设置，打开时先把这层暂停。 */
  function syncAppBg() {
    const host = $('#stage-bg');
    if (!host) return;
    const cfg = MU.state.homeBg || { mode: 'cover', path: null };
    const path = MU.BgLayer.pathOf(cfg);
    const show = !!path;
    const live = !document.body.classList.contains('lyr-open') && !document.body.classList.contains('is-background');
    document.body.classList.toggle('has-app-bg', show);
    if (!path) {
      MU.BgLayer.play(host, false);
      return;
    }
    MU.BgLayer.apply(host, cfg);
    MU.BgLayer.play(host, show && live);
  }

  function setAppBg(cfg) {
    MU.state.homeBg = Object.assign({ mode: 'cover', path: null }, cfg || {});
    MU.store.set('homeBg', MU.state.homeBg, true);
    syncAppBg();
  }

  /** 侧栏底部的音源账号卡：未登录时也留一张，点进去就是登录面板 */
  async function renderAccount() {
    const box = $('#rail-account');
    if (!box || !MU.sources) return;
    let info = null;
    // 冷启动时插件刚 require 进来，第一次问账号有可能超时或拿到「未登录」；
    // 再补一次就行，不然侧栏会一直挂着「未登录」直到重开。
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        info = await MU.sources.account();
      } catch {}
      if (info && (info.nickname || info.userid) && !info.error) break;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
    }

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
      const srcName = (MU.sources && MU.sources.nameOf(MU.sources.activeId())) || '音源';
      text.appendChild(U.el('div', { class: 'rail__account-name truncate', text: srcName }));
      const why = info && info.error ? '未登录 · 点此扫码' : '未登录 · 点此登录';
      text.appendChild(U.el('div', { class: 'rail__account-sub truncate', text: why }));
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
    // 副标题第一段永远是音源名：切了音源能立刻看出来
    const pieces = [MU.sources.nameOf(info.sourceId || MU.sources.activeId())].filter(Boolean);
    if (info.isVip) pieces.push(info.vipLevel > 0 ? `SVIP ${info.vipLevel}` : 'VIP');
    else pieces.push('未开通会员');
    if (info.isVip && info.vipEndTime) pieces.push(`至 ${String(info.vipEndTime).slice(0, 10)}`);
    text.appendChild(U.el('div', { class: 'rail__account-sub truncate', text: pieces.join(' · ') }));
    box.appendChild(text);
    box.appendChild(U.icon('chevron-right'));

    box.title = [info.nickname, MU.sources.nameOf(info.sourceId), info.userid].filter(Boolean).join(' · ') + ' · 点击管理音源';
    box.onclick = openPanel;
  }

  /* 只有真的扫描到本地文件，才把「音乐库 / 专辑与歌手」亮出来。
     纯在线用户看到这两项会以为歌应该在里面，点进去又是空的。 */
  function syncRailLocal() {
    const nav = $('#rail-local');
    if (!nav) return;
    const n = (MU.library && MU.library.lib && MU.library.lib.tracks.length) || 0;
    nav.hidden = n === 0;
  }

  function renderFolders() {
    const nav = $('#rail-folders');
    if (!nav) return;
    syncRailLocal();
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
      // 锁定后整窗鼠标穿透，玩游戏时鼠标划过不挡视角
      locked: !!m.locked,
      // 解锁用的全局快捷键：Ctrl+Alt+M 常被占用，默认用 Shift+K
      lockHotkey: typeof m.lockHotkey === 'string' ? m.lockHotkey : 'Ctrl+Alt+Shift+K',
    };
  }

  function saveMini(patch) {
    MU.state.mini = Object.assign(miniConfig(), patch);
    MU.store.save();
    return MU.state.mini;
  }

  // 本地封面是 blob: URL，跨窗口用不了；转成 data URL 才能塞给悬浮窗。
  // 单张最大约 900KB，只留最近 8 张：开着悬浮窗连续切歌也不会一路涨。
  const miniCoverCache = new Map();
  const MINI_COVER_MAX = 8;

  function cacheMiniCover(id, dataUrl) {
    if (miniCoverCache.has(id)) miniCoverCache.delete(id);
    miniCoverCache.set(id, dataUrl);
    while (miniCoverCache.size > MINI_COVER_MAX) {
      miniCoverCache.delete(miniCoverCache.keys().next().value);
    }
  }

  function miniCover(track) {
    if (!track) return '';
    if (track.coverUrl && /^https?:/i.test(track.coverUrl)) return track.coverUrl;
    // 本地封面走磁盘缓存时只带路径：media 协议在悬浮窗里也能直接加载
    if (track.coverPath && api && api.mediaUrl) return api.mediaUrl(track.coverPath);
    const url = MU.tags.coverUrl(track);
    if (/^https?:/i.test(url)) return url;
    if (!track.cover || !track.cover.data) return '';
    const hit = miniCoverCache.get(track.id);
    if (hit) {
      cacheMiniCover(track.id, hit); // 提到队尾：常用封面不被淘汰
      return hit;
    }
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
        cacheMiniCover(track.id, dataUrl);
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
      // 悬浮窗是独立文档，拿不到主界面的 CSS 变量，主色得跟着状态一起送
      accent: (getComputedStyle(document.documentElement).getPropertyValue('--accent') || '').trim(),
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
    if (entry && entry.key === key) {
      // 命中也挪到队尾，常听的那几首不会被新歌顶掉
      lyricCache.delete(track.id);
      lyricCache.set(track.id, entry);
    } else {
      entry = { key, doc: MU.lyricParser.parse(raw) };
      lyricCache.set(track.id, entry);
      while (lyricCache.size > 60) lyricCache.delete(lyricCache.keys().next().value);
    }
    const doc = entry.doc;
    if (!doc.synced || !doc.lines.length) {
      const first = doc.lines[0];
      return first
        ? { cur: first.text || '', next: '', tr: showTr ? first.translation || '' : '' }
        : { cur: '', next: '', tr: '' };
    }
    const i = MU.lyricParser.activeIndex(doc.lines, pos);
    if (i < 0) return { cur: '', next: doc.lines[0].text || '', tr: '', progress: 0 };
    const cur = doc.lines[i] || {};
    const next = doc.lines[i + 1] || {};
    // 当前句唱到哪了：桌面歌词用它画逐字填充
    const end = Number(cur.end) || Number(next.time) || Number(cur.time) + 4;
    const span = Math.max(0.2, end - Number(cur.time || 0));
    const progress = Math.min(1, Math.max(0, (pos - Number(cur.time || 0)) / span));
    return { cur: cur.text || '', next: next.text || '', tr: showTr ? cur.translation || '' : '', progress };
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

  /** 锁定：整窗鼠标穿透真正由主进程切，这里只存状态并转给悬浮窗 */
  function setMiniLock(on) {
    saveMini({ locked: !!on });
    if (miniState.open && api && api.mini && api.mini.setLocked) api.mini.setLocked(!!on);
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

  /* ==================== 桌面歌词 ==================== */
  function lyricDeskCfg() {
    const d = MU.state.lyricDesk || {};
    return {
      on: !!d.on,
      x: Number.isFinite(d.x) ? d.x : null,
      y: Number.isFinite(d.y) ? d.y : null,
      fontSize: Math.min(56, Math.max(18, Math.round(Number(d.fontSize) || 30))),
      locked: !!d.locked,
      opacity: typeof d.opacity === 'number' ? d.opacity : 0.96,
    };
  }

  function saveLyricDesk(patch) {
    MU.state.lyricDesk = Object.assign(lyricDeskCfg(), patch);
    MU.store.save();
  }

  function lyricDeskAvailable() {
    return !!(api && api.lyricWindow);
  }

  async function openDesktopLyric(quiet) {
    if (!lyricDeskAvailable()) {
      MU.island.notify('桌面歌词需要桌面版', 'error');
      return false;
    }
    const cfg = lyricDeskCfg();
    const res = await api.lyricWindow.open(cfg);
    if (res && res.ok === false) {
      MU.island.notify('桌面歌词打不开：' + (res.error || '未知错误'), 'error');
      return false;
    }
    saveLyricDesk({ on: true });
    syncLyricDeskButton();
    pushDesktopLyric(true);
    if (!quiet) MU.island.notify('桌面歌词已开启', 'done');
    return true;
  }

  async function closeDesktopLyric(quiet) {
    if (!lyricDeskAvailable()) return;
    await api.lyricWindow.close();
    saveLyricDesk({ on: false });
    syncLyricDeskButton();
    if (!quiet) MU.island.notify('桌面歌词已关闭', 'info');
  }

  async function toggleDesktopLyric() {
    if (lyricDeskCfg().on) await closeDesktopLyric();
    else await openDesktopLyric();
  }

  function syncLyricDeskButton() {
    const btn = $('#pb-desktop');
    if (!btn) return;
    const on = lyricDeskCfg().on;
    btn.classList.toggle('is-active', on);
    btn.title = on ? '关闭桌面歌词' : '桌面歌词';
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function setLyricDeskLock(on) {
    saveLyricDesk({ locked: !!on });
    if (lyricDeskAvailable() && lyricDeskCfg().on) api.lyricWindow.sync({ locked: !!on });
  }

  function desktopLyricPayload() {
    const t = MU.player.current;
    const pos = MU.player.audio.currentTime || 0;
    const line = t ? miniLyricLine(t, pos) : null;
    return {
      track: t ? { id: t.id, title: t.title || t.name, artist: t.artist } : null,
      cur: line ? line.cur : '',
      next: line ? line.next : '',
      tr: line ? line.tr : '',
      progress: line && typeof line.progress === 'number' ? line.progress : 0,
      pending: !!(line && line.pending),
      playing: !!MU.player.playing,
      accent: (getComputedStyle(document.documentElement).getPropertyValue('--accent') || '').trim(),
    };
  }

  let deskPushTimer = 0;

  /** 120ms 节流：逐字填充要跟手，但没必要 60fps 跨窗口发文本 */
  function pushDesktopLyric(force) {
    if (!lyricDeskCfg().on || !lyricDeskAvailable()) return;
    if (force) {
      clearTimeout(deskPushTimer);
      deskPushTimer = 0;
      api.lyricWindow.push(desktopLyricPayload());
      return;
    }
    if (deskPushTimer) return;
    deskPushTimer = setTimeout(() => {
      deskPushTimer = 0;
      if (lyricDeskCfg().on) api.lyricWindow.push(desktopLyricPayload());
    }, 120);
  }

  function bindDesktopLyric() {
    const btn = $('#pb-desktop');
    if (btn) btn.addEventListener('click', toggleDesktopLyric);
    syncLyricDeskButton();

    if (!lyricDeskAvailable()) {
      // 浏览器里也能看到按钮，但点了只提示需要桌面版
      return;
    }

    api.lyricWindow.onCmd((cmd) => {
      if (!cmd) return;
      if (cmd === 'toggle') MU.player.toggle();
      else if (cmd === 'prev') MU.player.prev();
      else if (cmd === 'next') MU.player.next();
      else if (cmd === 'close') closeDesktopLyric();
      else if (typeof cmd === 'object') {
        if (cmd.type === 'hello') pushDesktopLyric(true);
        else if (cmd.type === 'lock') setLyricDeskLock(!!cmd.on);
        else if (cmd.type === 'font') {
          const next = Math.min(56, Math.max(18, lyricDeskCfg().fontSize + (Number(cmd.delta) || 0)));
          saveLyricDesk({ fontSize: next });
          api.lyricWindow.sync({ fontSize: next });
        }
      }
    });

    api.lyricWindow.onMoved(({ x, y }) => saveLyricDesk({ x, y }));

    api.lyricWindow.onClosed(() => {
      saveLyricDesk({ on: false });
      syncLyricDeskButton();
    });

    api.lyricWindow.onOpened(() => {
      const cfg = lyricDeskCfg();
      saveLyricDesk({ on: true });
      syncLyricDeskButton();
      // 托盘开的窗没带锁定/字号，这里补一次，和设置里的状态对齐
      api.lyricWindow.sync({ locked: cfg.locked, fontSize: cfg.fontSize, opacity: cfg.opacity });
      pushDesktopLyric(true);
    });

    api.lyricWindow.onLocked((on) => {
      saveLyricDesk({ locked: !!on });
      syncLyricDeskButton();
    });

    // 上次是开着的话，启动时自动恢复
    if (lyricDeskCfg().on) setTimeout(() => openDesktopLyric(true), 1100);
  }

  /* ==================== 睡眠定时 ==================== */
  function syncSleepButton() {
    const btn = $('#pb-sleep');
    if (!btn || !MU.sleep) return;
    const on = MU.sleep.active();
    btn.classList.toggle('is-active', on);
    const label = MU.sleep.label();
    btn.title = on ? '睡眠定时 · ' + label + '（点击修改）' : '睡眠定时';
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function openSleepMenu(anchor) {
    if (!MU.sleep || !anchor) return;
    const r = anchor.getBoundingClientRect();
    const items = [
      { icon: 'clock', label: '15 分钟后暂停', fn: () => MU.sleep.start(15) },
      { icon: 'clock', label: '30 分钟后暂停', fn: () => MU.sleep.start(30) },
      { icon: 'clock', label: '60 分钟后暂停', fn: () => MU.sleep.start(60) },
      { sep: true },
      { icon: 'note', label: '播完当前歌曲后暂停', fn: () => MU.sleep.untilTrackEnd() },
    ];
    if (MU.sleep.active()) {
      items.push({ sep: true }, { icon: 'close', label: '关闭定时', fn: () => MU.sleep.cancel() });
    }
    // 菜单向上弹：按钮在播放条上，往下会顶出窗口
    MU.bus.emit('ui:contextmenu', { x: r.left, y: Math.max(40, r.top - items.length * 38 - 16), items });
  }

  function bindSleepTimer() {
    const btn = $('#pb-sleep');
    if (btn) btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openSleepMenu(btn);
    });
    MU.bus.on('sleep:changed', syncSleepButton);
    syncSleepButton();
  }

  /* ==================== 托盘 / 窗口关闭行为 ==================== */
  function bindAppShell() {
    if (!api || !api.app) return;
    // 设置里开了「关闭时留在托盘」，要把这个选择同步给主进程
    api.app.setCloseToTray(!!MU.state.closeToTray).catch(() => {});
    // 上次开着的全局快捷键，启动时重新注册
    applyShortcuts(true);
    // Discord 状态也按上次保存的配置接上
    applyDiscord(true);
    applyScrobble();
    // 局域网遥控：上次开着就自动恢复；手机端命令转发到同一份播放状态
    applyRemote().then((r) => {
      if (r && r.ok && r.running) pushRemoteState(true);
    });
    if (api.remote) {
      api.remote.onCmd(({ cmd, value }) => {
        if (!cmd) return;
        if (cmd === 'toggle') MU.player.toggle();
        else if (cmd === 'prev') MU.player.prev();
        else if (cmd === 'next') MU.player.next();
        else if (cmd === 'seek') MU.player.seekRatio(U.clamp(Number(value) || 0, 0, 1));
        else if (cmd === 'volume') MU.player.setVolume(U.clamp(Number(value) || 0, 0, 1));
        pushRemoteState(true);
      });
    }
    // 托盘菜单里的播放控制：和悬浮窗一样转发到同一份播放状态
    api.app.onCmd((cmd) => {
      if (!cmd) return;
      if (cmd === 'toggle') MU.player.toggle();
      else if (cmd === 'prev') MU.player.prev();
      else if (cmd === 'next') MU.player.next();
    });
  }

  /* ==================== 全局快捷键 ==================== */
  const SHORTCUT_LABELS = { playPause: '播放/暂停', prev: '上一首', next: '下一首', showMain: '显示主窗口' };

  function shortcutCfg() {
    const d = MU.state.shortcuts || {};
    return {
      on: !!d.on,
      playPause: d.playPause || '',
      prev: d.prev || '',
      next: d.next || '',
      showMain: d.showMain || '',
    };
  }

  /** 把当前配置交给主进程重新注册；silent=true 时失败不打扰（启动时用） */
  function applyShortcuts(silent) {
    if (!api || !api.app || !api.app.setShortcuts) return Promise.resolve(null);
    return api.app
      .setShortcuts(shortcutCfg())
      .then((r) => {
        if (!silent && r && r.failed && r.failed.length) {
          MU.island.notify('快捷键被占用：' + r.failed.map((k) => SHORTCUT_LABELS[k] || k).join('、'), 'error');
        }
        return r;
      })
      .catch(() => null);
  }

  /* ==================== Discord Rich Presence ==================== */
  function discordCfg() {
    const d = MU.state.discord || {};
    return { on: !!d.on, clientId: String(d.clientId || '').trim() };
  }

  function applyDiscord(silent) {
    if (!api || !api.discord) return Promise.resolve(null);
    return api.discord
      .configure(discordCfg())
      .then((r) => {
        if (!silent && r && r.error) MU.island.notify('Discord：' + r.error, 'error');
        if (r && r.enabled && r.connected) pushDiscord();
        return r;
      })
      .catch(() => null);
  }

  /** 把当前曲目交给主进程写进 Discord 活动；暂停时去掉时间轴，避免继续走秒 */
  function pushDiscord() {
    if (!api || !api.discord) return;
    const cfg = discordCfg();
    if (!cfg.on) return;
    const t = MU.player && MU.player.current;
    if (!t) {
      api.discord.activity(null).catch(() => {});
      return;
    }
    const audio = MU.player && MU.player.audio;
    const pos = (audio && audio.currentTime) || 0;
    const dur = (audio && audio.duration) || Number(t.duration) || 0;
    const playing = !!(MU.player && MU.player.playing);
    const now = Date.now();
    const activity = {
      details: t.title || t.name || '未知歌曲',
      state: [t.artist, t.album].filter(Boolean).join(' · ') || '未知歌手',
      timestamps: playing && dur > 0 ? { start: Math.round(now - pos * 1000), end: Math.round(now + (dur - pos) * 1000) } : undefined,
    };
    api.discord.activity(activity).catch(() => {});
  }

  /* ==================== Last.fm / ListenBrainz ==================== */
  function scrobbleCfg() {
    const s = MU.state.scrobble || {};
    const lf = s.lastfm || {};
    const lb = s.listenbrainz || {};
    return {
      lastfm: {
        on: !!lf.on,
        apiKey: String(lf.apiKey || ''),
        apiSecret: String(lf.apiSecret || ''),
        sessionKey: String(lf.sessionKey || ''),
        username: String(lf.username || ''),
      },
      listenbrainz: { on: !!lb.on, token: String(lb.token || ''), username: String(lb.username || '') },
    };
  }

  function applyScrobble() {
    if (!api || !api.scrobble) return Promise.resolve(null);
    return api.scrobble.configure(scrobbleCfg()).catch(() => null);
  }

  /* 播放进度只在「自然前进」时累计：拖动进度条、异常跳秒都不算听过 */
  const sc = { track: null, startedAt: 0, played: 0, lastPos: 0, nowSent: false, committed: false };

  function scrobbleMeta(t) {
    const audio = MU.player && MU.player.audio;
    return {
      id: t.id,
      title: t.title || t.name || '',
      artist: t.artist || '',
      album: t.album || '',
      duration: Math.round((audio && audio.duration) || Number(t.duration) || 0),
    };
  }

  function scrobbleNow() {
    if (!api || !api.scrobble || !sc.track || sc.nowSent) return;
    const cfg = scrobbleCfg();
    if (!cfg.lastfm.on && !cfg.listenbrainz.on) return;
    sc.nowSent = true;
    api.scrobble.nowPlaying(sc.track).catch(() => {});
  }

  function scrobbleCommit() {
    if (!api || !api.scrobble || !sc.track || sc.committed || !sc.startedAt) return;
    const cfg = scrobbleCfg();
    if (!cfg.lastfm.on && !cfg.listenbrainz.on) return;
    const audio = MU.player && MU.player.audio;
    const dur = Math.round((audio && audio.duration) || sc.track.duration || 0);
    // Last.fm 规则：至少 30 秒，且听过一半或 4 分钟（取更小者）
    if (dur < 30) return;
    if (sc.played < Math.min(240, dur / 2)) return;
    sc.committed = true;
    api.scrobble.commit(Object.assign({}, sc.track, { duration: dur }), sc.startedAt).catch(() => {});
  }

  function scrobbleOnTrack(t) {
    scrobbleCommit();
    sc.track = t ? scrobbleMeta(t) : null;
    sc.startedAt = Date.now();
    sc.played = 0;
    sc.lastPos = (MU.player && MU.player.audio && MU.player.audio.currentTime) || 0;
    sc.nowSent = false;
    sc.committed = false;
    if (t && MU.player && MU.player.playing) scrobbleNow();
  }

  function scrobbleTick(current, playing) {
    if (!sc.track) return;
    const pos = Number(current) || 0;
    const delta = pos - sc.lastPos;
    if (playing && delta > 0 && delta < 2.5) sc.played += delta;
    sc.lastPos = pos;
    scrobbleCommit();
  }

  /* ==================== 跨设备遥控 ==================== */
  function remoteCfg() {
    const r = MU.state.remote || {};
    let token = String(r.token || '');
    if (!token) {
      token = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random())
        .replace(/-/g, '')
        .slice(0, 24);
      MU.state.remote = Object.assign({ on: false, port: 47800 }, r, { token });
      if (MU.store && MU.store.save) MU.store.save();
    }
    return { on: !!r.on, port: Number(r.port) || 47800, token };
  }

  function applyRemote() {
    if (!api || !api.remote) return Promise.resolve({ ok: false, error: '桌面版才有遥控' });
    const cfg = remoteCfg();
    if (!cfg.on) {
      return api.remote
        .stop()
        .then(() => ({ ok: true, running: false }))
        .catch(() => ({ ok: false, running: false }));
    }
    return api.remote.start(cfg).catch((err) => ({ ok: false, error: (err && err.message) || String(err) }));
  }

  let remoteLastPush = 0;
  function pushRemoteState(force) {
    if (!api || !api.remote) return;
    const cfg = remoteCfg();
    if (!cfg.on) return;
    const now = Date.now();
    if (!force && now - remoteLastPush < 900) return;
    remoteLastPush = now;
    const t = MU.player && MU.player.current;
    const audio = MU.player && MU.player.audio;
    let cover = '';
    if (t) {
      try {
        cover = (MU.sources && MU.sources.coverFor ? MU.sources.coverFor(t) : '') || MU.tags.coverUrl(t) || '';
      } catch {
        cover = '';
      }
    }
    const queue = ((MU.player && MU.player.queue) || []).map((x) => ({
      title: x.title || x.name || '',
      artist: x.artist || '',
    }));
    api.remote
      .pushState({
        playing: !!(MU.player && MU.player.playing),
        title: t ? t.title || t.name || '' : '',
        artist: t ? t.artist || '' : '',
        album: t ? t.album || '' : '',
        cover,
        position: (audio && audio.currentTime) || 0,
        duration: (audio && audio.duration) || Number(t && t.duration) || 0,
        volume: (MU.player && MU.player.volume) || 0,
        muted: !!(MU.player && MU.player.muted),
        queue,
        index: (MU.player && MU.player.index) || 0,
      })
      .catch(() => {});
  }

  /** 把按键事件拼成 Electron accelerator；必须带修饰键 */
  function accelFromEvent(e) {
    const mods = [];
    if (e.ctrlKey) mods.push('Ctrl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Super');
    if (!mods.length) return '';
    let key = '';
    if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
    else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
    else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.code)) key = e.code;
    else if (e.code === 'Space') key = 'Space';
    else if (e.code === 'ArrowLeft') key = 'Left';
    else if (e.code === 'ArrowRight') key = 'Right';
    else if (e.code === 'ArrowUp') key = 'Up';
    else if (e.code === 'ArrowDown') key = 'Down';
    else if (e.code === 'Enter') key = 'Enter';
    else if (e.code === 'Slash') key = '/';
    else if (e.code === 'Comma') key = ',';
    else if (e.code === 'Period') key = '.';
    else if (e.code === 'Semicolon') key = ';';
    else if (e.code === 'Quote') key = "'";
    else if (e.code === 'Backquote') key = '`';
    else if (e.code === 'Minus') key = '-';
    else if (e.code === 'Equal') key = '=';
    else if (e.code === 'BracketLeft') key = '[';
    else if (e.code === 'BracketRight') key = ']';
    else if (e.code === 'Backslash') key = '\\';
    if (!key) return '';
    return mods.concat(key).join('+');
  }

  /** 点一下按钮进入录制；Esc 取消，Backspace 清空 */
  function captureShortcut(btn, key) {
    if (btn.classList.contains('is-recording')) return;
    const old = btn.textContent;
    btn.classList.add('is-recording');
    btn.textContent = '按下组合键…';

    const finish = (text) => {
      document.removeEventListener('keydown', onKey, true);
      btn.classList.remove('is-recording');
      btn.textContent = text;
    };
    const onKey = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        finish(old);
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        MU.state.shortcuts = Object.assign(shortcutCfg(), { [key]: '' });
        MU.store.save();
        applyShortcuts();
        finish('未设置');
        return;
      }
      const accel = accelFromEvent(e);
      if (!accel) {
        btn.textContent = '需要 Ctrl / Alt / Win';
        return;
      }
      MU.state.shortcuts = Object.assign(shortcutCfg(), { [key]: accel });
      MU.store.save();
      applyShortcuts().then((r) => {
        if (r && r.failed && r.failed.indexOf(key) >= 0) {
          MU.island.notify((SHORTCUT_LABELS[key] || key) + ' 的快捷键被占用', 'error');
        }
      });
      finish(accel);
    };
    document.addEventListener('keydown', onKey, true);
  }

  /** 悬浮窗锁定/解锁快捷键：单独存一份，和游戏或其他软件撞了可以只换它 */
  function captureMiniHotkey(btn) {
    if (btn.classList.contains('is-recording')) return;
    const old = btn.textContent;
    btn.classList.add('is-recording');
    btn.textContent = '按下组合键…';

    const finish = (text) => {
      document.removeEventListener('keydown', onKey, true);
      btn.classList.remove('is-recording');
      btn.textContent = text;
    };
    const onKey = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        finish(old);
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        saveMini({ lockHotkey: '' });
        if (api && api.mini && api.mini.setLockHotkey) api.mini.setLockHotkey('').catch(() => {});
        finish('未设置');
        return;
      }
      const accel = accelFromEvent(e);
      if (!accel) {
        btn.textContent = '需要 Ctrl / Alt / Win';
        return;
      }
      saveMini({ lockHotkey: accel });
      if (api && api.mini && api.mini.setLockHotkey) {
        api.mini
          .setLockHotkey(accel)
          .then((r) => {
            if (!r || !r.registered) MU.island.notify('快捷键被占用：' + accel + '，锁上后只能从托盘解锁', 'error');
          })
          .catch(() => {});
      }
      finish(accel);
    };
    document.addEventListener('keydown', onKey, true);
  }

  const dlStates = new Map(); // jobId -> state（只用来判断状态跳变）

  function bindDownloads() {
    if (!api || !api.onMediaDownloads) return;
    api.onMediaDownloads((list) => {
      const arr = Array.isArray(list) ? list : [];
      for (const j of arr) {
        const before = dlStates.get(j.id);
        if (before !== j.state) {
          if (before && j.state === 'done') MU.island.notify('《' + j.title + '》已下载', 'done');
          else if (before && j.state === 'failed') {
            MU.island.notify('《' + j.title + '》下载失败：' + (j.error || '未知错误'), 'error');
          }
        }
        dlStates.set(j.id, j.state);
      }
      MU.bus.emit('media:downloads', arr);
    });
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
  /** 背景来源：跟随封面 / 背景库（导入式，见 bg-lib.js）
      hideNote=true 时不显示当前背景名/说明，只留标题和分段按钮 */
  function bgPickerRow(label, hint, getCfg, onChange, hideNote) {
    const row = U.el('div', { class: 'modal__row modal__row--stack' });
    const head = U.el('div', { class: 'set-head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { text: label }));
    if (hint) left.appendChild(U.el('small', { text: hint }));
    head.appendChild(left);

    // 标题和分段放在同一行，设置面板能短一截
    const seg = U.el('div', { class: 'seg seg--inline' });
    const note = hideNote ? null : U.el('small', { class: 'set-note' });

    const paint = () => {
      const cur = getCfg() || { mode: 'cover' };
      const isLib = (cur.mode || 'cover') !== 'cover';
      for (const b of seg.children) b.classList.toggle('is-active', (b.dataset.mode === 'lib') === isLib);
      if (!note) return;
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
    if (note) row.appendChild(note);
    paint();
    return row;
  }

  /* 「上次清理」只写个大概就够：用户想知道的是「最近清过没有」 */
  function relTime(ts) {
    if (!ts) return '从未清理';
    const d = Date.now() - Number(ts);
    if (!isFinite(d) || d < 0) return '刚刚';
    if (d < 60e3) return '刚刚';
    if (d < 3600e3) return Math.round(d / 60e3) + ' 分钟前';
    if (d < 86400e3) return Math.round(d / 3600e3) + ' 小时前';
    return Math.round(d / 86400e3) + ' 天前';
  }

  /** 设置页分类收纳：把已有的小节按主题装进可折叠分组
      节点是移动而不是重建，事件绑定全部保留。 */
  function groupSettings(body) {
    const groups = [
      { id: 'desktop', label: '桌面与窗口', hint: '悬浮窗、桌面歌词、字幕透明度与托盘' },
      { id: 'audio', label: '播放与音效', hint: '均衡器与全局快捷键' },
      { id: 'sources', label: '音源与连接', hint: '插件、音乐服务器、联动与遥控' },
      { id: 'lyrics', label: '歌词与背景', hint: '节奏画面、歌词背景与全局背景' },
      { id: 'fest', label: '节日外观', hint: '冬季 / 圣诞皮肤与节日动效' },
      { id: 'storage', label: '存储', hint: '缓存清理与离线歌曲' },
    ];
    const titleMap = {
      桌面悬浮窗: 'desktop',
      桌面: 'desktop',
      音效: 'audio',
      音源插件: 'sources',
      音乐服务器: 'sources',
      联动: 'sources',
      遥控: 'sources',
      歌词页: 'lyrics',
      季节外观: 'fest',
      存储: 'storage',
    };

    const sections = [];
    let cur = null;
    for (const node of Array.from(body.children)) {
      if (node.classList.contains('modal__title') || node.classList.contains('modal__foot')) continue;
      if (node.classList.contains('set-sec__title')) {
        cur = { title: node.textContent.trim(), nodes: [node] };
        sections.push(cur);
      } else if (cur) {
        cur.nodes.push(node);
      }
    }

    const saved = (MU.state && MU.state.settingsGroups) || {};
    const wrap = U.el('div', { class: 'set-groups' });

    for (const g of groups) {
      const secs = sections.filter((s) => titleMap[s.title] === g.id);
      if (!secs.length) continue;

      const box = U.el('div', { class: 'set-group' });
      const head = U.el('button', { class: 'set-group__head', type: 'button' });
      head.appendChild(U.el('span', { class: 'set-group__name', text: g.label }));
      head.appendChild(U.el('small', { class: 'set-group__hint', text: g.hint }));
      const chev = U.el('span', { class: 'set-group__chev' });
      chev.appendChild(U.icon('chevron-down'));
      head.appendChild(chev);

      const content = U.el('div', { class: 'set-group__body' });
      // 只有一个子小节时，组名已经说明一切，不再重复显示小节标题
      const dropSubTitle = secs.length === 1;
      for (const s of secs) {
        for (const node of s.nodes) {
          // 单小节分组不再显示小节标题，节点要从 body 里摘掉，否则会留在分组下面
          if (dropSubTitle && node.classList.contains('set-sec__title')) {
            node.remove();
            continue;
          }
          content.appendChild(node);
        }
      }

      box.append(head, content);
      wrap.appendChild(box);

      const open = Object.prototype.hasOwnProperty.call(saved, g.id) ? !!saved[g.id] : g.id === 'desktop';
      box.classList.toggle('is-open', open);
      content.hidden = !open;
      head.addEventListener('click', () => {
        const next = !box.classList.contains('is-open');
        box.classList.toggle('is-open', next);
        content.hidden = !next;
        const st = Object.assign({}, MU.state.settingsGroups || {}, { [g.id]: next });
        MU.state.settingsGroups = st;
        MU.store.set('settingsGroups', st, true);
      });
    }

    const title = body.querySelector('.modal__title');
    if (title) title.after(wrap);
    else body.prepend(wrap);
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

    // 锁定：和桌面歌词同一套，整窗鼠标穿透，游戏里鼠标划过不挡视角
    const lockRow = U.el('div', { class: 'modal__row' });
    const lockLeft = U.el('div');
    lockLeft.appendChild(U.el('div', { text: '锁定（鼠标穿透）' }));
    lockLeft.appendChild(U.el('small', { text: '玩游戏时鼠标划过不挡视角；锁上后靠下面的快捷键解锁' }));
    lockRow.appendChild(lockLeft);
    const lockSw = switchEl(cfg.locked, (v) => setMiniLock(v));
    lockSw.el.dataset.miniLock = '1';
    lockRow.appendChild(lockSw.el);
    body.appendChild(lockRow);

    // 解锁快捷键：默认 Ctrl+Alt+Shift+K（Ctrl+Alt+M 常被别的软件占着）
    const hotRow = U.el('div', { class: 'modal__row' });
    const hotLeft = U.el('div');
    hotLeft.appendChild(U.el('div', { text: '锁定 / 解锁快捷键' }));
    hotLeft.appendChild(U.el('small', { text: '和游戏或其他软件冲突就换一个；被占用时会提示' }));
    hotRow.appendChild(hotLeft);
    const hotBtn = U.el('button', { class: 'sc-capture', type: 'button', text: cfg.lockHotkey || '未设置' });
    hotBtn.addEventListener('click', () => captureMiniHotkey(hotBtn));
    hotRow.appendChild(hotBtn);
    body.appendChild(hotRow);

    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '背景调到 0% 就只剩文字和封面浮在桌面上。拖动小窗可以移动位置，双击收起；播放条上的小窗图标也能随时开关。',
      })
    );

    /* ---------------- 桌面歌词 / 托盘 ---------------- */
    body.appendChild(U.el('div', { class: 'set-sec__title', text: '桌面' }));

    const deskRow = U.el('div', { class: 'modal__row' });
    const deskLeft = U.el('div');
    deskLeft.appendChild(U.el('div', { text: '桌面歌词' }));
    deskLeft.appendChild(U.el('small', { text: '独立置顶歌词条，可锁定鼠标穿透；Ctrl+Alt+L 也能锁定/解锁' }));
    deskRow.appendChild(deskLeft);
    const deskSw = switchEl(lyricDeskCfg().on, (v) => {
      if (v) openDesktopLyric();
      else closeDesktopLyric();
    });
    deskRow.appendChild(deskSw.el);
    body.appendChild(deskRow);

    // 桌面歌词透明度：去掉底板后，这一项就是「字有多透」
    const lyrOpRow = U.el('div', { class: 'modal__row modal__row--stack' });
    const lyrOpHead = U.el('div', { class: 'set-head' });
    lyrOpHead.appendChild(U.el('div', { text: '桌面歌词透明度' }));
    const lyrOpVal = U.el('small', { class: 'num', text: Math.round(lyricDeskCfg().opacity * 100) + '%' });
    lyrOpHead.appendChild(lyrOpVal);
    lyrOpRow.appendChild(lyrOpHead);
    const lyrOpRange = U.el('input', {
      type: 'range',
      class: 'slider',
      min: '12',
      max: '100',
      step: '1',
      value: String(Math.round(lyricDeskCfg().opacity * 100)),
    });
    lyrOpRow.appendChild(lyrOpRange);
    body.appendChild(lyrOpRow);
    paintRange(lyrOpRange);
    lyrOpRange.addEventListener('input', () => {
      const v = parseInt(lyrOpRange.value, 10);
      lyrOpVal.textContent = v + '%';
      paintRange(lyrOpRange);
      saveLyricDesk({ opacity: v / 100 });
      if (lyricDeskCfg().on && api && api.lyricWindow) api.lyricWindow.sync({ opacity: v / 100 });
    });

    const trayRow = U.el('div', { class: 'modal__row' });
    const trayLeft = U.el('div');
    trayLeft.appendChild(U.el('div', { text: '关闭窗口时留在托盘' }));
    trayLeft.appendChild(U.el('small', { text: '点 × 只是收起窗口，播放继续；托盘菜单里可以退出' }));
    trayRow.appendChild(trayLeft);
    const traySw = switchEl(!!MU.state.closeToTray, (v) => {
      MU.store.set('closeToTray', !!v, true);
      if (api && api.app) api.app.setCloseToTray(!!v);
    });
    trayRow.appendChild(traySw.el);
    body.appendChild(trayRow);

    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '托盘图标双击可以唤回主窗口；右键菜单里有播放/暂停、切歌和桌面歌词开关。',
      })
    );

    /* ---------------- 音效 ---------------- */
    body.appendChild(U.el('div', { class: 'set-sec__title', text: '音效' }));

    const eqCfg = MU.EQ ? MU.EQ.get() : { on: false };
    const eqRow = U.el('div', { class: 'modal__row' });
    const eqLeft = U.el('div');
    eqLeft.appendChild(U.el('div', { text: '均衡器' }));
    const eqSub = U.el('small', {
      text: '当前：' + (MU.EQ ? MU.EQ.presetName() : '平坦') + ' · 10 段增益，关闭时完全旁路',
    });
    eqLeft.appendChild(eqSub);
    eqRow.appendChild(eqLeft);
    const eqRight = U.el('div', { style: 'display:flex;align-items:center;gap:10px;flex:none' });
    const eqBtn = U.el('button', { class: 'btn', text: '调整…' });
    const paintEqSub = () => {
      if (!MU.EQ) return;
      eqSub.textContent = '当前：' + MU.EQ.presetName() + ' · 10 段增益，关闭时完全旁路';
    };
    eqBtn.addEventListener('click', () => {
      if (MU.EQ) MU.EQ.open({ onChange: paintEqSub });
    });
    eqRight.appendChild(eqBtn);
    const eqSw = switchEl(!!eqCfg.on, (v) => {
      if (MU.EQ) MU.EQ.setOn(v);
    });
    eqRight.appendChild(eqSw.el);
    eqRow.appendChild(eqRight);
    body.appendChild(eqRow);

    /* 全局快捷键 */
    const scCfg = shortcutCfg();
    const scRow = U.el('div', { class: 'modal__row' });
    const scLeft = U.el('div');
    scLeft.appendChild(U.el('div', { text: '全局快捷键' }));
    scLeft.appendChild(U.el('small', { text: '在任何窗口下都能控制播放；和系统冲突的组合会注册失败' }));
    scRow.appendChild(scLeft);
    const scSw = switchEl(scCfg.on, (v) => {
      MU.store.set('shortcuts', Object.assign(shortcutCfg(), { on: !!v }), true);
      applyShortcuts();
    });
    scRow.appendChild(scSw.el);
    body.appendChild(scRow);

    for (const item of [
      { key: 'playPause', label: '播放 / 暂停' },
      { key: 'prev', label: '上一首' },
      { key: 'next', label: '下一首' },
      { key: 'showMain', label: '显示主窗口' },
    ]) {
      const row = U.el('div', { class: 'modal__row' });
      const left = U.el('div');
      left.appendChild(U.el('div', { text: item.label }));
      row.appendChild(left);
      const btn = U.el('button', { class: 'sc-capture', type: 'button', text: scCfg[item.key] || '未设置' });
      btn.addEventListener('click', () => captureShortcut(btn, item.key));
      row.appendChild(btn);
      body.appendChild(row);
    }
    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '点按钮后按下组合键即可修改；Esc 取消，Backspace 清空。必须带 Ctrl / Alt / Win 至少一个修饰键。',
      })
    );

    /* ---------------- 音源插件 ---------------- */
    body.appendChild(U.el('div', { class: 'set-sec__title', text: '音源插件' }));

    const plugBox = U.el('div', { class: 'cache-box' });
    const plugHead = U.el('div', { class: 'cache-head' });
    const plugLeft = U.el('div');
    plugLeft.appendChild(U.el('div', { text: '已安装音源' }));
    plugLeft.appendChild(U.el('small', { text: '停用后首页、搜索、歌单和喜欢都不再出现这一家' }));
    plugHead.appendChild(plugLeft);

    const plugBtns = U.el('div', { class: 'plug-actions' });
    const plugImport = U.el('button', { class: 'btn', type: 'button', text: '导入…' });
    const plugCheck = U.el('button', { class: 'btn', type: 'button', text: '检查更新' });
    const plugDir = U.el('button', { class: 'btn', type: 'button', text: '打开目录' });
    plugBtns.append(plugImport, plugCheck, plugDir);
    plugHead.appendChild(plugBtns);
    plugBox.appendChild(plugHead);

    const plugList = U.el('div', { class: 'plug-list' });
    plugBox.appendChild(plugList);
    body.appendChild(plugBox);
    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '插件是可选的音源脚本：.js 在沙箱里运行，.native.cjs 可以 require 依赖。删除会进回收站，可随时还原。',
      })
    );

    /* ---------------- 音乐服务器：Subsonic / Navidrome ---------------- */
    body.appendChild(U.el('div', { class: 'set-sec__title', text: '音乐服务器' }));

    const ssRow = U.el('div', { class: 'modal__row' });
    const ssLeft = U.el('div');
    ssLeft.appendChild(U.el('div', { text: 'Subsonic / Navidrome' }));
    ssLeft.appendChild(U.el('small', { text: '接入自建音乐库；搜索、歌单和播放都走服务器' }));
    ssRow.appendChild(ssLeft);
    const ssStatus = U.el('div', { class: 'set-note', text: '未配置' });
    const ssSw = switchEl(false, (on) => {
      ssStatus.textContent = on ? '已开启，保存后生效' : '已停用，保存后生效';
    });
    ssRow.appendChild(ssSw.el);
    body.appendChild(ssRow);
    body.appendChild(ssStatus);

    const ssLine1 = U.el('div', { class: 'set-inline' });
    const ssUrl = U.el('input', { class: 'set-input', placeholder: 'http://192.168.1.10:4533', spellcheck: 'false' });
    const ssUser = U.el('input', { class: 'set-input', placeholder: '用户名', spellcheck: 'false' });
    ssLine1.append(ssUrl, ssUser);
    body.appendChild(ssLine1);

    const ssLine2 = U.el('div', { class: 'set-inline' });
    const ssPass = U.el('input', { class: 'set-input', type: 'password', placeholder: '密码', spellcheck: 'false' });
    const ssTest = U.el('button', { class: 'btn', type: 'button', text: '测试连接' });
    const ssSave = U.el('button', { class: 'btn', type: 'button', text: '保存' });
    ssLine2.append(ssPass, ssTest, ssSave);
    body.appendChild(ssLine2);
    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '地址填到端口即可（如 http://192.168.1.10:4533）。保存时会先 ping 一次，通过后出现在音源列表里。',
      })
    );

    const ssFill = async () => {
      if (!api || !api.sources || !api.sources.subsonicGet) return;
      const r = await api.sources.subsonicGet().catch(() => null);
      if (!r || !r.ok) return;
      const c = r.cfg || {};
      ssUrl.value = c.url || '';
      ssUser.value = c.username || '';
      ssPass.value = c.password || '';
      ssSw.el.classList.toggle('is-on', !!c.enabled);
      ssSw.el.setAttribute('aria-checked', c.enabled ? 'true' : 'false');
      ssStatus.textContent = c.enabled ? '已启用' + (c.url ? '：' + c.url : '') : '未启用';
    };
    ssFill();

    ssTest.addEventListener('click', async () => {
      ssTest.disabled = true;
      ssTest.textContent = '测试中…';
      const r = await api.sources.subsonicTest({ url: ssUrl.value, username: ssUser.value, password: ssPass.value }).catch(() => null);
      ssTest.disabled = false;
      ssTest.textContent = '测试连接';
      ssStatus.textContent = r && r.ok ? '连接成功' + (r.version ? ' · 服务端 ' + r.version : '') : '连接失败：' + ((r && r.error) || '未知错误');
    });

    ssSave.addEventListener('click', async () => {
      ssSave.disabled = true;
      ssSave.textContent = '保存中…';
      const r = await api.sources
        .subsonicSave({
          enabled: ssSw.el.classList.contains('is-on'),
          url: ssUrl.value,
          username: ssUser.value,
          password: ssPass.value,
        })
        .catch(() => null);
      ssSave.disabled = false;
      ssSave.textContent = '保存';
      if (!r || !r.ok) {
        ssStatus.textContent = '保存失败：' + ((r && r.error) || '未知错误');
        return;
      }
      ssStatus.textContent = r.cfg && r.cfg.enabled ? '已启用' + (r.cfg.url ? '：' + r.cfg.url : '') : '已停用';
      MU.island.notify('音乐服务器配置已保存', 'done');
      await refreshSourcesAfterChange();
      readPlugins();
    });

    let plugState = { list: [] };
    const plugUpdates = new Map();

    const refreshSourcesAfterChange = async () => {
      if (!MU.sources) return;
      const list = await MU.sources.init(true);
      const cur = MU.state.sourceActive;
      if (cur && !list.some((s) => s.id === cur)) MU.sources.setActive('');
      MU.bus.emit('source:active', { sourceId: MU.state.sourceActive || '', changed: true });
    };

    const renderPlugins = () => {
      // 容错：某些接口（如 setEnabled 旧返回）会把 list 数组直接放在顶层
      if (Array.isArray(plugState)) plugState = { list: plugState };
      plugList.replaceChildren();
      if (!api || !api.sources || !api.sources.adminList) {
        plugList.appendChild(U.el('div', { class: 'plug-empty', text: '插件管理只在桌面版可用' }));
        return;
      }
      if (!plugState.list.length) {
        plugList.appendChild(U.el('div', { class: 'plug-empty', text: '还没有安装音源插件' }));
        return;
      }
      for (const p of plugState.list) {
        const row = U.el('div', { class: 'plug-row' + (p.enabled ? '' : ' is-off') });
        const main = U.el('div', { class: 'plug-main' });
        const nameLine = U.el('div', { class: 'plug-name' });
        nameLine.appendChild(U.el('span', { text: p.name || p.id }));
        if (p.version) nameLine.appendChild(U.el('em', { class: 'plug-ver', text: 'v' + p.version }));
        if (p.builtin) nameLine.appendChild(U.el('em', { class: 'plug-tag', text: '内置' }));
        if (p.native) nameLine.appendChild(U.el('em', { class: 'plug-tag', text: '原生' }));
        if (!p.enabled) nameLine.appendChild(U.el('em', { class: 'plug-tag is-off', text: '已停用' }));
        main.appendChild(nameLine);
        main.appendChild(U.el('small', { class: 'plug-file', text: p.file || p.id + ' · 随应用提供' }));
        row.appendChild(main);

        const side = U.el('div', { class: 'plug-side' });
        const u = plugUpdates.get(p.id);
        if (u && u.newer) {
          const ub = U.el('button', { class: 'btn plug-upd', type: 'button', text: '更新到 ' + u.latest });
          ub.addEventListener('click', async () => {
            ub.disabled = true;
            ub.textContent = '更新中…';
            const r = await api.sources.applyUpdate(p.id).catch(() => null);
            if (r && r.ok) {
              if (r.list) plugState = r.list;
              plugUpdates.delete(p.id);
              MU.island.notify((p.name || p.id) + ' 已更新到 ' + r.version, 'done');
              await refreshSourcesAfterChange();
            } else {
              MU.island.notify('更新失败：' + ((r && r.error) || '未知错误'), 'error');
            }
            renderPlugins();
          });
          side.appendChild(ub);
        }

        if (!p.builtin) {
          const del = U.el('button', { class: 'btn plug-del', type: 'button', text: '删除' });
          del.addEventListener('click', async () => {
            if (del.dataset.armed !== '1') {
              del.dataset.armed = '1';
              del.textContent = '确认删除';
              setTimeout(() => {
                if (del.isConnected && del.dataset.armed === '1') {
                  del.dataset.armed = '0';
                  del.textContent = '删除';
                }
              }, 3000);
              return;
            }
            del.disabled = true;
            const r = await api.sources.removePlugin(p.id).catch(() => null);
            if (r && r.ok) {
              if (r.list) plugState = r.list;
              MU.island.notify('已删除 ' + (p.name || p.id) + '（可在回收站还原）', 'info');
              await refreshSourcesAfterChange();
            } else {
              MU.island.notify('删除失败：' + ((r && r.error) || '未知错误'), 'error');
            }
            renderPlugins();
          });
          side.appendChild(del);
        }

        const sw = switchEl(!!p.enabled, async (on) => {
          const r = await api.sources.setEnabled(p.id, on).catch(() => null);
          if (r && r.ok && r.list) {
            plugState = r.list;
            await refreshSourcesAfterChange();
          } else {
            sw.el.classList.toggle('is-on', !on);
            MU.island.notify('切换失败：' + ((r && r.error) || '未知错误'), 'error');
          }
          renderPlugins();
        });
        side.appendChild(sw.el);
        row.appendChild(side);
        plugList.appendChild(row);
      }
    };

    const readPlugins = async () => {
      if (!api || !api.sources || !api.sources.adminList) {
        renderPlugins();
        return;
      }
      const r = await api.sources.adminList().catch(() => null);
      if (r && r.list) plugState = r;
      renderPlugins();
    };

    const checkPlugins = async () => {
      if (!api || !api.sources || !api.sources.checkUpdates) return;
      const old = plugCheck.textContent;
      plugCheck.disabled = true;
      plugCheck.textContent = '检查中…';
      const r = await api.sources.checkUpdates().catch(() => null);
      plugCheck.disabled = false;
      plugCheck.textContent = old;
      if (!r || !r.ok) {
        MU.island.notify('检查插件更新失败：' + ((r && r.error) || '网络不可用'), 'error');
        return;
      }
      plugUpdates.clear();
      let n = 0;
      for (const u of r.list || []) {
        if (u.newer) n += 1;
        if (u.newer || u.error) plugUpdates.set(u.id, u);
      }
      renderPlugins();
      MU.island.notify(
        n ? `发现 ${n} 个插件可更新` : r.list && r.list.length ? '插件都是最新版本' : '没有声明更新源的插件',
        n ? 'info' : 'done'
      );
    };

    plugImport.addEventListener('click', async () => {
      if (!api || !api.sources || !api.sources.importPlugins) return;
      plugImport.disabled = true;
      const r = await api.sources.importPlugins().catch(() => null);
      plugImport.disabled = false;
      if (r && r.canceled) return;
      if (r && r.list) plugState = r.list;
      if (r && r.imported && r.imported.length) MU.island.notify('已导入 ' + r.imported.join('、'), 'done');
      if (r && r.failed && r.failed.length) MU.island.notify('导入失败：' + r.failed.join('；'), 'error');
      await refreshSourcesAfterChange();
      renderPlugins();
      checkPlugins();
    });
    plugCheck.addEventListener('click', checkPlugins);
    plugDir.addEventListener('click', () => {
      if (api && api.sources && api.sources.openDir) api.sources.openDir().catch(() => {});
    });
    readPlugins();

    /* ---------------- 联动：Discord ---------------- */
    body.appendChild(U.el('div', { class: 'set-sec__title', text: '联动' }));

    const dcCfg = discordCfg();
    const dcRow = U.el('div', { class: 'modal__row' });
    const dcLeft = U.el('div');
    dcLeft.appendChild(U.el('div', { text: 'Discord 状态' }));
    dcLeft.appendChild(U.el('small', { text: '在 Discord 个人资料里显示正在听的歌（Listening）' }));
    dcRow.appendChild(dcLeft);
    const dcStatus = U.el('div', { class: 'set-note', text: '未连接' });
    const paintDcStatus = (s) => {
      if (!dcStatus.isConnected) return;
      if (!s) {
        dcStatus.textContent = '未连接';
        return;
      }
      if (!s.enabled) dcStatus.textContent = '已关闭';
      else if (s.connected) dcStatus.textContent = '已连接 Discord';
      else dcStatus.textContent = s.error || '正在连接 Discord…';
    };
    const dcSw = switchEl(dcCfg.on, (on) => {
      const cfg = Object.assign(discordCfg(), { on });
      MU.store.set('discord', cfg, true);
      applyDiscord().then((r) => {
        if (on && (!cfg.clientId || !r || !r.enabled)) {
          MU.island.notify('先在下面填 Discord Client ID，再打开这个开关', 'info');
        }
        paintDcStatus(r);
      });
    });
    dcRow.appendChild(dcSw.el);
    body.appendChild(dcRow);
    body.appendChild(dcStatus);

    const dcIdRow = U.el('div', { class: 'modal__row modal__row--stack' });
    const dcIdHead = U.el('div', { class: 'set-head' });
    dcIdHead.appendChild(U.el('div', { text: 'Discord Client ID' }));
    dcIdHead.appendChild(U.el('small', { class: 'num', text: 'Application ID' }));
    dcIdRow.appendChild(dcIdHead);
    const dcIdLine = U.el('div', { class: 'set-inline' });
    const dcIdInput = U.el('input', {
      class: 'set-input',
      placeholder: '在 discord.com/developers 新建应用后复制 Application ID',
      value: dcCfg.clientId,
      spellcheck: 'false',
    });
    const dcIdSave = U.el('button', { class: 'btn', type: 'button', text: '保存' });
    const saveDcId = () => {
      const v = String(dcIdInput.value || '').trim();
      if (v && !/^\d{5,25}$/.test(v)) {
        MU.island.notify('Client ID 应该是一串数字', 'error');
        return;
      }
      MU.store.set('discord', Object.assign(discordCfg(), { clientId: v }), true);
      applyDiscord().then(paintDcStatus);
      MU.island.notify(v ? 'Discord Client ID 已保存' : '已清空 Discord Client ID', 'done');
    };
    dcIdSave.addEventListener('click', saveDcId);
    dcIdInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveDcId();
    });
    dcIdLine.append(dcIdInput, dcIdSave);
    dcIdRow.appendChild(dcIdLine);
    body.appendChild(dcIdRow);
    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: 'Discord 要求每个应用有自己的 Application ID；只在本机使用，不会上传。改完开关或 ID 后状态会自动重连。',
      })
    );

    if (api && api.discord) {
      api.discord.onStatus(paintDcStatus);
      api.discord.status().then(paintDcStatus).catch(() => {});
    }

    /* Last.fm */
    const scSetting = scrobbleCfg();
    const lfRow = U.el('div', { class: 'modal__row' });
    const lfLeft = U.el('div');
    lfLeft.appendChild(U.el('div', { text: 'Last.fm 记录' }));
    lfLeft.appendChild(U.el('small', { text: '播放过半后自动 scrobble；需要自己的 API Key' }));
    lfRow.appendChild(lfLeft);
    const lfStatus = U.el('div', { class: 'set-note' });
    const paintLf = () => {
      const lf = scrobbleCfg().lastfm;
      if (!lf.on) lfStatus.textContent = '已关闭';
      else if (lf.sessionKey) lfStatus.textContent = '已授权' + (lf.username ? '：' + lf.username : '');
      else if (lf.apiKey && lf.apiSecret) lfStatus.textContent = '有 Key，等待授权';
      else lfStatus.textContent = '还没有填 API Key / Secret';
    };
    const lfSw = switchEl(scSetting.lastfm.on, (on) => {
      const cur = scrobbleCfg();
      cur.lastfm.on = on;
      MU.store.set('scrobble', cur, true);
      applyScrobble();
      paintLf();
      if (on && !cur.lastfm.sessionKey) MU.island.notify('Last.fm 还需要完成一次授权', 'info');
    });
    lfRow.appendChild(lfSw.el);
    body.appendChild(lfRow);
    body.appendChild(lfStatus);

    const lfKeys = U.el('div', { class: 'modal__row modal__row--stack' });
    const lfKeyLine = U.el('div', { class: 'set-inline' });
    const lfKeyInput = U.el('input', { class: 'set-input', placeholder: 'API Key', value: scSetting.lastfm.apiKey, spellcheck: 'false' });
    const lfSecretInput = U.el('input', { class: 'set-input', placeholder: 'Shared Secret', value: scSetting.lastfm.apiSecret, spellcheck: 'false' });
    lfKeyLine.append(lfKeyInput, lfSecretInput);
    lfKeys.appendChild(lfKeyLine);

    let lfToken = '';
    const lfBtnLine = U.el('div', { class: 'set-inline' });
    const lfSave = U.el('button', { class: 'btn', type: 'button', text: '保存并授权' });
    const lfDone = U.el('button', { class: 'btn', type: 'button', text: '我已完成授权' });
    const lfCheckBtn = U.el('button', { class: 'btn', type: 'button', text: '验证' });
    lfBtnLine.append(lfSave, lfDone, lfCheckBtn);
    lfKeys.appendChild(lfBtnLine);
    body.appendChild(lfKeys);
    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '在 last.fm/api/account/create 建一个应用，把 API Key 与 Shared Secret 填进来；授权页在浏览器打开，点完「同意」再回来点「我已完成授权」。',
      })
    );
    paintLf();

    lfSave.addEventListener('click', async () => {
      const cur = scrobbleCfg();
      cur.lastfm.apiKey = String(lfKeyInput.value || '').trim();
      cur.lastfm.apiSecret = String(lfSecretInput.value || '').trim();
      if (!cur.lastfm.apiKey || !cur.lastfm.apiSecret) {
        MU.island.notify('API Key 和 Shared Secret 都要填', 'error');
        return;
      }
      MU.store.set('scrobble', cur, true);
      await applyScrobble();
      lfSave.disabled = true;
      const r = await api.scrobble.lastfmAuthStart().catch(() => null);
      lfSave.disabled = false;
      if (!r || !r.ok) {
        lfStatus.textContent = '发起授权失败：' + ((r && r.error) || '未知错误');
        return;
      }
      lfToken = r.token;
      if (r.url && api.openExternal) api.openExternal(r.url);
      lfStatus.textContent = '已打开授权页，同意后回来点「我已完成授权」';
      paintLf();
    });

    lfDone.addEventListener('click', async () => {
      if (!lfToken) {
        lfStatus.textContent = '先点「保存并授权」拿到授权 token';
        return;
      }
      lfDone.disabled = true;
      const r = await api.scrobble.lastfmAuthComplete(lfToken).catch(() => null);
      lfDone.disabled = false;
      if (!r || !r.ok) {
        lfStatus.textContent = '授权失败：' + ((r && r.error) || '未知错误');
        return;
      }
      const cur = scrobbleCfg();
      cur.lastfm.sessionKey = r.sessionKey;
      cur.lastfm.username = r.username || '';
      MU.store.set('scrobble', cur, true);
      await applyScrobble();
      lfToken = '';
      paintLf();
      MU.island.notify('Last.fm 授权成功' + (r.username ? '：' + r.username : ''), 'done');
    });

    lfCheckBtn.addEventListener('click', async () => {
      lfCheckBtn.disabled = true;
      const r = await api.scrobble.lastfmValidate().catch(() => null);
      lfCheckBtn.disabled = false;
      if (!r || !r.ok) {
        lfStatus.textContent = '验证失败：' + ((r && r.error) || '未知错误');
        return;
      }
      const cur = scrobbleCfg();
      cur.lastfm.username = r.username || cur.lastfm.username;
      MU.store.set('scrobble', cur, true);
      paintLf();
      MU.island.notify('Last.fm 授权有效' + (r.username ? '：' + r.username : ''), 'done');
    });

    /* ListenBrainz */
    const lbRow = U.el('div', { class: 'modal__row' });
    const lbLeft = U.el('div');
    lbLeft.appendChild(U.el('div', { text: 'ListenBrainz 记录' }));
    lbLeft.appendChild(U.el('small', { text: '提交「正在播放」与完整收听记录，只需要 User Token' }));
    lbRow.appendChild(lbLeft);
    const lbStatus = U.el('div', { class: 'set-note' });
    const paintLb = () => {
      const lb = scrobbleCfg().listenbrainz;
      if (!lb.on) lbStatus.textContent = '已关闭';
      else if (lb.token) lbStatus.textContent = '已配置' + (lb.username ? '：' + lb.username : '');
      else lbStatus.textContent = '还没有填 User Token';
    };
    const lbSw = switchEl(scSetting.listenbrainz.on, (on) => {
      const cur = scrobbleCfg();
      cur.listenbrainz.on = on;
      MU.store.set('scrobble', cur, true);
      applyScrobble();
      paintLb();
      if (on && !cur.listenbrainz.token) MU.island.notify('ListenBrainz 还需要填 User Token', 'info');
    });
    lbRow.appendChild(lbSw.el);
    body.appendChild(lbRow);
    body.appendChild(lbStatus);

    const lbLine = U.el('div', { class: 'set-inline' });
    const lbInput = U.el('input', {
      class: 'set-input',
      placeholder: 'ListenBrainz User Token',
      value: scSetting.listenbrainz.token,
      spellcheck: 'false',
    });
    const lbSave = U.el('button', { class: 'btn', type: 'button', text: '保存并验证' });
    lbLine.append(lbInput, lbSave);
    body.appendChild(lbLine);
    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: 'Token 在 listenbrainz.org/settings 里复制。验证只发一次只读请求，不会提交任何收听记录。',
      })
    );
    paintLb();

    lbSave.addEventListener('click', async () => {
      const cur = scrobbleCfg();
      cur.listenbrainz.token = String(lbInput.value || '').trim();
      MU.store.set('scrobble', cur, true);
      await applyScrobble();
      if (!cur.listenbrainz.token) {
        paintLb();
        return;
      }
      lbSave.disabled = true;
      lbSave.textContent = '验证中…';
      const r = await api.scrobble.listenbrainzValidate().catch(() => null);
      lbSave.disabled = false;
      lbSave.textContent = '保存并验证';
      if (!r || !r.ok) {
        lbStatus.textContent = '验证失败：' + ((r && r.error) || '未知错误');
        return;
      }
      const next = scrobbleCfg();
      next.listenbrainz.username = r.username || next.listenbrainz.username;
      MU.store.set('scrobble', next, true);
      paintLb();
      MU.island.notify('ListenBrainz Token 有效' + (r.username ? '：' + r.username : ''), 'done');
    });

    /* ---------------- 遥控 ---------------- */
    body.appendChild(U.el('div', { class: 'set-sec__title', text: '遥控' }));

    const rcCfg = remoteCfg();
    const rcRow = U.el('div', { class: 'modal__row' });
    const rcLeft = U.el('div');
    rcLeft.appendChild(U.el('div', { text: '局域网遥控' }));
    rcLeft.appendChild(U.el('small', { text: '手机浏览器打开链接即可控制播放，只在同一 Wi-Fi 内有效' }));
    rcRow.appendChild(rcLeft);
    const rcUrl = U.el('div', { class: 'set-note', text: '未开启' });
    rcUrl.style.userSelect = 'all';
    rcUrl.style.wordBreak = 'break-all';
    const rcSw = switchEl(rcCfg.on, async (on) => {
      MU.state.remote = Object.assign({}, MU.state.remote, { on });
      MU.store.set('remote', MU.state.remote, true);
      const r = await applyRemote();
      if (!r || !r.ok) {
        MU.island.notify('遥控启动失败：' + ((r && r.error) || '未知错误'), 'error');
        rcUrl.textContent = '未开启';
        return;
      }
      if (r.running) {
        rcUrl.textContent = r.url || '';
        MU.island.notify('遥控已开启，复制链接到手机打开', 'done');
        pushRemoteState(true);
      } else {
        rcUrl.textContent = '未开启';
      }
    });
    rcRow.appendChild(rcSw.el);
    body.appendChild(rcRow);
    body.appendChild(rcUrl);

    const rcLine = U.el('div', { class: 'set-inline' });
    const rcPort = U.el('input', {
      class: 'set-input',
      style: 'max-width:120px;flex:none',
      placeholder: '端口',
      value: String(rcCfg.port),
      spellcheck: 'false',
    });
    const rcCopy = U.el('button', { class: 'btn', type: 'button', text: '复制链接' });
    const rcApply = U.el('button', { class: 'btn', type: 'button', text: '应用端口' });
    rcLine.append(rcPort, rcCopy, rcApply);
    body.appendChild(rcLine);
    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '链接里带一次性访问 token，别人拿到链接就能控制；不需要时关掉开关即可。端口被占用时换一个（1024–65535）。',
      })
    );

    const paintRemoteInfo = async () => {
      if (!api || !api.remote) return;
      const info = await api.remote.info().catch(() => null);
      if (info && info.ok && info.running) {
        rcUrl.textContent = info.url || '';
        rcSw.el.classList.add('is-on');
        rcSw.el.setAttribute('aria-checked', 'true');
      } else if (!rcCfg.on && rcUrl.textContent === '未开启') {
        rcUrl.textContent = '未开启';
      }
    };
    paintRemoteInfo();

    rcCopy.addEventListener('click', async () => {
      const text = rcUrl.textContent || '';
      if (!/^https?:/.test(text)) {
        MU.island.notify('先打开遥控开关', 'info');
        return;
      }
      const r = await api.share.copyText(text).catch(() => null);
      if (r && r.ok) MU.island.notify('遥控链接已复制', 'done');
    });

    rcApply.addEventListener('click', async () => {
      const port = parseInt(rcPort.value, 10);
      if (!(port >= 1024 && port <= 65535)) {
        MU.island.notify('端口要在 1024–65535 之间', 'error');
        return;
      }
      MU.state.remote = Object.assign({}, MU.state.remote, { port });
      MU.store.set('remote', MU.state.remote, true);
      if (!rcSw.el.classList.contains('is-on')) {
        MU.island.notify('端口已保存，打开开关后生效', 'done');
        return;
      }
      const r = await applyRemote();
      if (r && r.ok && r.running) {
        rcUrl.textContent = r.url || '';
        MU.island.notify('遥控端口已切换', 'done');
      } else {
        MU.island.notify('切换失败：' + ((r && r.error) || '未知错误'), 'error');
      }
    });

    /* ---------------- 歌词页 / 全局背景 ---------------- */
    body.appendChild(U.el('div', { class: 'set-sec__title', text: '歌词页' }));

    const rhythmRow = U.el('div', { class: 'modal__row' });
    const rhythmLeft = U.el('div');
    rhythmLeft.appendChild(U.el('div', { text: '纯音乐自动进入节奏画面' }));
    rhythmLeft.appendChild(U.el('small', { text: '歌词显示约 5 秒后进入；画面右上角可切换轨道 / 脉冲' }));
    rhythmRow.appendChild(rhythmLeft);
    const rhythmSw = switchEl(MU.state.rhythmAuto !== false, (v) => {
      MU.store.set('rhythmAuto', v);
    });
    rhythmRow.appendChild(rhythmSw.el);
    body.appendChild(rhythmRow);

    body.appendChild(
      bgPickerRow('歌词背景', null, () => MU.state.lyricBg, (c) => MU.lyricsView.setBg(c), true)
    );

    body.appendChild(
      bgPickerRow('全局背景', null, () => MU.state.homeBg, (c) => setAppBg(c), true)
    );
    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '图片/视频背景会应用到首页、歌单、专辑、统计等所有主页面；歌词页在上面的「歌词页」里单独设置。',
      })
    );
    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '背景库是「导入」式的：图片和视频壁纸复制一份进 Muonify，原文件动都不影响；3D 场景包（scene.pkg）只有壁纸引擎自己能画，导入时会标出来，可以在壁纸引擎里录成 mp4 再导。',
      })
    );

    /* ---------------- 季节外观 ---------------- */
    body.appendChild(U.el('div', { class: 'set-sec__title', text: '季节外观' }));

    const festCfg = MU.fest ? MU.fest.cfg() : { mode: 'none', motion: true };
    const festRow = U.el('div', { class: 'modal__row modal__row--stack' });
    const festHead = U.el('div', { class: 'set-head' });
    const festLeft = U.el('div');
    festLeft.appendChild(U.el('div', { text: '节日皮肤' }));
    festLeft.appendChild(U.el('small', { text: '冬季与圣诞各带深浅两套，和自定义背景一起用' }));
    festHead.appendChild(festLeft);

    const festSeg = U.el('div', { class: 'seg seg--inline seg--fest' });
    for (const item of [
      ['none', '关闭'],
      ['winter', '冬季'],
      ['xmas', '圣诞'],
      ['auto', '自动'],
    ]) {
      const b = U.el('button', { class: 'seg__btn' + (festCfg.mode === item[0] ? ' is-active' : ''), type: 'button', text: item[1] });
      b.addEventListener('click', () => {
        for (const x of festSeg.children) x.classList.toggle('is-active', x === b);
        if (MU.fest) MU.fest.set({ mode: item[0], chosen: item[0] });
      });
      festSeg.appendChild(b);
    }
    festHead.appendChild(festSeg);
    festRow.appendChild(festHead);
    body.appendChild(festRow);

    const festMotionRow = U.el('div', { class: 'modal__row' });
    const festMotionLeft = U.el('div');
    festMotionLeft.appendChild(U.el('div', { text: '节日动效' }));
    festMotionLeft.appendChild(U.el('small', { text: '关掉后雪花静止，灯串、树和礼物保留' }));
    festMotionRow.appendChild(festMotionLeft);
    const festMotionSw = switchEl(festCfg.motion !== false, (v) => {
      if (MU.fest) MU.fest.set({ motion: v });
    });
    festMotionRow.appendChild(festMotionSw.el);
    body.appendChild(festMotionRow);

    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '自动：12 月用圣诞，11 月到次年 2 月用冬季，其余时间关闭。雪花会在减少动态、窗口最小化或视频背景掉帧时自动停下或减半。',
      })
    );

    /* ---------------- 存储：缓存体积与清理 ---------------- */
    body.appendChild(U.el('div', { class: 'set-sec__title', text: '存储' }));

    const cacheBox = U.el('div', { class: 'cache-box' });
    const cacheHead = U.el('div', { class: 'cache-head' });
    const cacheLeft = U.el('div');
    cacheLeft.appendChild(U.el('div', { text: '缓存' }));
    // 标题下面只说「清的是什么」，一行放得下，别把按钮挤到换行
    const cacheSub = U.el('small', { text: '封面图片和网页资源，删了会自动重下' });
    cacheLeft.appendChild(cacheSub);
    cacheHead.appendChild(cacheLeft);

    const clearBtn = U.el('button', { class: 'btn cache-clear', text: '清除缓存' });
    clearBtn.disabled = true;
    cacheHead.appendChild(clearBtn);
    cacheBox.appendChild(cacheHead);

    const sum = U.el('div', { class: 'cache-sum' });
    const totalEl = U.el('div', { class: 'cache-total', text: '—' });
    const metaEl = U.el('div', { class: 'cache-meta', text: '' });
    sum.appendChild(totalEl);
    sum.appendChild(metaEl);
    cacheBox.appendChild(sum);

    const listEl = U.el('div', { class: 'cache-list' });
    cacheBox.appendChild(listEl);

    const keepEl = U.el('div', { class: 'cache-keep' });
    cacheBox.appendChild(keepEl);
    body.appendChild(cacheBox);

    let cacheInfo = null;
    const paintCache = (d) => {
      cacheInfo = d;
      totalEl.textContent = U.fmtSize(d.total);
      metaEl.textContent = '上次清理：' + relTime(MU.state.cacheClearedAt);
      listEl.replaceChildren();
      for (const g of d.groups || []) {
        const line = U.el('div', { class: 'cache-line' });
        const name = U.el('span', { class: 'cache-line__name' });
        name.appendChild(U.el('span', { text: g.label }));
        if (g.note) name.appendChild(U.el('em', { class: 'cache-line__note', text: g.note }));
        line.appendChild(name);
        line.appendChild(U.el('span', { class: 'cache-line__num', text: U.fmtSize(g.bytes) }));
        listEl.appendChild(line);
      }
      const kept = (d.kept || []).filter((k) => k.bytes > 0);
      keepEl.textContent = kept.length
        ? '不会被清理：' + kept.map((k) => `${k.label} ${U.fmtSize(k.bytes)}`).join(' · ')
        : '背景库和音源插件不占空间';
      clearBtn.disabled = !d.total;
    };

    const readCache = () => {
      if (!api || !api.cache) {
        cacheSub.textContent = '缓存统计只在桌面版可用';
        totalEl.textContent = '—';
        return Promise.resolve();
      }
      return api.cache
        .info()
        .then((r) => {
          if (!r || !r.ok) throw new Error((r && r.error) || '读取失败');
          paintCache(r);
        })
        .catch((err) => {
          cacheSub.textContent = '读取失败：' + ((err && err.message) || err);
          totalEl.textContent = '—';
        });
    };

    clearBtn.addEventListener('click', async () => {
      if (!api || !api.cache) return;
      clearBtn.disabled = true;
      clearBtn.textContent = '清理中…';
      try {
        const r = await api.cache.clear();
        if (!r || !r.ok) throw new Error((r && r.error) || '清理失败');
        MU.state.cacheClearedAt = Date.now();
        if (MU.store && MU.store.save) MU.store.save();
        paintCache(r.after || { total: 0, groups: [], kept: [] });
        MU.island.notify(`已清理 ${U.fmtSize(r.freed)} 缓存`, 'done');
      } catch (err) {
        MU.island.notify('清理失败：' + ((err && err.message) || err), 'error');
        clearBtn.disabled = !(cacheInfo && cacheInfo.total);
      } finally {
        clearBtn.textContent = '清除缓存';
      }
    });

    readCache();

    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text: '在线歌曲播几秒就会在后台存一份，再听、断网都能直接放。清缓存不会动背景库、音源插件和播放记录，也不会打断正在播放的歌。',
      })
    );

    /* 离线歌曲：手动下载的在线曲目，单独管理 */
    const offlineBox = U.el('div', { class: 'cache-box' });
    const offlineHead = U.el('div', { class: 'cache-head' });
    const offlineLeft = U.el('div');
    offlineLeft.appendChild(U.el('div', { text: '离线歌曲' }));
    offlineLeft.appendChild(U.el('small', { text: '整首下载到本地，断网也能播；删除后下次播放会重新取流' }));
    offlineHead.appendChild(offlineLeft);
    const offlineBtn = U.el('button', { class: 'btn cache-clear', text: '管理' });
    offlineBtn.disabled = !(api && api.mediaList);
    offlineHead.appendChild(offlineBtn);
    offlineBox.appendChild(offlineHead);
    const offlineSum = U.el('div', { class: 'cache-line' });
    const offlineCount = U.el('span', { class: 'cache-line__name', text: '读取中…' });
    offlineSum.appendChild(offlineCount);
    offlineBox.appendChild(offlineSum);
    body.appendChild(offlineBox);

    const readOffline = () => {
      if (!api || !api.mediaList) {
        offlineCount.textContent = '离线管理只在桌面版可用';
        return Promise.resolve();
      }
      return api
        .mediaList()
        .then((r) => {
          if (!r || !r.ok) throw new Error((r && r.error) || '读取失败');
          const st = r.stats || {};
          offlineCount.textContent = `${st.count || 0} 首 · ${U.fmtSize(st.bytes || 0)}`;
          offlineBtn.disabled = !st.count;
        })
        .catch((err) => {
          offlineCount.textContent = '读取失败：' + ((err && err.message) || err);
        });
    };
    readOffline();
    offlineBtn.addEventListener('click', () => openOfflinePanel(readOffline));

    const foot = U.el('div', { class: 'modal__foot' });

    // 版本号：从 package.json 读，改一处就够，设置页能直接核对当前跑的是哪版
    // 放在底栏左侧，不占内容高度，滚不滚动都看得见
    const footLeft = U.el('div', { class: 'set-foot-left' });
    const verEl = U.el('div', { class: 'set-version', text: 'Muonify' });
    if (api && api.version) {
      api
        .version()
        .then((v) => {
          if (v) verEl.textContent = 'Muonify ' + v;
        })
        .catch(() => {});
    }
    footLeft.appendChild(verEl);

    const updBtn = U.el('button', { class: 'set-update', type: 'button', text: '检查更新' });
    updBtn.addEventListener('click', () => checkUpdate(updBtn));
    footLeft.appendChild(updBtn);
    foot.appendChild(footLeft);

    const ok = U.el('button', { class: 'btn btn--primary', text: '完成' });
    ok.addEventListener('click', () => MU.bus.emit('ui:modalClose'));
    foot.appendChild(ok);
    body.appendChild(foot);

    groupSettings(body);
    MU.bus.emit('ui:modal', { content: body });
  }

  /** 查 GitHub Releases 最新版本；不做静默安装，只把下载页交给用户 */
  async function checkUpdate(btn) {
    if (!api || !api.app || !api.app.checkUpdate) {
      MU.island.notify('检查更新需要桌面版', 'error');
      return;
    }
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '检查中…';
    try {
      const r = await api.app.checkUpdate();
      if (!r || !r.ok) {
        MU.island.notify('检查更新失败：' + ((r && r.error) || '网络不可用'), 'error');
        return;
      }
      if (!r.newer) {
        MU.island.notify('已是最新版本 ' + r.current, 'done');
        return;
      }
      showUpdateModal(r);
    } catch (err) {
      MU.island.notify('检查更新失败：' + ((err && err.message) || '未知错误'), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  }

  function showUpdateModal(r) {
    const body = U.el('div', { class: 'update-box' });
    body.appendChild(U.el('div', { class: 'modal__title', text: '发现新版本 ' + r.latest }));
    body.appendChild(
      U.el('div', {
        class: 'set-hint',
        text:
          '当前版本 ' +
          r.current +
          (r.published ? ' · 发布于 ' + String(r.published).slice(0, 10) : '') +
          '。安装包未签名，不会在后台静默替换；点「下载并安装」会下载好后启动安装程序。',
      })
    );
    if (r.name) body.appendChild(U.el('div', { class: 'update-name', text: r.name }));

    const prog = U.el('div', { class: 'update-prog' });
    prog.hidden = true;
    const bar = U.el('div', { class: 'update-bar' });
    const fill = U.el('i');
    bar.appendChild(fill);
    const ptext = U.el('div', { class: 'update-pct', text: '' });
    prog.append(bar, ptext);
    body.appendChild(prog);

    const row = U.el('div', { class: 'modal__foot' });
    const later = U.el('button', { class: 'btn', text: '稍后' });
    later.addEventListener('click', () => MU.bus.emit('ui:modalClose'));
    const gh = U.el('button', { class: 'btn', text: '前往 GitHub' });
    gh.addEventListener('click', () => {
      if (r.url && api && api.app) api.app.openExternal(r.url);
    });
    const main = U.el('button', { class: 'btn btn--primary', text: r.assetUrl ? '下载并安装' : '前往 GitHub 下载' });
    row.append(later, gh, main);
    body.appendChild(row);
    MU.bus.emit('ui:modal', { content: body });

    let lastState = '';
    const paintProgress = (s) => {
      prog.hidden = false;
      const pct = s.total ? Math.min(100, (s.received / s.total) * 100) : 0;
      fill.style.width = pct.toFixed(1) + '%';
      ptext.textContent = '下载中 ' + Math.round(pct) + '% · ' + U.fmtSize(s.received) + (s.total ? ' / ' + U.fmtSize(s.total) : '');
      main.disabled = true;
      main.textContent = '下载中…';
    };

    const tick = async () => {
      if (!body.isConnected) {
        clearInterval(timer);
        return;
      }
      if (!api || !api.app || !api.app.updateState) return;
      let s;
      try {
        s = await api.app.updateState();
      } catch {
        return;
      }
      if (!s || !s.state || s.state === 'idle') return;
      if (s.state === 'downloading') {
        paintProgress(s);
        return;
      }
      if (s.state === lastState) return;
      lastState = s.state;
      if (s.state === 'ready') {
        prog.hidden = false;
        fill.style.width = '100%';
        ptext.textContent = '安装包已就绪 · ' + U.fmtSize(s.received || 0);
        main.disabled = false;
        main.textContent = '立即安装并退出';
        main.dataset.ready = '1';
      } else if (s.state === 'failed') {
        prog.hidden = true;
        main.disabled = false;
        main.textContent = '重试下载';
        delete main.dataset.ready;
        MU.island.notify('更新下载失败：' + (s.error || '未知错误'), 'error');
      }
    };
    const timer = setInterval(tick, 400);

    main.addEventListener('click', async () => {
      if (!api || !api.app) return;
      if (main.dataset.ready === '1') {
        const res = await api.app.installUpdate();
        if (!res || !res.ok) MU.island.notify('安装启动失败：' + ((res && res.error) || '未知错误'), 'error');
        return;
      }
      if (!r.assetUrl) {
        if (r.url) api.app.openExternal(r.url);
        return;
      }
      main.disabled = true;
      main.textContent = '准备下载…';
      prog.hidden = false;
      fill.style.width = '0%';
      ptext.textContent = '连接下载地址…';
      const res = await api.app.downloadUpdate({ url: r.assetUrl, latest: r.latest, size: r.assetSize });
      if (!res || !res.ok) {
        main.disabled = false;
        main.textContent = '重试下载';
        prog.hidden = true;
        MU.island.notify('更新下载失败：' + ((res && res.error) || '未知错误'), 'error');
        return;
      }
      paintProgress(res.state);
    });
  }

  /* ---------------- 离线歌曲管理 ---------------- */
  async function openOfflinePanel(onChanged) {
    if (!api || !api.mediaList) {
      MU.island.notify('离线管理需要桌面版', 'error');
      return;
    }
    const body = U.el('div', { class: 'offline-panel' });
    body.appendChild(U.el('div', { class: 'modal__title', text: '离线歌曲' }));
    const sub = U.el('div', { class: 'set-hint', text: '读取中…' });
    body.appendChild(sub);
    const jobsBox = U.el('div', { class: 'dl-jobs' });
    jobsBox.hidden = true;
    body.appendChild(jobsBox);
    const list = U.el('div', { class: 'offline-list' });
    body.appendChild(list);
    const foot = U.el('div', { class: 'modal__foot' });
    const done = U.el('button', { class: 'btn btn--primary', text: '完成' });
    done.addEventListener('click', () => MU.bus.emit('ui:modalClose'));
    foot.appendChild(done);
    body.appendChild(foot);
    MU.bus.emit('ui:modal', { content: body });

    const paintList = async () => {
      let r;
      try {
        r = await api.mediaList();
      } catch (err) {
        sub.textContent = '读取失败：' + ((err && err.message) || err);
        return;
      }
      if (!r || !r.ok) {
        sub.textContent = '读取失败';
        return;
      }
      const items = r.list || [];
      const st = r.stats || {};
      sub.textContent = items.length
        ? `${items.length} 首 · ${U.fmtSize(st.bytes || 0)} · 上限 ${U.fmtSize(st.limit || 0)}`
        : '还没有下载过在线歌曲；在歌曲右键菜单里选「下载到本地」。';
      list.replaceChildren();
      for (const it of items) {
        const row = U.el('div', { class: 'offline-row' });
        const left = U.el('div', { class: 'offline-row__text' });
        const meta = it.meta || {};
        const title = meta.title || '在线缓存 ' + String(it.track || it.key || '').slice(0, 14);
        left.appendChild(U.el('div', { class: 'offline-row__title truncate', text: title }));
        const bits = [meta.artist, meta.quality, U.fmtSize(it.size || 0)];
        left.appendChild(U.el('div', { class: 'offline-row__sub truncate', text: bits.filter(Boolean).join(' · ') }));
        row.appendChild(left);
        const del = U.el('button', { class: 'offline-row__del', text: '删除' });
        del.addEventListener('click', async () => {
          del.disabled = true;
          try {
            await api.mediaRemove(it.key);
            MU.island.notify('已删除离线歌曲', 'info');
          } catch {}
          await paintList();
          if (onChanged) onChanged();
        });
        row.appendChild(del);
        list.appendChild(row);
      }
    };

    /** 下载中的任务：只重画这一块，列表里的删除按钮不会被刷新打断 */
    const paintJobs = async () => {
      if (!api.mediaDownloads) return 0;
      let jobs = [];
      try {
        jobs = await api.mediaDownloads();
      } catch {
        return 0;
      }
      const active = (jobs || []).filter((j) => j.state === 'queued' || j.state === 'downloading' || j.state === 'failed');
      jobsBox.hidden = active.length === 0;
      if (!active.length) {
        jobsBox.replaceChildren();
        return 0;
      }
      const frag = document.createDocumentFragment();
      for (const j of active) {
        const row = U.el('div', { class: 'dl-job' });
        const head = U.el('div', { class: 'dl-job__head' });
        head.appendChild(U.el('span', { class: 'dl-job__title truncate', text: j.title }));
        const pct = j.state === 'failed' ? 0 : j.total ? Math.min(1, j.received / j.total) : 0;
        const right = j.state === 'failed' ? '失败' : j.state === 'queued' ? '排队中' : Math.round(pct * 100) + '%';
        head.appendChild(U.el('span', { class: 'dl-job__pct', text: right }));
        row.appendChild(head);
        const bar = U.el('div', { class: 'dl-bar' });
        const fill = U.el('i');
        fill.style.width = (j.state === 'failed' ? 100 : pct * 100) + '%';
        if (j.state === 'failed') fill.classList.add('is-failed');
        bar.appendChild(fill);
        row.appendChild(bar);
        if (j.state === 'failed') {
          const line = U.el('div', { class: 'dl-job__err' });
          line.appendChild(U.el('span', { class: 'truncate', text: j.error || '下载失败' }));
          const retry = U.el('button', { class: 'dl-job__retry', text: '重试' });
          retry.addEventListener('click', async () => {
            retry.disabled = true;
            try {
              await api.mediaDownloadRetry(j.id);
            } catch {}
            paintJobs();
          });
          line.appendChild(retry);
          row.appendChild(line);
        }
        frag.appendChild(row);
      }
      jobsBox.replaceChildren(frag);
      return active.length;
    };

    await paintList();
    let lastActive = await paintJobs();
    const timer = setInterval(async () => {
      if (!body.isConnected) {
        clearInterval(timer);
        return;
      }
      const n = await paintJobs();
      // 所有任务结束：把刚下完的歌补进离线列表
      if (lastActive > 0 && n === 0) await paintList();
      lastActive = n;
    }, 800);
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

    api.mini.onLocked((on) => {
      saveMini({ locked: !!on });
      // 设置页正开着的话把开关也拨过去，别和托盘 / 快捷键对不上
      const sw = document.querySelector('.settings .switch[data-mini-lock]');
      if (sw) {
        sw.classList.toggle('is-on', !!on);
        sw.setAttribute('aria-checked', on ? 'true' : 'false');
      }
      if (on && miniState.open) {
        const accel = miniConfig().lockHotkey;
        MU.island.notify('悬浮窗已锁定（鼠标穿透）· ' + (accel ? accel + ' 解锁' : '从托盘解锁'), 'info');
      }
    });

    api.mini.onClosed(() => {
      miniState.open = false;
      saveMini({ on: false });
      syncMiniButton();
    });

    // 解锁快捷键交给主进程注册；被占用时提示一句，锁上后还能从托盘解
    if (api.mini.setLockHotkey) {
      const accel = miniConfig().lockHotkey;
      api.mini
        .setLockHotkey(accel)
        .then((r) => {
          if (accel && r && r.registered === false) {
            MU.island.notify('悬浮窗解锁快捷键被占用：' + accel + '，可在设置里换一个', 'error');
          }
        })
        .catch(() => {});
    }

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
      // 在线歌曲的心形同步的是平台账号；本地歌曲才是本地收藏
      if (cur.isRemote && cur.sourceId && MU.sources && MU.sources.likeSong) {
        MU.sources.likeSong(cur);
        return;
      }
      const liked = MU.library.toggleLike(cur);
      syncLikeButton(liked);
    });

    $('#pb-quality').addEventListener('click', (e) => {
      e.stopPropagation();
      openQualityMenu();
    });
    $('#pb-speed').addEventListener('click', (e) => {
      e.stopPropagation();
      openSpeedMenu();
    });
    MU.bus.on('player:rate', () => syncSpeedButton());
    syncSpeedButton();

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
    const queueClear = $('#queue-clear');
    if (queueClear) {
      queueClear.addEventListener('click', () => {
        if (!MU.player.queue.length) return;
        MU.player.clear();
        MU.island.notify('队列已清空', 'info');
      });
    }

    MU.bus.on('player:track', (t) => {
      syncNowPlaying(t);
      renderQueue();
      MU.views.syncCurrentRows();
      pushMini(true);
      pushDesktopLyric(true);
      if (t && MU.state.accentMode !== 'fixed') {
        MU.theme.fromUrl(MU.tags.coverUrl(t), t.id + ':' + document.documentElement.dataset.theme).then(() => pushMini(true));
      }
      if (t) {
        // lazily resolve duration
        resolveDuration(t);
      }
    });
    MU.bus.on('player:time', ({ current, duration }) => {
      const player = MU.player;
      const audio = player && player.audio;
      /* 重启恢复曲目时音频还没 load，时钟会一直报 current=0，
         把恢复的进度刷回 0:00。这里在未加载且未播放时显示待恢复位置。 */
      const pending = player && player._pendingSeek;
      const shown = pending && !player.playing && audio && audio.readyState === 0 ? pending : current;
      const cur = $('#pb-cur');
      const dur = $('#pb-dur');
      if (cur) cur.textContent = U.fmtTime(shown);
      if (dur) dur.textContent = U.fmtTime(duration);
      if (duration > 0 && !dragging) {
        setProgressVisual(shown / duration);
      }
      pushMini(false);
      pushDesktopLyric(false);
    });
    // 重启恢复上次曲目：音频还没 load，先把上次的进度画在播放条上
    MU.bus.on('player:restore', ({ current, duration }) => {
      const cur = $('#pb-cur');
      const dur = $('#pb-dur');
      if (cur) cur.textContent = U.fmtTime(current);
      if (dur && duration > 0) dur.textContent = U.fmtTime(duration);
      if (duration > 0 && !dragging) setProgressVisual(current / duration);
    });
    MU.bus.on('player:playstate', (playing) => {
      document.body.classList.toggle('is-playing', playing);
      pushMini(true);
      pushDesktopLyric(true);
    });
    // 歌词取回来之后要补一次，否则小窗一直停在「暂无歌词」
    MU.bus.on('player:lyric', () => {
      pushMini(true);
      pushDesktopLyric(true);
    });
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
    // 在线歌曲的心形是平台那一侧的，状态变了要单独刷一次播放条
    MU.bus.on('source:like', () => {
      const cur = MU.player.current;
      if (cur && cur.isRemote && cur.sourceId && MU.sources && MU.sources.isLiked) {
        syncLikeButton(MU.sources.isLiked(cur));
      }
    });
    MU.bus.on('source:likedLoaded', () => {
      const cur = MU.player.current;
      if (cur && cur.isRemote && cur.sourceId && MU.sources && MU.sources.isLiked) {
        syncLikeButton(MU.sources.isLiked(cur));
      }
    });
    // 取流完成后才有真实音质，这时把播放条的徽标补上
    MU.bus.on('player:quality', (t) => {
      if (t && MU.player.current && t.id === MU.player.current.id) syncNowPlaying(t);
    });
    // Discord Rich Presence 跟随曲目与播放状态；进度由时间戳表达，不逐秒上报
    MU.bus.on('player:track', () => pushDiscord());
    MU.bus.on('player:playstate', () => pushDiscord());
    // 听歌记录：切歌时结算上一首，播放中累计有效收听时长
    MU.bus.on('player:track', (t) => scrobbleOnTrack(t));
    MU.bus.on('player:playstate', (playing) => {
      if (playing) scrobbleNow();
    });
    MU.bus.on('player:time', ({ current }) => scrobbleTick(current, !!(MU.player && MU.player.playing)));
    // 遥控页状态：时间与音量变化节流推送，切歌/播放状态强制推
    MU.bus.on('player:track', () => pushRemoteState(true));
    MU.bus.on('player:playstate', () => pushRemoteState(true));
    MU.bus.on('player:time', () => pushRemoteState(false));
    MU.bus.on('player:volume', () => pushRemoteState(true));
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
    const coverNow = (MU.sources && MU.sources.coverFor ? MU.sources.coverFor(t) : '') || MU.tags.coverUrl(t);
    img.src = coverNow || MU.util.artPlaceholder(t, 320);
    // 平台没给封面的：后台找一张，找到再换，找不到就留着 logo
    if (t.isRemote && t.sourceId && !coverNow && MU.sources && MU.sources.ensureCover) {
      MU.sources.ensureCover(t).then((u) => {
        if (!u || !img.isConnected) return;
        if (MU.player.current && MU.player.current.id !== t.id) return;
        img.src = u;
      });
    }
    if (badge) {
      const q = U.qualityOf(t);
      // 在线曲目才有档位可选，本地文件是原文件直出
      badge.classList.toggle('is-pickable', !!(t.isRemote && t.sourceId));
      if (q) {
        badge.textContent = q.text;
        badge.dataset.kind = q.kind;
        badge.hidden = false;
      } else if (t.isRemote && t.sourceId) {
        // 还没取到流：先给一个可点的入口，让人能在播放前就选好档位
        badge.textContent = '音质';
        badge.dataset.kind = '';
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    }
    syncLikeButton(isTrackLiked(t));
  }

  /* ---------------- 音质菜单 ----------------
     档位由插件报（酷狗 无损/320/128，网易云还有 Hi-Res），
     换音源时菜单自然就换成那一家的档位。 */
  async function openQualityMenu() {
    const cur = MU.player.current;
    const badge = $('#pb-quality');
    if (!cur || !cur.isRemote || !cur.sourceId) {
      MU.island.notify('本地文件按原文件播放，没有可选音质', 'info');
      return;
    }
    const list = await MU.sources.qualities(cur.sourceId);
    if (!list.length) {
      MU.island.notify('这个音源没有提供可切换的音质', 'info');
      return;
    }
    const active = MU.sources.qualityOf(cur.sourceId) || (list.find((q) => q.id === '320') || list[0]).id;
    // 徽标可能因为还没取到流而隐藏（宽高为 0），这时退到播放条左上角当锚点
    let anchor = badge && badge.getBoundingClientRect();
    if (!anchor || !anchor.width) {
      const pb = $('#playbar');
      const b = pb ? pb.getBoundingClientRect() : { left: 120, top: 620 };
      anchor = { left: b.left + 96, top: b.top };
    }
    const items = list.map((q) => ({
      icon: 'sparkle',
      label: (q.id === active ? '✓ ' : '') + q.label + (q.note ? ' · ' + q.note : ''),
      fn: () => applyQuality(q.id),
    }));
    MU.bus.emit('ui:contextmenu', {
      x: anchor.left,
      y: Math.max(40, anchor.top - items.length * 38 - 16),
      items,
    });
  }

  async function applyQuality(id) {
    const cur = MU.player.current;
    if (!cur || !cur.isRemote || !cur.sourceId) return;
    if (MU.sources.qualityOf(cur.sourceId) === String(id)) return;
    const pos = (MU.player.audio && MU.player.audio.currentTime) || 0;
    const playing = !!MU.player.playing;
    MU.sources.setQuality(cur.sourceId, id);
    cur.url = '';
    MU.island.notify('正在按新音质取流…', 'download');
    try {
      await MU.sources.resolve(cur);
      MU.player.load(cur, playing, pos);
      const label = (cur.audio && cur.audio.label) || id;
      MU.island.notify('已切到 ' + label, 'info');
    } catch (err) {
      MU.island.notify('切换音质失败：' + ((err && err.message) || err), 'error');
    }
  }

  /* ---------------- 播放速度 ---------------- */
  const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

  function fmtRate(r) {
    return (Number.isInteger(r) ? r.toFixed(1) : String(r)) + '×';
  }

  function syncSpeedButton() {
    const btn = $('#pb-speed');
    if (!btn) return;
    const r = Number((MU.state && MU.state.rate) || 1) || 1;
    btn.textContent = fmtRate(r);
    btn.classList.toggle('is-active', Math.abs(r - 1) > 0.001);
    btn.title = r === 1 ? '播放速度（保持音高）' : `播放速度 ${fmtRate(r)} · 保持音高`;
  }

  function openSpeedMenu() {
    const btn = $('#pb-speed');
    const r0 = btn ? btn.getBoundingClientRect() : { left: 240, top: 620 };
    const cur = Number((MU.state && MU.state.rate) || 1) || 1;
    const items = SPEEDS.map((s) => ({
      icon: 'clock',
      label: (Math.abs(s - cur) < 0.001 ? '✓ ' : '') + fmtRate(s) + (s === 1 ? '（原速）' : ''),
      fn: () => {
        MU.player.setRate(s);
        syncSpeedButton();
      },
    }));
    MU.bus.emit('ui:contextmenu', { x: r0.left, y: Math.max(40, r0.top - items.length * 38 - 16), items });
  }

  /** 在线歌曲看平台那一侧，本地歌曲看本地收藏 */
  function isTrackLiked(t) {
    if (!t) return false;
    if (t.isRemote && t.sourceId && MU.sources && MU.sources.isLiked) return MU.sources.isLiked(t);
    return MU.library.isLiked(t.id);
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
    const clearBtn = $('#queue-clear');
    if (clearBtn) clearBtn.hidden = !q.length;
    if (!q.length) {
      list.replaceChildren(U.el('div', { class: 'empty', style: 'padding:40px 10px' }, [U.el('div', { class: 'empty__title', text: '队列是空的' })]));
      return;
    }
    const frag = document.createDocumentFragment();
    q.forEach((t, i) => {
      const row = U.el('button', { class: 'queue-row' });
      row.draggable = true;
      row.dataset.index = String(i);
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
        const items = [
          { icon: 'play', label: '播放这首', fn: () => MU.player.playAt(i) },
          { icon: 'back', label: '上移一位', fn: () => MU.player.moveQueue(i, Math.max(0, i - 1)) },
          { icon: 'next', label: '下移一位', fn: () => MU.player.moveQueue(i, Math.min(q.length - 1, i + 1)) },
          { sep: true },
          { icon: 'close', label: '从队列移除', fn: () => MU.player.removeAt(i) },
        ];
        MU.bus.emit('ui:contextmenu', { x: e.clientX, y: e.clientY, items });
      });

      /* 拖动排序：落点在行的上半 = 插到它前面，下半 = 插到它后面。
         行本身是 button，draggable 打开后点击仍然正常。 */
      row.addEventListener('dragstart', (e) => {
        queueDragFrom = i;
        row.classList.add('is-dragging');
        try {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(i));
        } catch {}
      });
      row.addEventListener('dragend', () => {
        queueDragFrom = -1;
        row.classList.remove('is-dragging');
        clearQueueDropMarks();
      });
      row.addEventListener('dragover', (e) => {
        if (queueDragFrom < 0 || queueDragFrom === i) return;
        e.preventDefault();
        try {
          e.dataTransfer.dropEffect = 'move';
        } catch {}
        const r = row.getBoundingClientRect();
        const before = e.clientY < r.top + r.height / 2;
        clearQueueDropMarks();
        row.classList.add(before ? 'is-drop-before' : 'is-drop-after');
      });
      row.addEventListener('dragleave', () => {
        row.classList.remove('is-drop-before', 'is-drop-after');
      });
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        if (queueDragFrom < 0) return;
        const r = row.getBoundingClientRect();
        const before = e.clientY < r.top + r.height / 2;
        let insert = before ? i : i + 1;
        // 拖动会把原位置空出来，往下挪时目标下标要减一
        if (queueDragFrom < insert) insert -= 1;
        const from = queueDragFrom;
        queueDragFrom = -1;
        clearQueueDropMarks();
        if (insert !== from) MU.player.moveQueue(from, insert);
      });

      frag.appendChild(row);
    });
    list.replaceChildren(frag);
    const cur = list.querySelector('.is-current');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }

  let queueDragFrom = -1;

  function clearQueueDropMarks() {
    for (const el of U.$$('.queue-row.is-drop-before, .queue-row.is-drop-after')) {
      el.classList.remove('is-drop-before', 'is-drop-after');
    }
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
    _coverCache: miniCoverCache, // 测试用：确认缓存有上限
  };

  // 歌词页顶部那枚键要能切全屏，把能力露出去（主界面标题栏用同一套逻辑）
  MU.fullscreen = {
    toggle: toggleFullscreen,
    isOn: () => document.body.classList.contains('is-fullscreen'),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
