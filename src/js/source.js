/* ============================================================
   source.js — streaming source plugin bridge (renderer side)
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;
  const api = window.muonium;

  const state = {
    list: [],
    available: false,
    loading: false,
    lastQuery: '',
  };

  /* 首页每次返回都会重新渲染，发现区/账号歌单如果每次都等网络，
     就会先闪占位、再整页跳一下。这里短期缓存，返回时首帧直接是完整内容；
     过期后先用旧内容顶上，再在后台悄悄刷新。 */
  const CACHE_TTL = 5 * 60 * 1000;
  const discoveryCache = new Map(); // sourceId -> { at, day, data, pending }
  const playlistsCache = new Map();

  /* 本地日期：跨过 0 点后强制重取一次在线发现，避免应用一直开着还显示昨天的
     每日推荐/热歌精选。平台接口自己按天轮换，这里只负责让缓存别跨天。 */
  function localDayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function available() {
    return !!(api && api.sources);
  }

  async function init(reload) {
    if (!available()) return [];
    try {
      state.list = await api.sources.list(!!reload);
      state.available = state.list.length > 0;
    } catch {
      state.list = [];
      state.available = false;
    }
    return state.list;
  }

  /* 当前音源：同一时刻只用这一家。
     以前「首选」只影响搜索，账号、歌单、喜欢还是几家混在一起，登录了新的也看不出来。
     现在所有入口都走它——首页、搜索、在线歌单、「我喜欢」、侧栏账号卡。 */
  function activeId() {
    const saved = (MU.state && MU.state.sourceActive) || '';
    // 列表还没读到就别急着判「插件被删了」：那会把用户选好的音源白白清掉
    if (!state.list.length) return saved;
    if (saved && state.list.some((s) => s.id === saved)) return saved;
    /* 没选过 / 选的那家被卸载了：先落到第一家，但不要在这里落盘。
       启动早期 store 可能还没把上次选的音源读回来，这时写盘会把用户的
       选择覆盖成列表第一家（表现为「每次启动都变成汽水」）。 */
    return state.list[0] ? state.list[0].id : '';
  }

  function activeSource() {
    return state.list.find((s) => s.id === activeId()) || null;
  }

  function nameOf(sourceId) {
    const s = state.list.find((x) => x && x.id === sourceId);
    return (s && s.name) || sourceId || '';
  }

  /** 切换当前音源：存盘 + 通知界面重画（首页、账号卡、当前页都跟着换） */
  function setActive(id) {
    const next = String(id || '');
    const changed = (MU.state.sourceActive || '') !== next;
    MU.state.sourceActive = next;
    if (MU.store && MU.store.save) MU.store.save();
    MU.bus.emit('source:active', { sourceId: next, changed });
    return next;
  }

  /** 登录成功后调用：没选过就切过去，已经选了也刷新一遍账号和列表 */
  function adopt(id) {
    if (!id) return;
    invalidateSourceData(id);
    if (!MU.state.sourceActive || MU.state.sourceActive !== id) setActive(id);
    else MU.bus.emit('source:active', { sourceId: id, changed: false });
  }

  async function search(keyword) {
    if (!available() || !keyword) return [];
    if (!state.list.length) await init(true);
    if (!state.list.length) return [];
    state.loading = true;
    state.lastQuery = keyword;
    try {
      // 同一时刻只用当前这一家，不把几家的结果混在一起
      const sid = activeId();
      const results = await api.sources.search(keyword, sid || undefined);
      return Array.isArray(results) ? results : [];
    } catch (err) {
      console.warn('[source] search failed', err);
      return [];
    } finally {
      state.loading = false;
    }
  }

  /** convert a source result into a playable track (url resolved lazily) */
  function toTrack(song) {
    return {
      id: 'src:' + song.sourceId + ':' + song.id,
      path: 'src:' + song.sourceId + ':' + song.id,
      name: song.title,
      ext: '.mp3',
      title: song.title,
      artist: song.artist,
      album: song.album,
      duration: song.duration,
      cover: null,
      coverUrl: song.cover || '',
      language: song.language || '',
      lyricsRaw: '',
      isRemote: true,
      sourceId: song.sourceId,
      raw: song.raw || song,
      parsed: true,
      url: '',
    };
  }

  /** 只取歌词，不碰取流；已经拿到/确认没有就跳过 */
  async function fetchLyric(track) {
    if (!track || !track.isRemote) return track;
    if (track.lyricsRaw || track.lyricFailed) return track;
    try {
      const res2 = await api.sources.lyric(track.sourceId, { id: track.id, title: track.title, raw: track.raw });
      // 宿主统一回 { lyric, credits }；老插件回纯字符串也兼容
      const text = typeof res2 === 'string' ? res2 : res2 && res2.lyric;
      if (text) {
        track.lyricsRaw = text;
        track.lyricsSource = 'source';
        if (res2 && Array.isArray(res2.credits) && res2.credits.length) track.credits = res2.credits;
        // 搜索/歌单接口常缺语言字段，歌词那边知道得更准
        if (!track.language && res2 && res2.language) track.language = res2.language;
      } else {
        track.lyricFailed = true;
      }
    } catch {
      track.lyricFailed = true;
    }
    // 歌词比音频晚到：load() 早就发过 player:track 了，这里补一次通知，
    // 否则歌词页会停在「正在获取」不再刷新。有没有歌词都要通知，好让界面收掉等待态。
    MU.bus.emit('player:lyric', track);
    return track;
  }

  /** 「音源:曲目:音质」：平台每次取流的地址都带新 token，url 哈希不能当身份 */
  function trackKeyOf(track, quality) {
    return `${track.sourceId || ''}:${track.id || ''}:${quality || ''}`;
  }

  /** 把稳定 key 挂到代理地址上，宿主落缓存时一起记下来 */
  function withTrackKey(proxy, trackKey) {
    if (!proxy) return proxy;
    const sep = proxy.includes('?') ? '&' : '?';
    return proxy + sep + 't=' + encodeURIComponent(trackKey);
  }

  /* opts.silent：给「预取下一首」用，不弹「正在取流…」 */
  async function resolve(track, opts) {
    if (!track || !track.isRemote) return track;
    const silent = !!(opts && opts.silent);
    const quality = qualityOf(track.sourceId);
    if (!track.url) {
      // 先问宿主：这首歌有没有落过盘？命中就直接播本地，连平台接口都不打
      if (api && api.mediaCachedUrl) {
        try {
          const cached = await api.mediaCachedUrl({ sourceId: track.sourceId, id: track.id, quality });
          if (cached) {
            track.url = cached;
            track.cached = true;
          }
        } catch {}
      }
    }
    if (!track.url) {
      if (!silent) MU.island.notify('正在取流…', 'download');
      const res = await api.sources.url(track.sourceId, { id: track.id, title: track.title, raw: track.raw }, quality);
      if (!res || !res.ok) throw new Error((res && res.error) || '取流失败');
      // 实际音质由音源返回，平台降档时这里拿到的是真实值
      if (res.quality && res.quality.label) {
        track.audio = res.quality;
        // 128 档可能只给试听片段，得说清楚，别让人以为放的是整首
        if (res.quality.trial) {
          track.trial = true;
          MU.island.notify('这首歌只提供试听片段', 'info');
        }
        // 播放条的音质徽标在 player:track 那一刻还是空的（取流没完成），补一次
        MU.bus.emit('player:quality', track);
      }
      if (!track.language && track.raw && track.raw.language) track.language = track.raw.language;
      // 缓存按「请求的档位」记，避免平台临时降档导致下次切歌查不到同一条
      track.url = withTrackKey(res.proxy, trackKeyOf(track, quality));
    }
    // 已经取过流但歌词还没到的曲目（比如从队列恢复），这里也会补一次
    await fetchLyric(track);
    return track;
  }

  async function play(song, contextList) {
    const track = song.__track || toTrack(song);
    try {
      await resolve(track);
    } catch (err) {
      const name = track.title || track.name || '这首歌';
      MU.island.notify(`《${name}》无法播放：${err.message}`, 'error');
      return;
    }
    const list = (contextList || [song]).map((s) => s.__track || toTrack(s));
    const i = list.findIndex((t) => t.id === track.id);
    MU.player.setQueue(list, i >= 0 ? i : 0);
    MU.player.load(track, true);
    MU.player.pushRecent(track);
  }

  /** 账号信息（头像/昵称/会员）。只问当前音源；未登录返回带 error 的对象或 null。 */
  async function account() {
    if (!available()) return null;
    if (!state.list.length) await init(true);
    const id = activeId();
    if (!id) return null;
    try {
      return await api.sources.account(id);
    } catch {
      return null;
    }
  }

  /** 当前音源的账号歌单（插件可选能力）。未登录时返回带 error 的项，由界面提示。 */
  async function playlists() {
    if (!available()) return [];
    if (!state.list.length) await init(true);
    const id = activeId();
    if (!id) return [];

    const now = Date.now();
    const rec = playlistsCache.get(id);
    if (rec) {
      if (rec.data) {
        if (now - rec.at > CACHE_TTL && !rec.pending) {
          rec.pending = fetchPlaylists(id)
            .then((list) => {
              rec.data = list;
              rec.at = Date.now();
              return list;
            })
            .catch(() => null)
            .finally(() => {
              rec.pending = null;
            });
        }
        return rec.data;
      }
      if (rec.pending) return rec.pending;
    }

    const entry = rec || { at: 0, data: null, pending: null };
    playlistsCache.set(id, entry);
    entry.pending = fetchPlaylists(id)
      .then((list) => {
        entry.data = list;
        entry.at = Date.now();
        return list;
      })
      .catch(() => [])
      .finally(() => {
        entry.pending = null;
      });
    return entry.pending;
  }

  async function fetchPlaylists(id) {
    try {
      return await api.sources.playlists(id);
    } catch {
      return [];
    }
  }

  async function discovery(sourceId) {
    if (!available()) return { ok: false, error: '需要桌面版' };
    if (!state.list.length) await init(true);
    const id = sourceId || activeId() || '';

    const now = Date.now();
    const day = localDayKey();
    const rec = discoveryCache.get(id);
    if (rec) {
      if (rec.data) {
        if ((now - rec.at > CACHE_TTL || rec.day !== day) && !rec.pending) {
          rec.pending = fetchDiscovery(id)
            .then((r) => {
              if (r && r.ok) {
                rec.data = r;
                rec.at = Date.now();
                rec.day = day;
              }
              return r;
            })
            .catch(() => null)
            .finally(() => {
              rec.pending = null;
            });
        }
        return rec.data;
      }
      if (rec.pending) return rec.pending;
    }

    const entry = rec || { at: 0, day, data: null, pending: null };
    discoveryCache.set(id, entry);
    entry.pending = fetchDiscovery(id)
      .then((r) => {
        if (r && r.ok) {
          entry.data = r;
          entry.at = Date.now();
          entry.day = day;
        }
        return r;
      })
      .catch((err) => ({ ok: false, error: String((err && err.message) || err) }))
      .finally(() => {
        entry.pending = null;
      });
    return entry.pending;
  }

  async function fetchDiscovery(id) {
    try {
      const r = await api.sources.discovery(id || null);
      return r || { ok: false, error: '没有返回内容' };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }

  /** 登录/退出/换账号后，旧账号的歌单和推荐不能再用 */
  function invalidateSourceData(sourceId) {
    const id = sourceId || activeId() || '';
    if (id) {
      discoveryCache.delete(id);
      playlistsCache.delete(id);
    } else {
      discoveryCache.clear();
      playlistsCache.clear();
    }
  }

  async function playlistTracks(sourceId, listId, page) {
    if (!available()) return [];
    const res = await api.sources.playlistTracks(sourceId, listId, page || 1);
    if (!res || !res.ok) throw new Error((res && res.error) || '读取歌单失败');
    return res.list;
  }

  /* ---------------- 平台喜欢 ----------------
     在线歌曲的心形同步的是平台账号里的「我喜欢」，和本地收藏是两套东西：
     这里只管平台那一侧，缓存的 id 也只在本会话内有效，不写进 state。 */

  const likedCache = new Map(); // sourceId -> { ids:Set, loaded, loading, error, failedAt }

  function cacheOf(sourceId) {
    if (!likedCache.has(sourceId)) {
      likedCache.set(sourceId, { ids: new Set(), loaded: false, loading: null, error: '', failedAt: 0 });
    }
    return likedCache.get(sourceId);
  }

  /** 平台自己的 id：渲染层的 track.id 带 src: 前缀，插件认的是原始 id */
  function platformId(song) {
    if (!song) return '';
    if (song.raw && song.raw.id) return String(song.raw.id);
    const id = String(song.id || '');
    const m = /^src:[^:]+:([\s\S]+)$/.exec(id);
    return m ? m[1] : id;
  }

  function sourceNameOf(sourceId) {
    const s = (state.list || []).find((x) => x && x.id === sourceId);
    return s ? s.name || sourceId : sourceId;
  }

  function isLiked(song) {
    if (!song || !song.sourceId) return false;
    if (song.liked === true) return true;
    return cacheOf(song.sourceId).ids.has(platformId(song));
  }

  /** 拉一次该音源「已喜欢」的 id 集合。失败记下来，60 秒内不重试，免得每次渲染都打一次接口。 */
  async function ensureLikedIds(sourceId) {
    if (!available() || !sourceId) return false;
    const c = cacheOf(sourceId);
    if (c.loaded) return true;
    if (c.loading) return c.loading;
    if (c.failedAt && Date.now() - c.failedAt < 60000) return false;

    c.loading = (async () => {
      try {
        const r = await api.sources.likedIds(sourceId);
        if (r && r.ok) {
          c.ids = new Set((r.ids || []).map(String));
          c.loaded = true;
          c.error = '';
          MU.bus.emit('source:likedLoaded', { sourceId });
          return true;
        }
        c.error = (r && r.error) || '读取喜欢列表失败';
      } catch (err) {
        c.error = String((err && err.message) || err);
      } finally {
        c.failedAt = Date.now();
        c.loading = null;
      }
      return false;
    })();
    return c.loading;
  }

  /** 把喜欢状态写回平台。先动界面，失败再回滚：写接口要一两秒，心形不能卡着不动。 */
  async function likeSong(song, liked) {
    if (!available() || !song || !song.sourceId) return false;
    const id = platformId(song);
    if (!id) return false;
    const c = cacheOf(song.sourceId);
    const want = liked === undefined ? !c.ids.has(id) : !!liked;
    const had = c.ids.has(id);

    if (want) c.ids.add(id);
    else c.ids.delete(id);
    MU.bus.emit('source:like', { sourceId: song.sourceId, id, liked: want });

    try {
      const r = await api.sources.likeSong(song.sourceId, { id, raw: song.raw || song }, want);
      if (!r || !r.ok) throw new Error((r && r.error) || '同步失败');
      const final = !!r.liked;
      if (final) c.ids.add(id);
      else c.ids.delete(id);
      MU.bus.emit('source:like', { sourceId: song.sourceId, id, liked: final });
      const name = sourceNameOf(song.sourceId);
      MU.island.notify(final ? `已同步到${name}的「我喜欢」` : `已从${name}取消喜欢`, final ? 'like' : 'info');
      return final;
    } catch (err) {
      if (had) c.ids.add(id);
      else c.ids.delete(id);
      MU.bus.emit('source:like', { sourceId: song.sourceId, id, liked: had });
      MU.island.notify((err && err.message) || '同步喜欢失败', 'error');
      return had;
    }
  }

  /** 平台账号里的「我喜欢」：每个音源一段，没登录的那段带 error */
  async function likedSongs(sourceId, page) {
    if (!available()) return [];
    if (!state.list.length) await init(true);
    // 不给 sourceId 就是「当前音源的喜欢」，不是所有音源拼在一起
    const sid = sourceId || activeId() || null;
    const r = await api.sources.likedSongs(sid, page || 1);
    if (!r || !r.ok) throw new Error((r && r.error) || '读取失败');
    const groups = r.groups || [];
    for (const g of groups) {
      const c = cacheOf(g.sourceId);
      for (const s of g.list || []) {
        s.liked = true;
        c.ids.add(platformId(s));
      }
    }
    return groups;
  }

  /** 退出登录后清掉缓存，否则心形会停在上一个账号的状态 */
  function invalidateLiked(sourceId) {
    if (sourceId) likedCache.delete(sourceId);
    else likedCache.clear();
  }

  /* ---------------- 音质 ----------------
     每个音源能选的档位不一样（酷狗 无损/320/128，网易云还有 Hi-Res），
     所以档位由插件自己报，选择按音源分别记住，切歌时自动带上去。 */

  const qualityCache = new Map(); // sourceId -> [{id,label,note}]

  function qualityOf(sourceId) {
    const map = (MU.state && MU.state.qualityBySource) || {};
    return (sourceId && map[sourceId]) || '';
  }

  function setQuality(sourceId, id) {
    if (!sourceId || !id) return;
    MU.state.qualityBySource = Object.assign({}, MU.state.qualityBySource || {}, { [sourceId]: String(id) });
    if (MU.store && MU.store.save) MU.store.save();
    MU.bus.emit('source:quality', { sourceId, quality: String(id) });
  }

  async function qualities(sourceId) {
    if (!available() || !sourceId) return [];
    if (qualityCache.has(sourceId)) return qualityCache.get(sourceId);
    try {
      const r = await api.sources.qualities(sourceId);
      const list = (r && r.ok && r.list) || [];
      qualityCache.set(sourceId, list);
      return list;
    } catch {
      return [];
    }
  }

  /* ---------------- 封面兜底 ----------------
     平台偶尔整条不给封面（用户上传的单曲最多）。这里按需去各音源找一张
     歌名对得上、歌手有交集的，找到就写回在线快照（重启后还在）。
     并发压到 2，一屏几十个卡片也不会把接口打爆；找不到也记着，别反复问。 */
  const coverMemo = new Map();
  const COVER_MEMO_MAX = 300;
  const coverWait = new Map();
  const coverQueue = [];
  let coverBusy = 0;

  /** 记住一次封面兜底结果；超过上限淘汰最早的一条（Map 保持插入顺序） */
  function memoCover(id, url) {
    if (coverMemo.has(id)) coverMemo.delete(id);
    coverMemo.set(id, url);
    while (coverMemo.size > COVER_MEMO_MAX) {
      coverMemo.delete(coverMemo.keys().next().value);
    }
  }

  function coverFor(track) {
    if (!track) return '';
    if (track.coverUrl) return track.coverUrl;
    return coverMemo.get(track.id) || '';
  }

  function ensureCover(track) {
    if (!track || !track.isRemote || !track.sourceId) return Promise.resolve('');
    const had = coverFor(track);
    if (had) return Promise.resolve(had);
    if (!available()) return Promise.resolve('');
    if (coverWait.has(track.id)) return coverWait.get(track.id);
    const p = new Promise((resolve) => {
      coverQueue.push({ track, resolve });
      pumpCover();
    });
    coverWait.set(track.id, p);
    return p;
  }

  function pumpCover() {
    while (coverBusy < 2 && coverQueue.length) {
      const job = coverQueue.shift();
      coverBusy += 1;
      Promise.resolve()
        .then(() =>
          api.sources.cover(job.track.sourceId, {
            id: job.track.id,
            title: job.track.title,
            artist: job.track.artist,
          })
        )
        .then((res) => {
          const url = res && res.ok && res.url ? res.url : '';
          memoCover(job.track.id, url);
          if (url) {
            job.track.coverUrl = url;
            try {
              if (MU.library && MU.library.rememberRemote) MU.library.rememberRemote(job.track);
            } catch {}
            MU.bus.emit('cover:ready', { id: job.track.id, url });
          }
          job.resolve(url);
        })
        .catch(() => {
          memoCover(job.track.id, '');
          job.resolve('');
        })
        .finally(() => {
          coverBusy -= 1;
          coverWait.delete(job.track.id);
          pumpCover();
        });
    }
  }

  async function openDir() {
    if (!available()) {
      MU.island.notify('音源插件需要桌面版', 'error');
      return;
    }
    await api.sources.openDir();
    MU.island.notify('把 .js 或 .native.cjs 音源脚本放进这个目录', 'info');
  }

  /* 清缓存后，队列里指向 media://cached 的地址已经失效。
     把 url 抹掉，下一次 load 重新走 resolve：有缓存会再命中，没缓存就正常取流，
     不会拿一个 404 的地址去喂 audio 然后被当成「播不了」跳过。 */
  function dropCachedUrls() {
    const list = [];
    if (MU.player) {
      if (MU.player.current) list.push(MU.player.current);
      if (Array.isArray(MU.player.queue)) list.push(...MU.player.queue);
    }
    for (const t of list) {
      if (t && typeof t.url === 'string' && t.url.indexOf('media://cached') === 0) {
        t.url = '';
        t.cached = false;
      }
    }
  }
  if (api && api.onMediaCleared) api.onMediaCleared(dropCachedUrls);

  /** 手动下载一首在线歌曲：走宿主 media:download，完成后下次播放直接读本地 */
  async function download(track) {
    if (!track || !track.isRemote) {
      MU.island.notify('本地歌曲本来就在硬盘上', 'info');
      return;
    }
    if (!api || !api.mediaDownload) {
      MU.island.notify('下载需要桌面版', 'error');
      return;
    }
    const title = track.title || track.name || '这首歌';
    const quality = qualityOf(track.sourceId);
    MU.island.notify('开始下载《' + title + '》', 'download');
    try {
      const res = await api.mediaDownload({
        sourceId: track.sourceId,
        id: track.id,
        title,
        artist: track.artist,
        album: track.album,
        raw: track.raw,
        quality,
      });
      if (!res || !res.ok) {
        MU.island.notify('下载失败：' + ((res && res.error) || '未知错误'), 'error');
        return;
      }
      MU.island.notify(res.cached ? '这首已经在本地了' : '《' + title + '》已下载', 'done');
      MU.bus.emit('media:cached');
    } catch (err) {
      MU.island.notify('下载失败：' + ((err && err.message) || '未知错误'), 'error');
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => init(false), 800);
  });

  MU.sources = {
    state,
    init,
    search,
    resolve,
    fetchLyric,
    toTrack,
    play,
    openDir,
    available,
    account,
    playlists,
    discovery,
    invalidateSourceData,
    playlistTracks,
    activeId,
    activeSource,
    nameOf,
    setActive,
    adopt,
    download,
    // 平台喜欢
    likedSongs,
    likeSong,
    isLiked,
    ensureLikedIds,
    invalidateLiked,
    platformId,
    // 音质
    qualityOf,
    setQuality,
    qualities,
    // 封面兜底
    coverFor,
    ensureCover,
  };
})();
