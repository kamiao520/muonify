/* ============================================================
   views.js — page renderers
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;
  const L = () => MU.library;

  const PAGE_SIZE = 300;

  /* ---------------- shared bits ---------------- */

  function placeholder(track, cls) {
    const d = U.el('div', { class: cls || 'card__placeholder' });
    const ch = (track && (track.title || track.name || '?'))[0] || '?';
    d.textContent = '';
    const span = U.el('span', { text: ch.toUpperCase() });
    span.style.font = '600 34% system-ui';
    span.style.fontSize = 'inherit';
    d.appendChild(span);
    return d;
  }

  function coverNode(track, cls) {
    const wrap = U.el('div', { class: cls || 'card__art' });
    const url = track ? MU.tags.coverUrl(track) : '';
    if (url) {
      const img = U.el('img', { src: url, alt: '', loading: 'lazy' });
      wrap.appendChild(img);
    } else {
      const ph = U.el('div', { class: 'card__placeholder' });
      // large surfaces get the app mark; tiny rows keep the initial (a logo that
      // small turns to mush)
      if (cls === 'card__art') {
        ph.appendChild(U.el('img', { class: 'ph-mark', src: 'assets/logo.png', alt: '' }));
      } else {
        ph.appendChild(U.el('span', { text: ((track && (track.title || track.name)) || '?')[0].toUpperCase() }));
      }
      wrap.appendChild(ph);
    }
    return wrap;
  }

  function iconBtn(name, title, onClick, extraClass) {
    const b = U.el('button', { class: 'icon-btn ' + (extraClass || ''), title });
    b.appendChild(U.icon(name));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e);
    });
    return b;
  }

  function statusOf(track) {
    const liked = MU.library.isLiked(track.id);
    return { liked };
  }

  /* ---------------- song table ---------------- */

  function renderSongTable(tracks, opts) {
    opts = opts || {};
    const wrap = U.el('div');
    const table = U.el('table', { class: 'table' });
    const thead = U.el('thead');
    const htr = U.el('tr');
    htr.appendChild(U.el('th', { class: 'c-idx', text: '#' }));
    htr.appendChild(U.el('th', { text: '标题' }));
    if (!opts.hideAlbum) htr.appendChild(U.el('th', { text: '专辑', style: 'width:26%' }));
    htr.appendChild(U.el('th', { class: 'c-dur', text: '时长' }));
    htr.appendChild(U.el('th', { class: 'c-acts' }));
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = U.el('tbody');
    let shown = 0;

    const paintRow = (track, i) => {
      const tr = U.el('tr', { class: 'song' });
      tr.dataset.id = track.id;

      const idxTd = U.el('td', { class: 'song__idx' });
      const idxSpan = U.el('span', { text: String(i + 1) });
      idxTd.appendChild(idxSpan);
      idxTd.appendChild(U.icon('play'));
      tr.appendChild(idxTd);

      const mainTd = U.el('td');
      const main = U.el('div', { class: 'song__main' });
      main.appendChild(coverNode(track, 'song__art'));
      const textWrap = U.el('div', { class: 'song__text' });
      const title = U.el('div', { class: 'song__title truncate', text: track.title || track.name });
      const artist = U.el('div', { class: 'song__artist truncate', text: track.artist || '未知歌手' });
      textWrap.appendChild(title);
      textWrap.appendChild(artist);
      main.appendChild(textWrap);
      mainTd.appendChild(main);
      tr.appendChild(mainTd);

      if (!opts.hideAlbum) {
        tr.appendChild(U.el('td', { class: 'song__album truncate', text: track.album || '—' }));
      }

      tr.appendChild(U.el('td', { class: 'song__dur', text: track.duration ? U.fmtTime(track.duration) : '—' }));

      const actsTd = U.el('td');
      const acts = U.el('div', { class: 'song__acts' });
      const likeBtn = iconBtn(MU.library.isLiked(track.id) ? 'heart-fill' : 'heart', '喜欢', () => {
        const nowLiked = MU.library.toggleLike(track);
        likeBtn.replaceChildren(U.icon(nowLiked ? 'heart-fill' : 'heart'));
        likeBtn.classList.toggle('is-liked', nowLiked);
        refreshRowLikes();
      });
      if (MU.library.isLiked(track.id)) likeBtn.classList.add('is-liked');
      acts.appendChild(likeBtn);
      acts.appendChild(iconBtn('plus-circle', '加入队列', () => MU.player.enqueueLast(track)));
      acts.appendChild(iconBtn('more', '更多', (e) => openTrackMenu(e, track)));
      actsTd.appendChild(acts);
      tr.appendChild(actsTd);

      tr.addEventListener('click', () => {
        playTrackIn(track, tracks);
      });
      tr.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        openTrackMenu(e, track);
      });
      return tr;
    };

    function refreshRowLikes() {
      for (const tr of tbody.children) {
        const id = tr.dataset.id;
        const btn = tr.querySelector('.song__acts .icon-btn');
        if (btn) {
          const liked = MU.library.isLiked(id);
          btn.replaceChildren(U.icon(liked ? 'heart-fill' : 'heart'));
          btn.classList.toggle('is-liked', liked);
        }
      }
      syncCurrentRows();
    }

    const chunk = (start) => {
      const frag = document.createDocumentFragment();
      const end = Math.min(tracks.length, start + PAGE_SIZE);
      for (let i = start; i < end; i++) frag.appendChild(paintRow(tracks[i], i));
      tbody.appendChild(frag);
      shown = end;
      if (shown < tracks.length) {
        const moreRow = U.el('tr');
        const td = U.el('td', { colspan: String(opts.hideAlbum ? 4 : 5) });
        const moreBtn = U.el('button', { class: 'btn', style: 'margin:16px auto 0;display:flex', text: `显示更多 (${tracks.length - shown})` });
        moreBtn.addEventListener('click', () => {
          moreRow.remove();
          chunk(shown);
        });
        td.appendChild(moreBtn);
        moreRow.appendChild(td);
        tbody.appendChild(moreRow);
      }
    };
    chunk(0);

    table.appendChild(tbody);
    wrap.appendChild(table);

    // keep highlight in sync
    const sync = () => syncCurrentRows();
    MU.bus.on('player:track', sync);
    wrap._sync = sync;

    if (!tracks.length) {
      return emptyBlock(opts.emptyTitle || '这里还没有歌曲', opts.emptyDesc || '添加音乐文件夹后，歌曲会自动出现在这里');
    }
    return wrap;
  }

  let currentSyncFns = [];
  function registerSync(fn) {
    currentSyncFns = [fn];
  }
  function syncCurrentRows() {
    const cur = MU.player && MU.player.current;
    const id = cur ? cur.id : '';
    for (const table of U.$$('.table')) {
      for (const tr of table.querySelectorAll('tbody tr.song')) {
        tr.classList.toggle('is-current', tr.dataset.id === id);
      }
    }
  }

  function emptyBlock(title, desc, actionLabel, action) {
    const wrap = U.el('div', { class: 'empty' });
    const ic = U.el('div', { class: 'empty__icon' });
    ic.appendChild(U.icon('note'));
    wrap.appendChild(ic);
    wrap.appendChild(U.el('div', { class: 'empty__title', text: title }));
    wrap.appendChild(U.el('div', { class: 'empty__desc', text: desc }));
    if (actionLabel && action) {
      const btn = U.el('button', { class: 'btn btn--primary', text: actionLabel, style: 'margin-top:6px' });
      btn.addEventListener('click', action);
      wrap.appendChild(btn);
    }
    return wrap;
  }

  /* ---------------- play helpers ---------------- */

  function playTrackIn(track, list) {
    const queue = (list && list.length ? list : [track]).slice();
    // 上下文里不一定有这首歌（比如从首页推荐卡直接播）。索引必须和真正在播的那首对上，
    // 以前找不到就退回 0，结果队列指向别的歌，按「下一首」等于原地打转。
    let i = queue.findIndex((t) => t && t.id === track.id);
    if (i < 0) {
      queue.unshift(track);
      i = 0;
    }
    MU.player.setQueue(queue, i);
    MU.player.load(track, true);
    MU.player.pushRecent(track);
    MU.bus.emit('library:recentChanged');
  }

  function playAll(list, startIndex) {
    if (!list || !list.length) return;
    const i = typeof startIndex === 'number' ? startIndex : 0;
    MU.player.setQueue(list.slice(), i);
    MU.player.load(list[i], true);
    MU.player.pushRecent(list[i]);
    MU.island.notify('播放 ' + list.length + ' 首歌曲', 'info');
  }

  /* ---------------- context menu ---------------- */

  function openTrackMenu(e, track) {
    const items = [
      { icon: 'play', label: '立即播放', fn: () => playTrackIn(track, MU.player.queue.length ? MU.player.queue : [track]) },
      { icon: 'queue', label: '下一首播放', fn: () => MU.player.enqueueNext(track) },
      { icon: 'plus-circle', label: '加入队列', fn: () => MU.player.enqueueLast(track) },
      { sep: true },
      {
        icon: MU.library.isLiked(track.id) ? 'heart-fill' : 'heart',
        label: MU.library.isLiked(track.id) ? '取消喜欢' : '喜欢',
        fn: () => {
          MU.library.toggleLike(track);
          MU.bus.emit('library:like', { id: track.id });
        },
      },
      { icon: 'lyrics', label: '查看歌词', fn: () => { playTrackIn(track, [track]); setTimeout(() => MU.lyricsView.openStage(), 260); } },
    ];
    // 在线歌曲没有本地文件，这条菜单对它没意义
    if (window.muonium && window.muonium.isElectron && !track.isRemote) {
      items.push({ sep: true });
      items.push({ icon: 'folder', label: '在文件夹中显示', fn: () => window.muonium.openExternal('file://' + track.path.replace(/\\/g, '/')) });
    }
    MU.bus.emit('ui:contextmenu', { x: e.clientX, y: e.clientY, items });
  }

  /* ---------------- views ---------------- */

  function greeting() {
    const h = new Date().getHours();
    if (h < 6) return '夜深了';
    if (h < 11) return '早上好';
    if (h < 14) return '中午好';
    if (h < 18) return '下午好';
    return '晚上好';
  }

  function heroCard(track, opts) {
    opts = opts || {};
    if (!track) {
      // 本地库空的时候，首页对只用在线音源的人就是一块空地。
      // 有音源就改成在线入口，别一直推销「添加文件夹」。
      const online = !!(MU.sources && MU.sources.available());
      const hero = U.el('div', { class: 'hero glass' });
      const art = U.el('div', { class: 'hero__art' });
      art.appendChild(U.el('div', { class: 'card__placeholder' }, U.icon(online ? 'playlist' : 'note')));
      hero.appendChild(art);
      const info = U.el('div', { class: 'hero__info' });
      info.appendChild(U.el('div', { class: 'hero__kind', text: online ? '在线音源' : '准备就绪' }));
      info.appendChild(U.el('div', { class: 'hero__title', text: online ? '从你的歌单开始' : '把音乐放进来' }));
      info.appendChild(
        U.el('div', {
          class: 'hero__meta',
          text: online
            ? '已经连上音源账号，直接打开账号里的歌单，或者搜一首歌。本地文件夹随时也能加。'
            : 'Muonium 会读取文件名、标签和内嵌封面，并为每首歌配上逐字歌词。',
        })
      );
      const actions = U.el('div', { class: 'hero__actions' });
      if (online) {
        const open = U.el('button', { class: 'btn btn--primary' }, [U.icon('playlist'), U.el('span', { text: '打开我的歌单' })]);
        open.addEventListener('click', () => MU.bus.emit('ui:navigate', 'online'));
        actions.appendChild(open);
        const find = U.el('button', { class: 'btn' }, [U.icon('search'), U.el('span', { text: '搜索在线歌曲' })]);
        find.addEventListener('click', () => MU.island.openSearch());
        actions.appendChild(find);
      } else {
        const add = U.el('button', { class: 'btn btn--primary' }, [U.icon('folder'), U.el('span', { text: '添加音乐文件夹' })]);
        add.addEventListener('click', () => MU.bus.emit('ui:addFolder'));
        actions.appendChild(add);
        if (MU.demoTracks && MU.demoTracks.length) {
          const demo = U.el('button', { class: 'btn' }, [U.icon('sparkle'), U.el('span', { text: '先听听示例' })]);
          demo.addEventListener('click', () => {
            const n = MU.library.loadDemo();
            if (n) {
              MU.island.notify(`已载入 ${n} 首示例曲目`, 'done');
              setTimeout(() => MU.views.playAll(MU.library.lib.tracks.filter((t) => t.isDemo)), 120);
            }
          });
          actions.appendChild(demo);
        }
      }
      info.appendChild(actions);
      hero.appendChild(info);
      return hero;
    }

    const hero = U.el('div', { class: 'hero glass glass--accent' });
    const artWrap = U.el('div', { class: 'hero__art' });
    const url = MU.tags.coverUrl(track);
    if (url) artWrap.appendChild(U.el('img', { src: url, alt: '' }));
    else {
      const ph = U.el('div', { class: 'card__placeholder' });
      ph.appendChild(U.el('img', { class: 'ph-mark', src: 'assets/logo.png', alt: '' }));
      artWrap.appendChild(ph);
    }
    hero.appendChild(artWrap);

    const info = U.el('div', { class: 'hero__info' });
    info.appendChild(U.el('div', { class: 'hero__kind', text: opts.resume ? '继续播放' : '从这里开始' }));
    info.appendChild(U.el('div', { class: 'hero__title truncate', text: track.title || track.name }));
    info.appendChild(U.el('div', { class: 'hero__meta truncate', text: [track.artist, track.album].filter(Boolean).join(' · ') || '未知歌手' }));

    const actions = U.el('div', { class: 'hero__actions' });
    /**
     * 播放上下文：要挑一个「包含这首歌、而且不止一首」的列表，
     * 否则按下一首就会原地打转。首页给的是「最近播放」，顺理成章往下切。
     */
    const contextList = () => {
      for (const l of [opts.list || [], MU.player.queue]) {
        if (l.length > 1 && l.some((t) => t && t.id === track.id)) return l;
      }
      const base = (opts.list || []).filter((t) => t && t.id !== track.id);
      return [track].concat(base);
    };
    const playBtn = U.el('button', { class: 'btn btn--primary' }, [U.icon('play'), U.el('span', { text: opts.resume ? '继续播放' : '播放' })]);
    playBtn.addEventListener('click', () => {
      const list = contextList();
      const i = list.findIndex((t) => t && t.id === track.id);
      const same = !!(MU.player.current && MU.player.current.id === track.id);
      const queueOk =
        same &&
        MU.player.queue.length > 1 &&
        !!(MU.player.queue[MU.player.index] && MU.player.queue[MU.player.index].id === track.id);
      if (same && queueOk) {
        MU.player.toggle();
        return;
      }
      if (same) {
        // 正在播这首但队列是残的（只有它自己或者索引错位）：只重建队列，别把播放打断
        MU.player.setQueue(list, i >= 0 ? i : 0);
        MU.player.play();
        return;
      }
      playTrackIn(track, list);
    });
    actions.appendChild(playBtn);
    const lyrBtn = U.el('button', { class: 'btn' }, [U.icon('lyrics'), U.el('span', { text: '歌词' })]);
    lyrBtn.addEventListener('click', () => {
      if (!(MU.player.current && MU.player.current.id === track.id)) playTrackIn(track, contextList());
      setTimeout(() => MU.lyricsView.openStage(), 200);
    });
    actions.appendChild(lyrBtn);
    info.appendChild(actions);
    hero.appendChild(info);
    return hero;
  }

  function cardGrid(items, onOpen, labelFn, subFn) {
    const shelf = U.el('div', { class: 'shelf' });
    for (const item of items) {
      const card = U.el('button', { class: 'card' });
      const art = coverNode(item.trackRef || item, 'card__art');
      const play = U.el('div', { class: 'card__play' });
      play.appendChild(U.icon('play'));
      art.appendChild(play);
      card.appendChild(art);
      const t = U.el('div', { class: 'card__title truncate', text: labelFn(item) });
      const s = U.el('div', { class: 'card__sub truncate', text: subFn(item) });
      card.appendChild(t);
      card.appendChild(s);
      card.addEventListener('click', () => onOpen(item));
      shelf.appendChild(card);
    }
    return shelf;
  }

  function section(title, moreLabel, moreFn, content) {
    const sec = U.el('div', { class: 'section' });
    const head = U.el('div', { class: 'section__head' });
    head.appendChild(U.el('div', { class: 'section__title', text: title }));
    if (moreLabel) {
      const m = U.el('button', { class: 'section__more' }, [U.el('span', { text: moreLabel }), U.icon('chevron-right')]);
      m.addEventListener('click', moreFn);
      head.appendChild(m);
    }
    sec.appendChild(head);
    sec.appendChild(content);
    return sec;
  }

  /* ---------------- home ---------------- */

  /** 本地库为空时首页的在线歌单区块：异步填充，切走就丢弃 */
  function onlineShelf() {
    const holder = U.el('div', { class: 'shelf' });
    holder.appendChild(U.el('div', { class: 'view__sub', text: '正在读取账号歌单…' }));
    const sec = section('我的歌单', '全部', () => MU.bus.emit('ui:navigate', 'online'), holder);
    MU.sources
      .playlists()
      .then((list) => {
        if (!sec.isConnected) return;
        holder.replaceChildren();
        const ok = (list || []).filter((p) => p && !p.error);
        if (!ok.length) {
          holder.appendChild(U.el('div', { class: 'view__sub', text: '没有读到歌单，去「在线歌单」看看登录状态。' }));
          return;
        }
        for (const p of ok.slice(0, 8)) holder.appendChild(playlistCard(p));
      })
      .catch(() => {
        if (sec.isConnected) holder.replaceChildren(U.el('div', { class: 'view__sub', text: '读取账号歌单失败' }));
      });
    return sec;
  }

  function renderHome(root) {
    const all = L().lib.tracks;
    const recent = L().recentTracks();
    const albums = L().albums();
    const lastId = MU.state.lastTrack;
    const lastTrack = lastId ? L().findTrack(lastId) : null;
    const heroTrack = MU.player.current || lastTrack || recent[0] || all[0] || null;
    const isResume = !!(MU.player.current || (heroTrack && MU.state.positions && MU.state.positions[heroTrack.id] > 3));

    const view = U.el('div', { class: 'view' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { class: 'view__eyebrow', text: greeting() }));
    left.appendChild(U.el('div', { class: 'view__title', text: '欢迎回来' }));
    // 本地库空但账号可用时，别拿「0 首歌曲」当欢迎词
    const onlineReady = !all.length && MU.sources && MU.sources.available();
    left.appendChild(
      U.el('div', {
        class: 'view__sub',
        text: all.length
          ? `${all.length} 首歌曲 · ${albums.length} 张专辑 · ${(MU.state.folders || []).length} 个文件夹`
          : onlineReady
            ? '本地库是空的 · 在线音源已连接'
            : '0 首歌曲 · 添加一个音乐文件夹开始',
      })
    );
    head.appendChild(left);

    const actions = U.el('div', { class: 'view__actions' });
    const searchBtn = U.el('button', { class: 'btn' }, [U.icon('search'), U.el('span', { text: '搜索' })]);
    searchBtn.addEventListener('click', () => MU.island.openSearch());
    actions.appendChild(searchBtn);
    head.appendChild(actions);
    view.appendChild(head);

    view.appendChild(heroCard(heroTrack, { resume: isResume, list: recent.length ? recent : all }));

    if (recent.length) {
      view.appendChild(
        section(
          '最近播放',
          '全部',
          () => MU.bus.emit('ui:navigate', 'recent'),
          cardGrid(recent.slice(0, 8), (t) => playTrackIn(t, recent), (t) => t.title || t.name, (t) => t.artist || '未知歌手')
        )
      );
    }

    // 本地库空、但账号能用：首页先给在线内容，别摆一排空区块
    if (!all.length && MU.sources && MU.sources.available()) view.appendChild(onlineShelf());

    if (albums.length) {
      view.appendChild(
        section(
          '专辑',
          '全部',
          () => MU.bus.emit('ui:navigate', 'playlists'),
          cardGrid(
            albums.slice(0, 8),
            (a) => MU.bus.emit('ui:openAlbum', a),
            (a) => a.title,
            (a) => `${a.artist} · ${a.tracks.length} 首`
          )
        )
      );
    }

    if (all.length) {
      const sorted = L().sortedTracks().slice(0, 10);
      view.appendChild(
        section(
          '全部歌曲',
          '查看全部',
          () => MU.bus.emit('ui:navigate', 'library'),
          renderSongTable(sorted, { emptyTitle: '音乐库是空的' })
        )
      );
    }
    // empty library: the hero card above already carries the call to action

    root.replaceChildren(view);
  }

  /* ---------------- library ---------------- */
  function renderLibrary(root, query) {
    const tracks = query ? L().search(query) : L().sortedTracks();
    const view = U.el('div', { class: 'view' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { class: 'view__eyebrow', text: query ? '搜索结果' : '音乐库' }));
    left.appendChild(U.el('div', { class: 'view__title', text: query ? `“${query}”` : '全部歌曲' }));
    left.appendChild(
      U.el('div', {
        class: 'view__sub',
        text: tracks.length ? `${tracks.length} 首${query ? '匹配' : ''}` : query ? '本地无结果' : '0 首',
      })
    );
    head.appendChild(left);

    const actions = U.el('div', { class: 'view__actions' });
    const searchWrap = U.el('div', { class: 'field' });
    const input = U.el('input', { type: 'search', placeholder: '搜索歌曲、歌手、专辑', value: query || '' });
    searchWrap.appendChild(U.icon('search'));
    searchWrap.appendChild(input);
    input.addEventListener('input', U.debounce(() => MU.bus.emit('ui:search', input.value.trim()), 120));
    actions.appendChild(searchWrap);

    const playAllBtn = U.el('button', { class: 'btn btn--primary' }, [U.icon('play'), U.el('span', { text: '播放全部' })]);
    playAllBtn.addEventListener('click', () => playAll(tracks));
    actions.appendChild(playAllBtn);
    head.appendChild(actions);
    view.appendChild(head);

    // 搜索时若本地没有结果但有音源，就不要拿本地空状态占满屏幕——
    // 下方马上会出现在线结果，那个空状态只会让人以为搜索失败。
    const hasOnline = Boolean(query && MU.sources && MU.sources.available());
    if (tracks.length || !hasOnline) {
      view.appendChild(
        renderSongTable(tracks, {
          emptyTitle: query ? '没有找到匹配的歌曲' : '音乐库是空的',
          emptyDesc: query ? '换个关键词试试，或检查文件名和标签。' : '添加一个音乐文件夹开始。',
        })
      );
    }

    // online source results, resolved asynchronously
    if (query && MU.sources && MU.sources.available()) {
      const holder = U.el('div');
      view.appendChild(section('在线音源', null, null, holder));
      const token = Date.now() + ':' + Math.random();
      renderLibrary._token = token;
      holder.appendChild(U.el('div', { class: 'view__sub', text: '正在搜索音源…' }));
      MU.sources
        .search(query)
        .then((list) => {
          if (renderLibrary._token !== token) return;
          holder.replaceChildren();
          if (!list.length) {
            holder.appendChild(U.el('div', { class: 'view__sub', text: '音源没有返回结果，检查脚本或换个关键词。' }));
            return;
          }
          holder.appendChild(renderOnlineList(list));
        })
        .catch(() => {
          if (renderLibrary._token !== token) return;
          holder.replaceChildren(U.el('div', { class: 'view__sub', text: '音源搜索失败' }));
        });
    }

    root.replaceChildren(view);
    syncCurrentRows();
  }

  function renderOnlineList(list) {
    const wrap = U.el('div', { class: 'online-list' });
    for (const s of list) {
      const row = U.el('button', { class: 'online-row' });
      const art = U.el('div', { class: 'online-row__art' });
      if (s.cover && /^https?:/i.test(s.cover)) {
        art.appendChild(U.el('img', { src: s.cover, alt: '', loading: 'lazy' }));
      }
      row.appendChild(art);

      const text = U.el('div', { class: 'online-row__text' });
      text.appendChild(U.el('div', { class: 'online-row__title truncate', text: s.title }));
      text.appendChild(U.el('div', { class: 'online-row__sub truncate', text: [s.artist, s.album].filter(Boolean).join(' · ') || '未知歌手' }));
      row.appendChild(text);

      row.appendChild(U.el('span', { class: 'online-row__src', text: s.sourceId }));
      // payType>0 表示平台侧要 VIP/付费：标出来，免得点了才发现取不到流
      const payType = s.raw && Number(s.raw.payType);
      if (payType > 0) {
        row.appendChild(U.el('span', { class: 'online-row__tag', text: 'VIP' }));
        row.dataset.paywall = '1';
      }
      row.appendChild(U.el('span', { class: 'online-row__dur', text: s.duration ? U.fmtTime(s.duration) : '' }));

      const play = U.el('span', { class: 'online-row__play' });
      play.appendChild(U.icon('play'));
      row.appendChild(play);

      row.addEventListener('click', () => MU.sources.play(s, list));
      wrap.appendChild(row);
    }
    return wrap;
  }

  /* ---------------- 在线歌单（音源账号） ---------------- */

  function playlistCard(p) {
    const card = U.el('button', { class: 'pl-card' });
    const art = U.el('div', { class: 'pl-card__art' });
    if (p.cover) {
      art.appendChild(U.el('img', { src: p.cover, alt: '', loading: 'lazy' }));
    } else {
      const ph = U.el('div', { class: 'card__placeholder' });
      ph.appendChild(U.icon('playlist'));
      art.appendChild(ph);
    }
    card.appendChild(art);
    card.appendChild(U.el('div', { class: 'pl-card__name truncate', text: p.name }));
    card.appendChild(
      U.el('div', {
        class: 'pl-card__sub truncate',
        text: (p.isFav ? '我喜欢' : '') + (p.isFav && p.count ? ' · ' : '') + (p.count ? p.count + ' 首' : ''),
      })
    );
    card.addEventListener('click', () => {
      MU.bus.emit('ui:navigate', {
        view: 'onlineList',
        params: { sourceId: p.sourceId, sourceName: p.sourceName, listId: p.id, name: p.name, count: p.count },
      });
    });
    return card;
  }

  /** 当前音源的显示名：没选就是「全部音源」 */
  function activeSourceName() {
    const id = (MU.state && MU.state.sourceActive) || '';
    if (!id) return '全部音源';
    const s = (MU.sources && MU.sources.state.list || []).find((x) => x.id === id);
    return s ? s.name || id : '全部音源';
  }

  function renderSourcePlaylists(root) {
    const view = U.el('div', { class: 'view' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { class: 'view__eyebrow', text: '音源账号' }));
    left.appendChild(U.el('div', { class: 'view__title', text: '我的歌单' }));
    const sub = U.el('div', { class: 'view__sub', text: '正在读取…' });
    left.appendChild(sub);
    head.appendChild(left);

    // 右上角常驻入口：登录 / 切音源都在这里，不用记 bat 的名字
    const actions = U.el('div', { class: 'view__actions' });
    const mgr = U.el('button', { class: 'btn' }, [U.icon('disc'), U.el('span', { text: activeSourceName() })]);
    mgr.title = '登录音源、切换当前音源';
    mgr.addEventListener('click', () => {
      if (MU.SourcePanel) MU.SourcePanel.open();
      else sub.textContent = '音源面板只在桌面版可用';
    });
    actions.appendChild(mgr);
    head.appendChild(actions);
    view.appendChild(head);

    const grid = U.el('div', { class: 'pl-grid' });
    view.appendChild(grid);
    root.replaceChildren(view);

    if (!MU.sources || !MU.sources.available()) {
      sub.textContent = '';
      grid.appendChild(emptyBlock('需要桌面版', '读取账号歌单只在桌面版可用。'));
      return;
    }

    MU.sources
      .playlists()
      .then((list) => {
        grid.replaceChildren();

        // 插件把「未登录」也当成一次失败抛出来，这里把它变成可操作的提示
        if (list.some((p) => p.error)) {
          sub.textContent = '';
          grid.appendChild(
            emptyBlock(
              '还没有登录音源账号',
              '在音源面板里用手机扫码登录，登录态只存在这台机器上。',
              '打开音源面板',
              () => {
                if (MU.SourcePanel) MU.SourcePanel.open();
                else MU.sources.openDir();
              }
            )
          );
          return;
        }
        if (!list.length) {
          sub.textContent = '';
          grid.appendChild(emptyBlock('没有读到歌单', '这个账号下没有歌单，或者插件不支持读取。'));
          return;
        }
        sub.textContent = `${list.length} 个歌单`;
        for (const p of list) grid.appendChild(playlistCard(p));
      })
      .catch(() => {
        sub.textContent = '';
        grid.replaceChildren(emptyBlock('读取失败', '检查音源插件是否正常。'));
      });
  }

  function renderSourcePlaylist(root, params) {
    const view = U.el('div', { class: 'view' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { class: 'view__eyebrow', text: params.sourceName || '在线歌单' }));
    left.appendChild(U.el('div', { class: 'view__title', text: params.name || '歌单' }));
    const sub = U.el('div', { class: 'view__sub', text: '正在读取…' });
    left.appendChild(sub);

    const actions = U.el('div', { class: 'view__actions' });
    const back = U.el('button', { class: 'btn' }, [U.el('span', { text: '返回歌单' })]);
    back.addEventListener('click', () => MU.bus.emit('ui:navigate', 'online'));
    actions.appendChild(back);
    head.appendChild(left);
    head.appendChild(actions);
    view.appendChild(head);

    const holder = U.el('div');
    const more = U.el('div', { class: 'pl-more' });
    view.appendChild(holder);
    view.appendChild(more);
    root.replaceChildren(view);

    const total = Number(params.count) || 0;
    let loaded = [];
    let page = 1;
    let loading = false;

    // 歌单可能上千首，一次只拉一页，滚到底再点
    async function loadPage() {
      if (loading) return;
      loading = true;
      try {
        const list = await MU.sources.playlistTracks(params.sourceId, params.listId, page);
        loaded = loaded.concat(list);
        holder.replaceChildren(
          loaded.length ? renderOnlineList(loaded) : emptyBlock('这个歌单是空的', '换一个歌单试试。')
        );
        sub.textContent = total ? `${loaded.length} / ${total} 首` : `${loaded.length} 首`;
        page += 1;
        more.replaceChildren();
        if (list.length && (!total || loaded.length < total)) {
          const btn = U.el('button', { class: 'btn' }, [U.el('span', { text: '加载更多' })]);
          btn.addEventListener('click', loadPage);
          more.appendChild(btn);
        }
      } catch (err) {
        sub.textContent = '';
        if (!loaded.length) holder.replaceChildren(emptyBlock('读不到歌单', (err && err.message) || '未知错误'));
      } finally {
        loading = false;
      }
    }

    loadPage();
  }

  /* ---------------- liked / recent ---------------- */
  function renderLiked(root) {
    const tracks = L().likedTracks();
    const view = U.el('div', { class: 'view' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { class: 'view__eyebrow', text: '收藏' }));
    left.appendChild(U.el('div', { class: 'view__title', text: '我喜欢的音乐' }));
    left.appendChild(U.el('div', { class: 'view__sub', text: `本地与在线收藏 · ${tracks.length} 首` }));
    head.appendChild(left);
    const actions = U.el('div', { class: 'view__actions' });
    if (tracks.length) {
      const b = U.el('button', { class: 'btn btn--primary' }, [U.icon('play'), U.el('span', { text: '播放' })]);
      b.addEventListener('click', () => playAll(tracks));
      actions.appendChild(b);
    }
    head.appendChild(actions);
    view.appendChild(head);
    view.appendChild(renderSongTable(tracks, { emptyTitle: '还没有喜欢的歌曲', emptyDesc: '在歌曲右侧点心形，就会收进这里。' }));
    root.replaceChildren(view);
    syncCurrentRows();

    // 账号里的「我喜欢」是平台上那份（几百首），和这里的本地收藏不是一回事。
    // 但用户心里都叫「我喜欢的」，所以给一条明确的路过去，而不是让他自己找。
    if (MU.sources && MU.sources.available()) {
      MU.sources
        .playlists()
        .then((list) => {
          if (!view.isConnected) return;
          const fav = (list || []).find((p) => p && p.isFav && !p.error);
          if (!fav) return;
          const b = U.el('button', { class: 'btn' }, [
            U.icon('heart'),
            U.el('span', { text: `账号的「我喜欢」${fav.count ? ' · ' + fav.count + ' 首' : ''}` }),
          ]);
          b.addEventListener('click', () => {
            MU.bus.emit('ui:navigate', {
              view: 'onlineList',
              params: { sourceId: fav.sourceId, sourceName: fav.sourceName, listId: fav.id, name: fav.name, count: fav.count },
            });
          });
          actions.appendChild(b);
        })
        .catch(() => {});
    }
  }

  function renderRecent(root) {
    const tracks = L().recentTracks();
    const view = U.el('div', { class: 'view' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { class: 'view__eyebrow', text: '时间线' }));
    left.appendChild(U.el('div', { class: 'view__title', text: '最近播放' }));
    left.appendChild(U.el('div', { class: 'view__sub', text: `${tracks.length} 首` }));
    head.appendChild(left);
    const actions = U.el('div', { class: 'view__actions' });
    if (tracks.length) {
      const b = U.el('button', { class: 'btn btn--primary' }, [U.icon('play'), U.el('span', { text: '接着播' })]);
      b.addEventListener('click', () => playAll(tracks));
      actions.appendChild(b);
    }
    head.appendChild(actions);
    view.appendChild(head);
    view.appendChild(renderSongTable(tracks, { emptyTitle: '还没有播放记录', emptyDesc: '播放过的歌曲会按时间出现在这里。' }));
    root.replaceChildren(view);
    syncCurrentRows();
  }

  /* ---------------- playlists (albums) ---------------- */
  function renderPlaylists(root) {
    const albums = L().albums();
    const artists = L().artists();
    const view = U.el('div', { class: 'view' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { class: 'view__eyebrow', text: '浏览' }));
    left.appendChild(U.el('div', { class: 'view__title', text: '歌单与专辑' }));
    left.appendChild(U.el('div', { class: 'view__sub', text: `${albums.length} 张专辑 · ${artists.length} 位歌手` }));
    head.appendChild(left);
    view.appendChild(head);

    if (!albums.length) {
      view.appendChild(emptyBlock('还没有专辑', '添加音乐文件夹后，Muonium 会按专辑标签自动归类。', '添加音乐文件夹', () => MU.bus.emit('ui:addFolder')));
      root.replaceChildren(view);
      return;
    }

    view.appendChild(
      section(
        '专辑',
        null,
        null,
        cardGrid(albums, (a) => MU.bus.emit('ui:openAlbum', a), (a) => a.title, (a) => `${a.artist} · ${a.tracks.length} 首`)
      )
    );
    view.appendChild(
      section(
        '歌手',
        null,
        null,
        cardGrid(artists, (a) => playAll(a.tracks), (a) => a.name, (a) => `${a.tracks.length} 首`)
      )
    );
    root.replaceChildren(view);
  }

  /* ---------------- album detail ---------------- */
  function renderAlbum(root, album) {
    const view = U.el('div', { class: 'view' });
    const hero = U.el('div', { class: 'hero glass glass--accent' });
    const art = U.el('div', { class: 'hero__art' });
    const url = album.cover ? MU.tags.coverUrl(Object.assign({ id: 'album:' + album.id, cover: album.cover })) : '';
    if (url) art.appendChild(U.el('img', { src: url, alt: '' }));
    else art.appendChild(U.el('div', { class: 'card__placeholder' }, U.icon('disc')));
    hero.appendChild(art);
    const info = U.el('div', { class: 'hero__info' });
    info.appendChild(U.el('div', { class: 'hero__kind', text: '专辑' }));
    info.appendChild(U.el('div', { class: 'hero__title', text: album.title }));
    info.appendChild(U.el('div', { class: 'hero__meta', text: `${album.artist} · ${album.tracks.length} 首` + (album.year ? ` · ${album.year}` : '') }));
    const actions = U.el('div', { class: 'hero__actions' });
    const playBtn = U.el('button', { class: 'btn btn--primary' }, [U.icon('play'), U.el('span', { text: '播放' })]);
    playBtn.addEventListener('click', () => playAll(album.tracks));
    actions.appendChild(playBtn);
    info.appendChild(actions);
    hero.appendChild(info);
    view.appendChild(hero);
    view.appendChild(renderSongTable(album.tracks, { hideAlbum: true }));
    root.replaceChildren(view);
    syncCurrentRows();
  }

  /* ---------------- party placeholder ---------------- */
  function renderParty(root) {
    const view = U.el('div', { class: 'view' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { class: 'view__eyebrow', text: '一起听' }));
    left.appendChild(U.el('div', { class: 'view__title', text: '同一个房间，同一首歌' }));
    left.appendChild(U.el('div', { class: 'view__sub', text: '局域网直连，不需要服务器' }));
    head.appendChild(left);
    view.appendChild(head);

    const card = U.el('div', { class: 'glass', style: 'padding:28px;border-radius:26px' });
    card.appendChild(U.el('div', { class: 'view__sub', style: 'font-size:13px;line-height:1.7;max-width:520px', text: '房间同步会广播当前曲目、播放进度和暂停状态。创建房间后把 IP 和端口告诉朋友，对方填入即可加入。' }));
    const row = U.el('div', { style: 'display:flex;gap:10px;margin-top:20px;flex-wrap:wrap' });
    const c1 = U.el('button', { class: 'btn btn--primary' }, [U.icon('users'), U.el('span', { text: '创建房间' })]);
    c1.addEventListener('click', () => MU.party && MU.party.createRoom());
    const c2 = U.el('button', { class: 'btn' }, [U.icon('plus'), U.el('span', { text: '加入房间' })]);
    c2.addEventListener('click', () => MU.party && MU.party.promptJoin());
    row.appendChild(c1);
    row.appendChild(c2);
    card.appendChild(row);
    view.appendChild(card);
    root.replaceChildren(view);
  }

  MU.views = {
    renderHome,
    renderLibrary,
    renderLiked,
    renderRecent,
    renderPlaylists,
    renderSourcePlaylists,
    renderSourcePlaylist,
    renderAlbum,
    renderParty,
    renderSongTable,
    playAll,
    playTrackIn,
    syncCurrentRows,
    emptyBlock,
    coverNode,
  };
})();
