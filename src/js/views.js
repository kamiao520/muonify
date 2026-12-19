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

  /* 首页那张续播卡以前只在创建时画一次按钮文案，播起来了还写着「继续播放」。
     这里按「当前歌 + 正在播」统一刷新所有 hero 播放按钮，监听只注册一次，
     不随 render 次数累积。 */
  let heroBound = false;
  function syncHeroPlay() {
    const playing = !!(MU.player && MU.player.playing);
    const curId = MU.player && MU.player.current ? MU.player.current.id : '';
    document.querySelectorAll('.hero__play').forEach((btn) => {
      // dataset 永远是字符串，current.id 可能来自不同来源，统一按字符串比
      const active = !!(playing && curId && String(btn.dataset.trackId) === String(curId));
      btn.classList.toggle('is-playing', active);
      const label = btn.querySelector('span');
      if (label) label.textContent = active ? '暂停' : btn.dataset.idle || '播放';
    });
  }
  function bindHeroPlay() {
    if (heroBound) return;
    heroBound = true;
    MU.bus.on('player:playstate', syncHeroPlay);
    MU.bus.on('player:track', syncHeroPlay);
  }

  function placeholder(track, cls) {
    const d = U.el('div', { class: cls || 'card__placeholder' });
    const title = String((track && (track.title || track.name)) || '?');
    const ch = Array.from(title)[0] || '?';
    // 按 id 算一个固定的色相：占位图不会是清一色的灰块，同一首每次也一样
    const key = String((track && track.id) || title);
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360;
    d.style.setProperty('--ph-h', String(h));
    d.appendChild(U.icon('note', 'ph-ic'));
    d.appendChild(U.el('span', { class: 'ph-letter', text: ch.toUpperCase() }));
    return d;
  }

  function coverNode(track, cls) {
    const wrap = U.el('div', { class: cls || 'card__art' });
    const url = track ? (MU.sources && MU.sources.coverFor ? MU.sources.coverFor(track) : '') || MU.tags.coverUrl(track) : '';
    if (url) {
      wrap.appendChild(U.el('img', { src: url, alt: '', loading: 'lazy' }));
    } else {
      wrap.appendChild(placeholder(track));
      // 平台没给图：去别的音源找一张，找到了原地换上去（不整页刷新）
      if (track && track.isRemote && MU.sources && MU.sources.ensureCover) {
        MU.sources.ensureCover(track).then((u) => {
          if (!u || !wrap.isConnected) return;
          wrap.replaceChildren(U.el('img', { src: u, alt: '', loading: 'lazy' }));
        });
      }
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

    if (!tracks.length) {
      return emptyBlock(opts.emptyTitle || '这里还没有歌曲', opts.emptyDesc || '添加音乐文件夹后，歌曲会自动出现在这里');
    }
    liveTables.add(wrap);
    return wrap;
  }

  /* 正在显示的表格只保留一个「高亮当前行」的同步入口。
     以前每张表都往 bus 挂一个监听且从不摘掉：每进一次音乐库就多一份闭包
     把整张表（最多 300 行 DOM）钉在内存里，切歌时还要把历史表全扫一遍。
     现在 bus 上只有一个模块级监听，页面被替换后由 pruneTables() 回收。 */
  const liveTables = new Set();

  function pruneTables() {
    for (const wrap of liveTables) {
      if (!wrap.isConnected) liveTables.delete(wrap);
    }
  }

  MU.bus.on('player:track', () => {
    pruneTables();
    syncCurrentRows();
  });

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
    ];
    // 在线歌曲可以整首落到本地；下次播放连平台取流都省了
    if (track.isRemote && track.sourceId && MU.sources && MU.sources.download) {
      items.push({ icon: 'download', label: '下载到本地', fn: () => MU.sources.download(track) });
    }
    items.push(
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
    );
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
            : 'Muonify 会读取文件名、标签和内嵌封面，并为每首歌配上逐字歌词。',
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
    const url = (MU.sources && MU.sources.coverFor ? MU.sources.coverFor(track) : '') || MU.tags.coverUrl(track);
    if (url) artWrap.appendChild(U.el('img', { src: url, alt: '' }));
    else {
      artWrap.appendChild(placeholder(track));
      if (track.isRemote && MU.sources && MU.sources.ensureCover) {
        MU.sources.ensureCover(track).then((u) => {
          if (!u || !artWrap.isConnected) return;
          artWrap.replaceChildren(U.el('img', { src: u, alt: '' }));
        });
      }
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
    const idleLabel = opts.resume ? '继续播放' : '播放';
    const playBtn = U.el('button', { class: 'btn btn--primary hero__play' }, [
      U.icon('play', 'ic--play'),
      U.icon('pause', 'ic--pause'),
      U.el('span', { text: idleLabel }),
    ]);
    playBtn.dataset.trackId = String(track.id || '');
    playBtn.dataset.idle = idleLabel;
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
    // 建好就对一次状态：如果这首歌此刻正在播，按钮直接是「暂停」
    bindHeroPlay();
    syncHeroPlay();
    // hero 这时候还没挂进文档，立即同步看不到按钮；下一帧再对一次
    requestAnimationFrame(syncHeroPlay);
    return hero;
  }

  function cardGrid(items, onOpen, labelFn, subFn, reasonFn) {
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
      const why = reasonFn ? String(reasonFn(item) || '') : '';
      if (why) card.appendChild(U.el('div', { class: 'card__reason truncate', text: why }));
      card.addEventListener('click', () => onOpen(item, card));
      shelf.appendChild(card);
    }
    return shelf;
  }

  function section(title, moreLabel, moreFn, content) {
    const sec = U.el('div', { class: 'section' });
    const head = U.el('div', { class: 'section__head' });
    head.appendChild(U.el('div', { class: 'section__title', text: title }));
    const tools = U.el('div', { class: 'section__tools' });
    head.appendChild(tools);
    if (moreLabel) {
      const m = U.el('button', { class: 'section__more' }, [U.el('span', { text: moreLabel }), U.icon('chevron-right')]);
      m.addEventListener('click', moreFn);
      tools.appendChild(m);
    }
    sec.appendChild(head);
    sec.appendChild(content);
    sec._tools = tools;
    return sec;
  }

  /* 给一个渲染好的网格加「只露一行，其余收起」：平台当天给多少就渲染多少，
     默认只显示一行，点「展开全部」再放开；窗口宽度变化时重算一行几张。 */
  function foldable(grid, total, unit) {
    const cards = () => Array.from(grid.children);
    const state = { expanded: false };
    const label = U.el('span', { text: '展开全部 ' + total + ' ' + (unit || '首') });
    const btn = U.el('button', { class: 'section__more daily-toggle', type: 'button' }, [
      label,
      U.icon('chevron-down'),
    ]);

    function collapse() {
      for (const c of cards()) c.classList.remove('is-folded');
      const first = cards()[0];
      if (!first) return 0;
      const top = first.offsetTop;
      let n = 0;
      while (n < cards().length && cards()[n].offsetTop === top) n++;
      for (let i = n; i < cards().length; i++) cards()[i].classList.add('is-folded');
      return n;
    }
    function sync() {
      if (state.expanded) {
        for (const c of cards()) c.classList.remove('is-folded');
        btn.classList.add('is-open');
        label.textContent = '收起';
        btn.hidden = false;
        return;
      }
      const n = collapse();
      btn.classList.remove('is-open');
      label.textContent = '展开全部 ' + total + ' ' + (unit || '首');
      // 一行就能放下时不需要折叠按钮
      btn.hidden = n >= total;
    }
    btn.addEventListener('click', () => {
      state.expanded = !state.expanded;
      sync();
    });
    const onResize = U.debounce(() => {
      if (!grid.isConnected) {
        window.removeEventListener('resize', onResize);
        return;
      }
      if (!state.expanded) sync();
    }, 120);
    window.addEventListener('resize', onResize);
    return { btn, sync };
  }

  /* 卡片网格版：list 交给 cardGrid 渲染，再套折叠 */
  function collapsibleGrid(list, onOpen, labelFn, subFn, unit, reasonFn) {
    const grid = cardGrid(list, onOpen, labelFn, subFn, reasonFn);
    const f = foldable(grid, list.length, unit);
    return { grid, btn: f.btn, sync: f.sync };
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
        for (const p of ok) holder.appendChild(playlistCard(p));
        const f = foldable(holder, ok.length, '个');
        sec._tools.appendChild(f.btn);
        requestAnimationFrame(() => {
          if (holder.isConnected) f.sync();
        });
      })
      .catch(() => {
        if (sec.isConnected) holder.replaceChildren(U.el('div', { class: 'view__sub', text: '读取账号歌单失败' }));
      });
    return sec;
  }

  /* 在线发现：每日推荐 / 排行榜 / 推荐歌单 / 热搜。内容都从「当前音源」取，
     换音源就换一套；哪个音源没实现对应能力，对应区块直接不出现。
     返回四个独立区块，首页按「每日推荐 → 最近播放 → 榜单/歌单 → 热搜」摆。 */
  function discoveryShelf() {
    const dailyHolder = U.el('div');
    dailyHolder.appendChild(U.el('div', { class: 'view__sub', text: '正在读取在线内容…' }));
    // 注意：collapsibleGrid 自己就是 .shelf（grid 容器），holder 只能是普通 div，
    // 再套一层 .shelf 会变成「网格里放网格」，卡片全被挤成一列。
    const rankHolder = U.el('div');
    const recHolder = U.el('div');
    const hotHolder = U.el('div', { class: 'hotwords' });
    const pickHolder = U.el('div');

    const dailySec = section('每日推荐', '', null, dailyHolder);
    dailySec.querySelector('.section__title').appendChild(U.el('span', { class: 'section__hint', text: '每天更新' }));
    // 精选：标题和内容都由当前音源决定（酷狗/网易/QQ/汽水各不相同），
    // 数据回来前先藏着，避免先闪一个空区块。
    const pickSec = section('精选', '', null, pickHolder);
    pickSec.hidden = true;
    const rankSec = section('排行榜', '', null, rankHolder);
    const recSec = section('推荐歌单', '', null, recHolder);
    const hotSec = section('热搜', '', null, hotHolder);

    MU.sources
      .discovery()
      .then((r) => {
        if (!dailySec.isConnected) return;
        if (!r || r.ok === false) {
          dailySec.remove();
          pickSec.remove();
          rankSec.remove();
          recSec.remove();
          hotSec.remove();
          return;
        }

        if (r.daily && r.daily.length) {
          const list = r.daily;
          const dg = collapsibleGrid(list, (t) => MU.sources.play(t, list), (t) => t.title || t.name, (t) => t.artist || '未知歌手', '首');
          dailyHolder.replaceChildren(dg.grid);
          dailySec._tools.appendChild(dg.btn);
          // 先挂进页面量出一行有几张，再折叠
          requestAnimationFrame(() => {
            if (dg.grid.isConnected) dg.sync();
          });
        } else dailySec.remove();

        if (r.picks && Array.isArray(r.picks.items) && r.picks.items.length) {
          const pk = r.picks;
          const title = pickSec.querySelector('.section__title');
          title.textContent = pk.title || '精选';
          if (pk.hint) title.appendChild(U.el('span', { class: 'section__hint', text: pk.hint }));

          if (pk.kind === 'playlists') {
            const pg = collapsibleGrid(
              pk.items,
              (p, card) => {
                MU.hero.begin(card);
                MU.bus.emit('ui:navigate', {
                  view: 'onlineList',
                  params: {
                    sourceId: r.sourceId,
                    listId: p.id,
                    name: p.name,
                    count: Number(p.count) || 0,
                    sourceName: r.sourceName,
                    cover: p.cover,
                  },
                });
              },
              (p) => p.name,
              (p) => p.intro || '精选歌单',
              '个'
            );
            pickHolder.replaceChildren(pg.grid);
            pickSec._tools.appendChild(pg.btn);
            requestAnimationFrame(() => {
              if (pg.grid.isConnected) pg.sync();
            });
          } else {
            const list = pk.items;
            const pg = collapsibleGrid(
              list,
              (t) => MU.sources.play(t, list),
              (t) => t.title || t.name,
              (t) => t.artist || '未知歌手',
              '首',
              (t) => t.reason || ''
            );
            pickHolder.replaceChildren(pg.grid);
            pickSec._tools.appendChild(pg.btn);
            requestAnimationFrame(() => {
              if (pg.grid.isConnected) pg.sync();
            });
          }
          pickSec.hidden = false;
        } else pickSec.remove();

        if (r.ranks && r.ranks.length) {
          // 榜单当虚拟歌单：宿主按 rank:<id> 取曲目，详情页直接复用。
          // 网易云的榜本身就是歌单，kind=playlist，直接按歌单 id 读。
          const rg = collapsibleGrid(
            r.ranks,
            (rk, card) => {
              MU.hero.begin(card);
              MU.bus.emit('ui:navigate', {
                view: 'onlineList',
                params: {
                  sourceId: r.sourceId,
                  listId: rk.kind === 'playlist' ? rk.id : 'rank:' + rk.id,
                  name: rk.name,
                  count: 0,
                  sourceName: r.sourceName,
                  cover: rk.cover,
                },
              });
            },
            (rk) => rk.name,
            (rk) => rk.intro || '榜单',
            '个'
          );
          rankHolder.replaceChildren(rg.grid);
          rankSec._tools.appendChild(rg.btn);
          requestAnimationFrame(() => {
            if (rg.grid.isConnected) rg.sync();
          });
        } else rankSec.remove();

        if (r.recommends && r.recommends.length) {
          const pg = collapsibleGrid(
            r.recommends,
            (p, card) => {
              MU.hero.begin(card);
              MU.bus.emit('ui:navigate', {
                view: 'onlineList',
                params: {
                  sourceId: r.sourceId,
                  listId: p.id,
                  name: p.name,
                  count: Number(p.count) || 0,
                  sourceName: r.sourceName,
                  cover: p.cover,
                },
              });
            },
            (p) => p.name,
            (p) => p.intro || '推荐歌单',
            '个'
          );
          recHolder.replaceChildren(pg.grid);
          recSec._tools.appendChild(pg.btn);
          requestAnimationFrame(() => {
            if (pg.grid.isConnected) pg.sync();
          });
        } else recSec.remove();

        if (r.hot && r.hot.length) {
          hotHolder.replaceChildren();
          for (const kw of r.hot) {
            const chip = U.el('button', { class: 'hotword' }, [U.el('span', { text: kw })]);
            chip.addEventListener('click', () => {
              MU.island.openSearch();
              // 搜索框由灵动岛自己清空，填词要等它打开后
              setTimeout(() => {
                const inp = document.querySelector('#island-input');
                if (!inp) return;
                inp.value = kw;
                inp.dispatchEvent(new Event('input', { bubbles: true }));
              }, 220);
            });
            hotHolder.appendChild(chip);
          }
        } else hotSec.remove();
      })
      .catch(() => {
        dailySec.remove();
        rankSec.remove();
        recSec.remove();
        hotSec.remove();
      });

    return { daily: dailySec, picks: pickSec, ranks: rankSec, recommends: recSec, hot: hotSec };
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

    // 在线发现：跟着当前音源走，本地库空不空都展示。
    // 每日推荐紧跟继续播放；榜单/歌单放在最近播放之后；热搜垫在页面靠后。
    const online = !!(MU.sources && MU.sources.available());
    const disc = online ? discoveryShelf() : null;
    if (disc) view.appendChild(disc.daily);
    // 精选紧跟每日推荐：标题/内容都由音源决定，没数据时这块自己隐藏
    if (disc) view.appendChild(disc.picks);

    if (recent.length) {
      const cg = collapsibleGrid(
        recent,
        (t) => playTrackIn(t, recent),
        (t) => t.title || t.name,
        (t) => t.artist || '未知歌手',
        '首'
      );
      const sec = section('最近播放', '全部', () => MU.bus.emit('ui:navigate', 'recent'), cg.grid);
      sec._tools.appendChild(cg.btn);
      view.appendChild(sec);
      requestAnimationFrame(() => {
        if (cg.grid.isConnected) cg.sync();
      });
    }

    if (disc) {
      view.appendChild(disc.ranks);
      view.appendChild(disc.recommends);
    }

    // 本地库空、但账号能用：首页先给在线内容，别摆一排空区块
    if (!all.length && online) view.appendChild(onlineShelf());

    if (albums.length) {
      const cg = collapsibleGrid(
        albums,
        (a) => MU.bus.emit('ui:openAlbum', a),
        (a) => a.title,
        (a) => `${a.artist} · ${a.tracks.length} 首`,
        '张'
      );
      const sec = section('专辑', '全部', () => MU.bus.emit('ui:navigate', 'playlists'), cg.grid);
      sec._tools.appendChild(cg.btn);
      view.appendChild(sec);
      requestAnimationFrame(() => {
        if (cg.grid.isConnected) cg.sync();
      });
    }

    if (disc) view.appendChild(disc.hot);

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

  /* 在线行的心形同步的是平台账号里的「我喜欢」。
     状态变了（点过、或者后台把已喜欢列表拉回来了）统一重画一次，监听只注册一遍。 */
  let onlineLikeBound = false;
  function bindOnlineLikes() {
    if (onlineLikeBound) return;
    onlineLikeBound = true;
    const repaint = () => {
      document.querySelectorAll('.online-row__like').forEach((el) => {
        const s = el._song;
        if (!s || !MU.sources || !MU.sources.isLiked) return;
        const liked = MU.sources.isLiked(s);
        el.replaceChildren(U.icon(liked ? 'heart-fill' : 'heart'));
        el.classList.toggle('is-liked', liked);
        el.title = liked ? '在平台账号里已喜欢，点一下取消' : '同步到平台账号的「我喜欢」';
      });
    };
    MU.bus.on('source:like', repaint);
    MU.bus.on('source:likedLoaded', repaint);
  }

  function onlineLikeNode(song) {
    const like = U.el('span', { class: 'online-row__like' });
    like._song = song;
    const liked = !!(MU.sources && MU.sources.isLiked && MU.sources.isLiked(song));
    like.appendChild(U.icon(liked ? 'heart-fill' : 'heart'));
    like.classList.toggle('is-liked', liked);
    like.title = liked ? '在平台账号里已喜欢，点一下取消' : '同步到平台账号的「我喜欢」';
    like.addEventListener('click', (e) => {
      e.stopPropagation();
      if (MU.sources && MU.sources.likeSong) MU.sources.likeSong(song);
    });
    return like;
  }

  /** 列表表头：歌曲 / 专辑 / 时长，跟数据行共用同一套网格列宽 */
  function onlineListHead() {
    const head = U.el('div', { class: 'online-list__head' });
    head.appendChild(U.el('span', { class: 'online-list__head-idx', text: '#' }));
    head.appendChild(U.el('span'));
    head.appendChild(U.el('span', { text: '歌曲' }));
    head.appendChild(U.el('span', { text: '专辑' }));
    head.appendChild(U.el('span', { class: 'online-list__head-dur', text: '时长' }));
    head.appendChild(U.el('span'));
    return head;
  }

  /* 在线列表照酷狗那样按列排：序号 · 封面 · 歌名/歌手 · 专辑 · 时长 · 心形。
     用 grid 而不是 flex：flex 下副标题多长就把专辑列推多远，几行的专辑会左右乱跳。
     分组页里不会混音源，就不必每行重复一遍「kugou」；只有混合结果（搜索）才在歌手后面缀上。 */
  function renderOnlineList(list, opts) {
    const o = opts || {};
    const single =
      typeof o.singleSource === 'boolean'
        ? o.singleSource
        : new Set(list.map((s) => s && s.sourceId).filter(Boolean)).size <= 1;
    const wrap = U.el('div', { class: 'online-list' });

    if (o.header) wrap.appendChild(onlineListHead());

    let n = 0;
    for (const s of list) {
      n += 1;
      const row = U.el('button', { class: 'online-row' });

      // 01 / 02 …：等宽数字，播放时由封面上的播放键顶掉视觉重心
      row.appendChild(U.el('span', { class: 'online-row__idx', text: String(n).padStart(2, '0') }));

      const art = U.el('div', { class: 'online-row__art' });
      if (s.cover && /^https?:/i.test(s.cover)) {
        art.appendChild(U.el('img', { src: s.cover, alt: '', loading: 'lazy' }));
      } else {
        // 没图不要留白：给个带首字母的色块，比空白干净
        art.appendChild(placeholder(s));
      }
      const play = U.el('span', { class: 'online-row__play' });
      play.appendChild(U.icon('play'));
      art.appendChild(play);
      row.appendChild(art);

      const text = U.el('div', { class: 'online-row__text' });
      const titleLine = U.el('div', { class: 'online-row__title-line' });
      titleLine.appendChild(U.el('span', { class: 'online-row__title truncate', text: s.title }));
      // payType>0 表示平台侧要 VIP/付费：贴在歌名后，而不是单独占一列
      const payType = s.raw && Number(s.raw.payType);
      if (payType > 0) {
        titleLine.appendChild(U.el('span', { class: 'online-row__tag', text: 'VIP' }));
        row.dataset.paywall = '1';
      }
      text.appendChild(titleLine);
      const sub = s.artist || '未知歌手';
      text.appendChild(
        U.el('div', {
          class: 'online-row__sub truncate',
          text: !single && s.sourceId ? `${sub} · ${s.sourceName || s.sourceId}` : sub,
        })
      );
      row.appendChild(text);

      row.appendChild(U.el('span', { class: 'online-row__album truncate', text: s.album || '' }));
      row.appendChild(U.el('span', { class: 'online-row__dur', text: s.duration ? U.fmtTime(s.duration) : '' }));
      row.appendChild(
        MU.sources && MU.sources.likeSong ? onlineLikeNode(s) : U.el('span', { class: 'online-row__like is-blank' })
      );

      row.addEventListener('click', () => MU.sources.play(s, list));
      wrap.appendChild(row);
    }

    // 把各音源「已喜欢」的 id 拉回来，心形才知道哪些已经红着
    if (MU.sources && MU.sources.ensureLikedIds) {
      const ids = Array.from(new Set(list.map((s) => s && s.sourceId).filter(Boolean)));
      for (const id of ids) MU.sources.ensureLikedIds(id);
    }
    bindOnlineLikes();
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
    // 名字本来就叫「我喜欢」，副标题再重复一次就变成「我喜欢我喜欢」
    card.appendChild(
      U.el('div', {
        class: 'pl-card__sub truncate',
        text: p.count ? p.count + ' 首' : p.isFav ? '账号收藏' : '',
      })
    );
    card.addEventListener('click', () => {
      MU.hero.begin(card);
      MU.bus.emit('ui:navigate', {
        view: 'onlineList',
        params: { sourceId: p.sourceId, sourceName: p.sourceName, listId: p.id, name: p.name, count: p.count, cover: p.cover },
      });
    });
    return card;
  }

  /** 当前音源的显示名（同一时刻只有一家） */
  function activeSourceName() {
    const id = (MU.sources && MU.sources.activeId && MU.sources.activeId()) || (MU.state && MU.state.sourceActive) || '';
    if (!id) return '音源';
    return (MU.sources && MU.sources.nameOf && MU.sources.nameOf(id)) || id;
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

        /* 歌单是「所有已装音源一起问」的结果：只要有一家没登录，就会带一条 error 回来。
           之前只要看到任何一条 error 就整页判定未登录，装了几家只登一家时，登了的那家
           也被一起吃掉。现在把成功项和失败项分开：有歌单就照常显示，全部失败才提示扫码。 */
        const okList = list.filter((p) => p && !p.error && p.id);
        const failed = list.filter((p) => p && p.error);
        const activeName = MU.sources.nameOf(MU.sources.activeId()) || '当前音源';

        if (!okList.length) {
          sub.textContent = '';
          grid.appendChild(
            list.length
              ? emptyBlock(
                  `${activeName} 还没登录`,
                  (failed[0] && failed[0].error) || '在音源面板里用手机扫码登录，登录态只存在这台机器上。',
                  '打开音源面板',
                  () => {
                    if (MU.SourcePanel) MU.SourcePanel.open({ onClose: () => view.isConnected && MU.bus.emit('ui:navigate', 'online') });
                    else MU.sources.openDir();
                  }
                )
              : emptyBlock('没有读到歌单', '这个账号下没有歌单，或者插件不支持读取。')
          );
          return;
        }

        sub.textContent = `${activeName} · ${okList.length} 个歌单`;
        for (const p of okList) grid.appendChild(playlistCard(p));
      })
      .catch(() => {
        sub.textContent = '';
        grid.replaceChildren(emptyBlock('读取失败', '检查音源插件是否正常。'));
      });
  }

  /* ---------------- 封面 Hero 过渡 ----------------
     点歌单时把卡片封面「飞」到详情页顶部：落点由详情页自己提供，
     中间用 transform 动画（合成层，不触发重排）。 */
  const pendingHero = { rect: null, src: '' };

  function beginHero(card) {
    if (!card) return;
    const img = card.querySelector('img');
    const art = card.querySelector('.pl-card__art') || card.querySelector('.card__art') || card;
    if (!img || !img.src) return;
    pendingHero.rect = art.getBoundingClientRect();
    pendingHero.src = img.src;
  }

  function consumeHero(target) {
    const from = pendingHero.rect;
    const src = pendingHero.src;
    pendingHero.rect = null;
    pendingHero.src = '';
    if (!from || !target || !target.getBoundingClientRect) return;

    const to = target.getBoundingClientRect();
    if (!from.width || !to.width) return;

    const scale = from.width / to.width;
    const dx = from.left - to.left;
    const dy = from.top - to.top;

    const clone = U.el('img', { class: 'hero-fly', src });
    clone.style.left = to.left + 'px';
    clone.style.top = to.top + 'px';
    clone.style.width = to.width + 'px';
    clone.style.height = to.height + 'px';
    target.style.visibility = 'hidden';
    document.body.appendChild(clone);

    const anim = clone.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
        { transform: 'translate(0, 0) scale(1)' },
      ],
      { duration: 340, easing: 'cubic-bezier(.22,.61,.36,1)' }
    );
    const done = () => {
      clone.remove();
      target.style.visibility = '';
    };
    anim.onfinish = done;
    anim.oncancel = done;
  }

  MU.hero = { begin: beginHero, consume: consumeHero };

  function renderSourcePlaylist(root, params) {
    const view = U.el('div', { class: 'view' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div', { class: 'hero' });

    // 顶部大封面：既好看，也是 Hero 过渡的落点
    const heroArt = U.el('div', { class: 'hero-art' });
    let heroImg = null;
    if (params.cover) {
      heroImg = U.el('img', { src: params.cover, alt: '' });
      heroArt.appendChild(heroImg);
    } else {
      const ph = U.el('div', { class: 'card__placeholder' });
      ph.appendChild(U.icon('playlist'));
      heroArt.appendChild(ph);
    }
    left.appendChild(heroArt);

    const meta = U.el('div', { class: 'hero-meta' });
    meta.appendChild(U.el('div', { class: 'view__eyebrow', text: params.sourceName || '在线歌单' }));
    meta.appendChild(U.el('div', { class: 'view__title', text: params.name || '歌单' }));
    const sub = U.el('div', { class: 'view__sub', text: '正在读取…' });
    meta.appendChild(sub);
    left.appendChild(meta);

    const actions = U.el('div', { class: 'view__actions' });
    // 回「刚才点进来那一页」：从首页榜单进来就回首页，从在线歌单进来就回在线歌单
    actions.appendChild(backButton('online'));
    head.appendChild(left);
    head.appendChild(actions);
    view.appendChild(head);

    const holder = U.el('div');
    const more = U.el('div', { class: 'pl-more' });
    view.appendChild(holder);
    view.appendChild(more);
    root.replaceChildren(view);
    if (heroImg) MU.hero.consume(heroImg);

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
          loaded.length ? renderOnlineList(loaded, { singleSource: true, header: true }) : emptyBlock('这个歌单是空的', '换一个歌单试试。')
        );
        // 随机播放要在这批歌里抽，而不是上一页留下的队列
        if (loaded.length) MU.player.setPageContext(loaded, params.name || '歌单');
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

  /* ---------------- liked / recent ----------------
     「我喜欢的音乐」就是账号里那份：用户心里只有一个「我喜欢」，
     以前本地收藏和平台收藏各占一页、还互相跳转，等于把一件事拆成两件。
     现在平台列表在最上面，本地收藏（如果有）收在最后一段。 */

  function renderLiked(root) {
    renderLikedPage(root, { eyebrow: '收藏' });
  }

  function renderOnlineLiked(root) {
    renderLikedPage(root, { eyebrow: '收藏' });
  }

  function renderLikedPage(root, opts) {
    const localTracks = L().likedTracks();
    const view = U.el('div', { class: 'view' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { class: 'view__eyebrow', text: (opts && opts.eyebrow) || '收藏' }));
    left.appendChild(U.el('div', { class: 'view__title', text: '我喜欢的音乐' }));
    const sub = U.el('div', { class: 'view__sub', text: '正在读取账号收藏…' });
    left.appendChild(sub);
    head.appendChild(left);

    const actions = U.el('div', { class: 'view__actions' });
    head.appendChild(actions);
    view.appendChild(head);

    const body = U.el('div');
    view.appendChild(body);
    root.replaceChildren(view);

    let token = 0;

    /* 这一页能播的歌：各音源已经加载的收藏 + 本地收藏。
       登记给播放器，切到随机播放时才不会拿着上一页的队列乱抽。 */
    const ctxMap = new Map();
    const syncPageContext = () => {
      const all = [];
      for (const arr of ctxMap.values()) all.push(...arr);
      if (!all.length && localTracks.length) all.push(...localTracks);
      if (all.length) MU.player.setPageContext(all, '我喜欢');
      else MU.player.clearPageContext();
    };

    const paintLocal = () => {
      if (!localTracks.length) return;
      const sec = U.el('div', { class: 'section' });
      const h = U.el('div', { class: 'section__head' });
      h.appendChild(U.el('div', { class: 'section__title', text: '本地收藏' }));
      const more = U.el('button', { class: 'section__more' }, [U.el('span', { text: '播放' })]);
      more.addEventListener('click', () => playAll(localTracks));
      h.appendChild(more);
      sec.appendChild(h);
      sec.appendChild(
        renderSongTable(localTracks, { emptyTitle: '还没有喜欢的歌曲', emptyDesc: '在歌曲右侧点心形，就会收进这里。' })
      );
      body.appendChild(sec);
      syncPageContext();
    };

    const load = async () => {
      const mine = ++token;
      actions.replaceChildren();
      const refresh = U.el('button', { class: 'btn' }, [U.el('span', { text: '刷新' })]);
      refresh.addEventListener('click', () => load());
      actions.appendChild(refresh);

      body.replaceChildren();
      sub.textContent = '正在读取账号收藏…';

      if (!MU.sources || !MU.sources.available()) {
        sub.textContent = localTracks.length ? `本地收藏 · ${localTracks.length} 首` : '';
        paintLocal();
        if (!localTracks.length) body.appendChild(emptyBlock('还没有喜欢的歌曲', '在歌曲右侧点心形，就会收进这里。'));
        return;
      }

      let groups = [];
      let failed = null;
      try {
        groups = await MU.sources.likedSongs(null, 1);
      } catch (err) {
        failed = err;
      }
      if (mine !== token || !view.isConnected) return;

      if (failed) {
        sub.textContent = localTracks.length ? `本地收藏 · ${localTracks.length} 首` : '';
        body.appendChild(emptyBlock('读取账号收藏失败', (failed && failed.message) || '检查音源插件是否正常。'));
        paintLocal();
        return;
      }

      const ok = groups.filter((g) => g && !g.error && (g.list || []).length);
      const empty = groups.filter((g) => g && !g.error && !(g.list || []).length);
      const errored = groups.filter((g) => g && g.error);
      const onlineTotal = ok.reduce((n, g) => n + (g.list || []).length, 0);
      const activeName = MU.sources.nameOf(MU.sources.activeId()) || '当前音源';

      // 只有一个当前音源：标题里直接写它是谁，不再报「N 个音源未登录」
      const bits = [];
      if (ok.length) bits.push(`${activeName} · ${onlineTotal} 首`);
      else if (errored.length) bits.push(`${activeName} · 未登录`);
      if (localTracks.length) bits.push(`本地 ${localTracks.length} 首`);
      sub.textContent = bits.join(' · ');

      if (onlineTotal) {
        const playBtn = U.el('button', { class: 'btn btn--primary' }, [U.icon('play'), U.el('span', { text: '播放' })]);
        playBtn.addEventListener('click', () => playAll(ok.reduce((acc, g) => acc.concat(g.list || []), [])));
        actions.insertBefore(playBtn, actions.firstChild);
      }

      for (const g of groups) {
        if (!g) continue;
        const sec = U.el('div', { class: 'section' });
        const h = U.el('div', { class: 'section__head' });
        h.appendChild(U.el('div', { class: 'section__title', text: `${g.sourceName} · 我喜欢` }));
        if (g.total) h.appendChild(U.el('div', { class: 'section__more', text: `${g.total} 首` }));
        sec.appendChild(h);

        if (g.error) {
          sec.appendChild(U.el('div', { class: 'view__sub', text: g.error }));
          body.appendChild(sec);
          continue;
        }
        if (!(g.list || []).length) {
          sec.appendChild(U.el('div', { class: 'view__sub', text: '这个账号还没有喜欢任何歌曲。' }));
          body.appendChild(sec);
          continue;
        }

        const holder = U.el('div');
        const more = U.el('div', { class: 'pl-more' });
        sec.appendChild(holder);
        sec.appendChild(more);
        body.appendChild(sec);

        let loaded = (g.list || []).slice();
        let page = 1;
        const paint = () => {
          holder.replaceChildren(renderOnlineList(loaded, { singleSource: true, header: true }));
          ctxMap.set(g.sourceId, loaded);
          syncPageContext();
          more.replaceChildren();
          if (g.hasMore) {
            const btn = U.el('button', { class: 'btn' }, [U.el('span', { text: '加载更多' })]);
            btn.addEventListener('click', async () => {
              btn.disabled = true;
              try {
                const next = await MU.sources.likedSongs(g.sourceId, page + 1);
                const seg = (next || []).find((x) => x && x.sourceId === g.sourceId);
                if (seg && seg.list && seg.list.length) {
                  page += 1;
                  loaded = loaded.concat(seg.list);
                  g.hasMore = seg.hasMore;
                  paint();
                } else {
                  g.hasMore = false;
                  paint();
                }
              } catch {
                g.hasMore = false;
                paint();
              }
            });
            more.appendChild(btn);
          }
        };
        paint();
      }

      paintLocal();

      if (!onlineTotal && !localTracks.length) {
        if (errored.length) {
          body.appendChild(
            emptyBlock(
              `${activeName} 还没登录`,
              errored[0].error || '在音源面板扫码登录后，账号收藏会出现在这里。',
              '打开音源面板',
              () => {
                if (MU.SourcePanel) MU.SourcePanel.open({ onClose: () => load() });
              }
            )
          );
        } else {
          const hint = empty.length
            ? '账号里还没有喜欢任何歌曲，点歌曲右侧的心形就会同步过去。'
            : '在音源面板扫码登录后，账号收藏会出现在这里。';
          body.appendChild(emptyBlock('还没有喜欢的歌曲', hint));
        }
      }
      syncCurrentRows();
    };

    load();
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
      view.appendChild(emptyBlock('还没有专辑', '添加音乐文件夹后，Muonify 会按专辑标签自动归类。', '添加音乐文件夹', () => MU.bus.emit('ui:addFolder')));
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
    actions.appendChild(backButton('library'));
    info.appendChild(actions);
    hero.appendChild(info);
    view.appendChild(hero);
    view.appendChild(renderSongTable(album.tracks, { hideAlbum: true }));
    root.replaceChildren(view);
    // 播放器记一下：这一页是这张专辑，随机只在这批歌里抽
    MU.player.setPageContext(album.tracks, album.title || '专辑');
    syncCurrentRows();
  }

  /* 详情页统一的「返回来处」按钮：点了回到进入这一页之前的那一页。
     没有历史时退回 fallback（比如直接打开专辑详情，就回音乐库）。 */
  function backButton(fallbackView, label) {
    const btn = U.el('button', { class: 'btn btn--back' }, [
      U.icon('back'),
      U.el('span', { text: label || '返回' }),
    ]);
    btn.title = '返回上一页（Alt + ←）';
    btn.addEventListener('click', () => MU.nav.back(fallbackView));
    return btn;
  }

  /* ---------------- party placeholder ---------------- */
  /* ---------------- 一起听 ----------------
     两种房间：
       酷狗房间 —— 房间开在酷狗，两边连同一个房间号，不需要公网 IP，
                   酷狗那边的一起听通常只给两个人。
       局域网   —— 自己起一个 WebSocket 中转，人数不限，但要同一个网络。 */

  let partyMode = '';
  let partyTouched = false;
  let lastPartyProvider = null;
  let partyUnsub = null;
  let kgDraft = '';
  let neDraft = '';

  /** 当前音源：网易云/酷狗都有官方房间；其他音源只留局域网 */
  function partyProvider() {
    return (MU.sources && MU.sources.activeId && MU.sources.activeId()) || '';
  }
  function partyNativeKind() {
    const id = partyProvider();
    if (id === 'netease') return 'netease';
    if (!id || id === 'kugou' || id === 'local') return 'kugou';
    return '';
  }

  function renderParty(root) {
    if (partyUnsub) {
      partyUnsub();
      partyUnsub = null;
    }

    const providerId = partyProvider();
    const nativeKind = partyNativeKind();
    // 换音源就把 tab 选择重置回该音源的默认项
    if (lastPartyProvider !== providerId) {
      partyTouched = false;
      lastPartyProvider = providerId;
    }
    const srcName = MU.sources && MU.sources.nameOf ? MU.sources.nameOf(providerId) : '';

    /* 说明文字跟着 tab 走：选中哪个房间类型，就只解释那一种 */
    function subTextFor(mode) {
      if (mode === 'netease') return '房间开在网易云，双人跨网络';
      if (mode === 'kugou') return '房间开在酷狗，双人跨网络';
      if (nativeKind) return '局域网房间不限人数，但要同一个网络';
      return (srcName || '这个音源') + '没有官方一起听；局域网房间不限人数，但要同一个网络';
    }

    const view = U.el('div', { class: 'view' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { class: 'view__title', text: '一起听' }));
    const sub = U.el('div', { class: 'view__sub' });
    left.appendChild(sub);
    head.appendChild(left);
    view.appendChild(head);

    const tabs = U.el('div', { class: 'seg party-tabs' });
    const panel = U.el('div', { class: 'party-panel' });
    const tabDefs = nativeKind === 'netease'
      ? [
          { id: 'netease', label: '一起听房间' },
          { id: 'lan', label: '局域网房间' },
        ]
      : nativeKind === 'kugou'
        ? [
            { id: 'kugou', label: '一起听房间' },
            { id: 'lan', label: '局域网房间' },
          ]
        : [{ id: 'lan', label: '局域网房间' }];
    if (!partyTouched) partyMode = nativeKind || 'lan';
    for (const def of tabDefs) {
      const btn = U.el('button', { class: 'seg__btn' + (partyMode === def.id ? ' is-active' : ''), text: def.label });
      btn.addEventListener('click', () => {
        if (partyMode === def.id) return;
        partyMode = def.id;
        partyTouched = true;
        for (const b of U.$$('.seg__btn', tabs)) b.classList.toggle('is-active', b === btn);
        paint();
      });
      tabs.appendChild(btn);
    }
    view.appendChild(tabs);
    view.appendChild(panel);

    function paint() {
      sub.textContent = subTextFor(partyMode);
      if (partyMode === 'netease') paintNetease(panel);
      else if (partyMode === 'kugou') paintKugou(panel);
      else paintLan(panel);
    }

    paint();
    root.replaceChildren(view);

    partyUnsub = MU.bus.on('party:changed', () => {
      if ((partyMode === 'kugou' || partyMode === 'netease') && panel.isConnected) paint();
    });
  }

  function paintLan(panel) {
    const card = U.el('div', { class: 'glass party-card' });
    card.appendChild(
      U.el('div', {
        class: 'view__sub',
        style: 'font-size:13px;line-height:1.7;max-width:520px',
        text: '房间同步会广播当前曲目、播放进度和暂停状态。创建房间后把 IP 和端口告诉朋友，对方填入即可加入。',
      })
    );
    const row = U.el('div', { class: 'party-actions' });
    const c1 = U.el('button', { class: 'btn btn--primary' }, [U.icon('users'), U.el('span', { text: '创建房间' })]);
    c1.addEventListener('click', () => MU.party && MU.party.createRoom());
    const c2 = U.el('button', { class: 'btn' }, [U.icon('plus'), U.el('span', { text: '加入房间' })]);
    c2.addEventListener('click', () => MU.party && MU.party.promptJoin());
    row.appendChild(c1);
    row.appendChild(c2);
    card.appendChild(row);
    const wrap = U.el('div', { class: 'party-stack' }, [card]);
    panel.replaceChildren(wrap);
  }

  function paintNetease(panel) {
    const ne = MU.neParty;
    if (!ne || !ne.available || !ne.available()) {
      panel.replaceChildren(
        U.el('div', { class: 'glass party-card' }, [
          U.el('div', { class: 'party-hint', text: '一起听房间只能在桌面版用。' }),
        ])
      );
      return;
    }
    const snap = ne.snapshot();
    if (!snap.account || !snap.account.loggedIn) {
      if (ne.maybeRefreshAccount) ne.maybeRefreshAccount();
      const card = U.el('div', { class: 'glass party-card' });
      card.appendChild(U.el('div', { class: 'party-hint', text: '先用网易云账号登录，房间才能开在网易云那边。' }));
      const btn = U.el('button', { class: 'btn btn--primary', text: '去登录网易云' });
      btn.addEventListener('click', () => {
        const opener = document.querySelector('#btn-sources');
        if (opener) opener.click();
      });
      card.appendChild(U.el('div', { class: 'party-actions' }, [btn]));
      panel.replaceChildren(card);
      return;
    }
    if (!snap.active) {
      panel.replaceChildren(paintNeEntry(snap));
      return;
    }
    panel.replaceChildren(paintNeRoom(snap));
  }

  function paintNeEntry(snap) {
    const wrap = U.el('div', { class: 'party-stack' });

    const mine = U.el('div', { class: 'glass party-card' });
    const who = U.el('div', { class: 'party-who' });
    who.appendChild(U.el('span', { class: 'party-dot' }));
    who.appendChild(U.el('span', { text: `已登录 ${snap.account.nickname || '网易云账号'}` }));
    mine.appendChild(who);
    mine.appendChild(
      U.el('div', {
        class: 'party-hint',
        text: '建房后把邀请码或分享链接发给对面，TA 在下面粘贴就能进。房间由网易云托管，双人跨网络。',
      })
    );
    if (snap.error) mine.appendChild(U.el('div', { class: 'party-error', text: snap.error }));
    const row = U.el('div', { class: 'party-actions' });
    const create = U.el('button', { class: 'btn btn--primary' + (snap.busy ? ' is-busy' : '') }, [
      U.icon('users'),
      U.el('span', { text: snap.busy ? '正在建房…' : '开一个房间' }),
    ]);
    create.addEventListener('click', async () => {
      if (snap.busy) return;
      await MU.neParty.create();
    });
    row.appendChild(create);
    mine.appendChild(row);
    mine.appendChild(
      U.el('div', {
        class: 'party-note',
        text: '双方都要登录网易云；房主用网易云音源播放，房客会自动跟随。',
      })
    );
    wrap.appendChild(mine);

    const join = U.el('div', { class: 'glass party-card' });
    join.appendChild(U.el('div', { class: 'party-card__title', text: '加入别人的房间' }));
    const field = U.el('div', { class: 'field party-field' });
    field.appendChild(U.icon('plus'));
    const input = U.el('input', {
      type: 'text',
      placeholder: '粘贴网易云一起听链接，或 netease:房间:房主ID',
      value: neDraft,
    });
    input.addEventListener('input', () => {
      neDraft = input.value;
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go();
    });
    field.appendChild(input);
    join.appendChild(field);
    const go = async () => {
      const text = input.value.trim();
      if (!text) return;
      await MU.neParty.join(text);
    };
    const joinBtn = U.el('button', { class: 'btn', text: '加入' });
    joinBtn.addEventListener('click', go);
    join.appendChild(U.el('div', { class: 'party-actions' }, [joinBtn]));
    join.appendChild(
      U.el('div', {
        class: 'party-note',
        text: '链接形如 https://st.music.163.com/listen-together/share/…，也可以直接填 netease:房间ID:房主ID。',
      })
    );
    wrap.appendChild(join);

    return wrap;
  }

  function paintNeRoom(snap) {
    const wrap = U.el('div', { class: 'party-stack' });
    const card = U.el('div', { class: 'glass party-card' });
    const headRow = U.el('div', { class: 'party-card__head' });
    const titleBox = U.el('div');
    titleBox.appendChild(U.el('div', { class: 'party-card__title', text: '网易云一起听' }));
    const sub = U.el('div', {
      class: 'party-room__sub',
      style: 'word-break:break-all',
      text: `${snap.role === 'host' ? '你是房主' : '你在跟随房主'} · ${snap.invite}`,
    });
    titleBox.appendChild(sub);
    headRow.appendChild(titleBox);
    const copy = U.el('button', { class: 'btn btn--tiny', text: '复制邀请码' });
    copy.addEventListener('click', () => {
      navigator.clipboard
        .writeText(snap.invite)
        .then(() => MU.island.notify('邀请码已复制，发给对面就行', 'done'))
        .catch(() => MU.island.notify('复制失败', 'error'));
    });
    headRow.appendChild(copy);
    card.appendChild(headRow);

    const local = snap.now || (MU.player && MU.player.current);
    const command = snap.state && snap.state.playCommand;
    const playing = MU.player.playing || (command && command.playStatus === 'PLAY');
    const now = U.el('div', { class: 'party-now' });
    now.appendChild(U.el('div', { class: 'party-now__label', text: '房间里在放' }));
    now.appendChild(
      U.el('div', {
        class: 'party-now__title',
        text: (local && local.title) || (command && command.targetSongId ? '正在同步房间曲目…' : '还没开始放'),
      })
    );
    if (local && local.artist) now.appendChild(U.el('div', { class: 'party-now__artist', text: local.artist }));
    if (playing) now.appendChild(U.el('span', { class: 'party-live', text: '播放中' }));
    card.appendChild(now);

    if (snap.members && snap.members.length) {
      const people = U.el('div', { class: 'party-people' });
      for (const person of snap.members) {
        const chip = U.el('div', { class: 'party-person' + (person.host ? ' is-host' : '') });
        chip.appendChild(U.el('span', { class: 'party-person__name', text: person.nickname || person.userId }));
        if (person.host) chip.appendChild(U.el('span', { class: 'party-person__tag', text: '房主' }));
        people.appendChild(chip);
      }
      card.appendChild(people);
    } else {
      card.appendChild(U.el('div', { class: 'party-note', text: '等人进来…' }));
    }

    if (snap.error) card.appendChild(U.el('div', { class: 'party-error', text: snap.error }));

    const actions = U.el('div', { class: 'party-actions' });
    const leave = U.el('button', { class: 'btn', text: snap.role === 'host' ? '解散房间' : '离开房间' });
    leave.addEventListener('click', () => MU.neParty.leave());
    actions.appendChild(leave);
    if (snap.shareUrl) {
      const link = U.el('button', { class: 'btn btn--tiny', text: '复制分享链接' });
      link.addEventListener('click', () => {
        navigator.clipboard
          .writeText(snap.shareUrl)
          .then(() => MU.island.notify('分享链接已复制，发到网易云也能打开', 'done'))
          .catch(() => MU.island.notify('复制失败', 'error'));
      });
      actions.appendChild(link);
    }
    card.appendChild(actions);
    wrap.appendChild(card);
    return wrap;
  }

  function paintKugou(panel) {
    const kg = MU.kgParty;
    if (!kg || !kg.available || !kg.available()) {
      panel.replaceChildren(
        U.el('div', { class: 'glass party-card' }, [
          U.el('div', { class: 'party-hint', text: '一起听房间只能在桌面版用。' }),
        ])
      );
      return;
    }
    const snap = kg.snapshot();

    if (!snap.account || !snap.account.loggedIn) {
      // 刚在音源面板登录过的话，这一页要能自己发现
      if (kg.maybeRefreshAccount) kg.maybeRefreshAccount();
      const card = U.el('div', { class: 'glass party-card' });
      card.appendChild(U.el('div', { class: 'party-hint', text: '先用酷狗账号登录，房间才能开在酷狗那边。' }));
      const btn = U.el('button', { class: 'btn btn--primary', text: '去登录酷狗' });
      btn.addEventListener('click', () => {
        const opener = document.querySelector('#btn-sources');
        if (opener) opener.click();
      });
      card.appendChild(U.el('div', { class: 'party-actions' }, [btn]));
      panel.replaceChildren(card);
      return;
    }

    if (!snap.active) {
      panel.replaceChildren(paintKgEntry(snap));
      return;
    }
    panel.replaceChildren(paintKgRoom(snap));
  }

  function paintKgEntry(snap) {
    const wrap = U.el('div', { class: 'party-stack' });

    const mine = U.el('div', { class: 'glass party-card' });
    const who = U.el('div', { class: 'party-who' });
    who.appendChild(U.el('span', { class: 'party-dot' }));
    who.appendChild(U.el('span', { text: `已登录 ${snap.account.nickname || '酷狗账号'}` }));
    mine.appendChild(who);
    mine.appendChild(
      U.el('div', {
        class: 'party-hint',
        text: '建房后把邀请码发给对面，TA 在下面粘贴就能进。房间由酷狗托管，视频通话那种公网穿透就不需要了。',
      })
    );
    if (snap.error) mine.appendChild(U.el('div', { class: 'party-error', text: snap.error }));
    const row = U.el('div', { class: 'party-actions' });
    const create = U.el('button', { class: 'btn btn--primary' + (snap.busy ? ' is-busy' : '') }, [
      U.icon('users'),
      U.el('span', { text: snap.busy ? '正在建房…' : '开一个房间' }),
    ]);
    create.addEventListener('click', async () => {
      if (snap.busy) return;
      await MU.kgParty.create();
    });
    row.appendChild(create);
    mine.appendChild(row);
    mine.appendChild(
      U.el('div', {
        class: 'party-note',
        text: '双人房由酷狗托管，上限两个人；先进房才能同步，谁先开都行。',
      })
    );
    wrap.appendChild(mine);

    const join = U.el('div', { class: 'glass party-card' });
    join.appendChild(U.el('div', { class: 'party-card__title', text: '加入别人的房间' }));
    const field = U.el('div', { class: 'field party-field' });
    field.appendChild(U.icon('plus'));
    const input = U.el('input', { type: 'text', placeholder: '邀请码，或直接填房间号', value: kgDraft });
    input.addEventListener('input', () => {
      kgDraft = input.value;
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go();
    });
    field.appendChild(input);
    join.appendChild(field);
    const go = async () => {
      const text = input.value.trim();
      if (!text) return;
      await MU.kgParty.join(text);
    };
    const joinBtn = U.el('button', { class: 'btn', text: '加入' });
    joinBtn.addEventListener('click', go);
    join.appendChild(U.el('div', { class: 'party-actions' }, [joinBtn]));
    wrap.appendChild(join);

    const square = U.el('div', { class: 'glass party-card' });
    const titleRow = U.el('div', { class: 'party-card__head' });
    titleRow.appendChild(U.el('div', { class: 'party-card__title', text: '广场上的房间' }));
    const refresh = U.el('button', { class: 'btn btn--tiny', text: '刷新' });
    titleRow.appendChild(refresh);
    square.appendChild(titleRow);
    const listBox = U.el('div', { class: 'party-rooms' });
    listBox.appendChild(U.el('div', { class: 'party-note', text: '正在读取…' }));
    square.appendChild(listBox);

    const load = async () => {
      const rooms = await MU.kgParty.square(1);
      listBox.replaceChildren();
      if (!rooms.length) {
        listBox.appendChild(U.el('div', { class: 'party-note', text: '广场暂时没有房间' }));
        return;
      }
      for (const room of rooms) {
        const rowEl = U.el('div', { class: 'party-room' });
        const info = U.el('div', { class: 'party-room__info' });
        info.appendChild(U.el('div', { class: 'party-room__name', text: room.name || '未命名房间' }));
        const sub = [room.owner, room.memberCount ? `${room.memberCount} 人` : '', room.songName ? `♪ ${room.songName}` : '']
          .filter(Boolean)
          .join(' · ');
        info.appendChild(U.el('div', { class: 'party-room__sub', text: sub }));
        rowEl.appendChild(info);
        const btn = U.el('button', { class: 'btn btn--tiny', text: '加入' });
        btn.addEventListener('click', () => MU.kgParty.join(`kugou:1009:${room.roomId}`));
        rowEl.appendChild(btn);
        listBox.appendChild(rowEl);
      }
    };
    refresh.addEventListener('click', load);
    load();
    wrap.appendChild(square);

    return wrap;
  }

  function paintKgRoom(snap) {
    const wrap = U.el('div', { class: 'party-stack' });

    const card = U.el('div', { class: 'glass party-card' });
    const headRow = U.el('div', { class: 'party-card__head' });
    const titleBox = U.el('div');
    titleBox.appendChild(U.el('div', { class: 'party-card__title', text: snap.roomName || '一起听房间' }));
    titleBox.appendChild(
      U.el('div', { class: 'party-room__sub', text: `${snap.role === 'host' ? '你是房主' : '你在跟随房主'} · ${snap.invite}` })
    );
    headRow.appendChild(titleBox);
    const copy = U.el('button', { class: 'btn btn--tiny', text: '复制邀请码' });
    copy.addEventListener('click', () => {
      navigator.clipboard
        .writeText(snap.invite)
        .then(() => MU.island.notify('邀请码已复制，发给对面就行', 'done'))
        .catch(() => MU.island.notify('复制失败', 'error'));
    });
    headRow.appendChild(copy);
    card.appendChild(headRow);

    const state = snap.state;
    // 房主用非酷狗音源时，房间快照里没有曲目 —— 显示自己正在放的那首
    const local = MU.player && MU.player.current;
    const title = (state && state.title) || (snap.role === 'host' && local ? local.title : '');
    const artist = (state && state.artist) || (snap.role === 'host' && local ? local.artist : '');
    const playing = state && state.title ? state.playing : snap.role === 'host' && MU.player ? MU.player.playing : false;
    const now = U.el('div', { class: 'party-now' });
    now.appendChild(U.el('div', { class: 'party-now__label', text: '房间里在放' }));
    now.appendChild(U.el('div', { class: 'party-now__title', text: title || '还没开始放' }));
    if (artist) now.appendChild(U.el('div', { class: 'party-now__artist', text: artist }));
    if (playing) now.appendChild(U.el('span', { class: 'party-live', text: '播放中' }));
    card.appendChild(now);

    if (snap.members && snap.members.length) {
      const ownerId = String((state && state.ownerId) || '');
      const people = U.el('div', { class: 'party-people' });
      for (const person of snap.members) {
        const isHost = person.host || (ownerId && String(person.userId) === ownerId);
        const chip = U.el('div', { class: 'party-person' + (isHost ? ' is-host' : '') });
        chip.appendChild(U.el('span', { class: 'party-person__name', text: person.nickname || person.userId }));
        if (isHost) chip.appendChild(U.el('span', { class: 'party-person__tag', text: '房主' }));
        people.appendChild(chip);
      }
      card.appendChild(people);
    } else {
      card.appendChild(U.el('div', { class: 'party-note', text: '等人进来…' }));
    }

    if (snap.error) card.appendChild(U.el('div', { class: 'party-error', text: snap.error }));

    const actions = U.el('div', { class: 'party-actions' });
    const leave = U.el('button', { class: 'btn', text: snap.role === 'host' ? '解散房间' : '离开房间' });
    leave.addEventListener('click', () => MU.kgParty.leave());
    actions.appendChild(leave);
    card.appendChild(actions);
    wrap.appendChild(card);

    const chat = U.el('div', { class: 'glass party-card' });
    chat.appendChild(U.el('div', { class: 'party-card__title', text: '房间聊天' }));
    const log = U.el('div', { class: 'party-chat' });
    // ⟪mu⟫ 开头的是跨音源同步用的管道消息，不是人说的话
    const messages = (snap.messages || []).filter((m) => !String((m && m.text) || '').startsWith('⟪mu⟫'));
    if (!messages.length) log.appendChild(U.el('div', { class: 'party-note', text: '还没有人说话' }));
    for (const msg of messages.slice(-30)) {
      const line = U.el('div', { class: 'party-chat__line' });
      line.appendChild(U.el('span', { class: 'party-chat__who', text: (msg.nickname || '匿名') + '：' }));
      line.appendChild(U.el('span', { text: msg.text }));
      log.appendChild(line);
    }
    chat.appendChild(log);

    const field = U.el('div', { class: 'field party-field' });
    const input = U.el('input', { type: 'text', placeholder: '说点什么…', value: kgDraft });
    input.addEventListener('input', () => {
      kgDraft = input.value;
    });
    const send = async () => {
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      kgDraft = '';
      await MU.kgParty.send(text);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') send();
    });
    field.appendChild(input);
    chat.appendChild(field);
    const sendBtn = U.el('button', { class: 'btn btn--tiny', text: '发送' });
    sendBtn.addEventListener('click', send);
    chat.appendChild(U.el('div', { class: 'party-actions' }, [sendBtn]));
    wrap.appendChild(chat);

    return wrap;
  }

  MU.views = {
    renderHome,
    renderLibrary,
    renderLiked,
    renderRecent,
    renderPlaylists,
    renderSourcePlaylists,
    renderSourcePlaylist,
    renderOnlineLiked,
    renderAlbum,
    renderParty,
    renderSongTable,
    playAll,
    playTrackIn,
    syncCurrentRows,
    pruneTables,
    emptyBlock,
    coverNode,
  };
})();
