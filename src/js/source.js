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

  /** 当前选中的音源；指向已卸载的插件时自动回落到「全部」，不留死状态 */
  function activeId() {
    const id = (MU.state && MU.state.sourceActive) || '';
    if (!id) return '';
    if (state.list.some((s) => s.id === id)) return id;
    // 插件被删了或改名了：清掉，免得搜索一直返回空
    MU.state.sourceActive = '';
    if (MU.store && MU.store.save) MU.store.save();
    return '';
  }

  async function search(keyword) {
    if (!available() || !keyword) return [];
    if (!state.list.length) await init(true);
    if (!state.list.length) return [];
    state.loading = true;
    state.lastQuery = keyword;
    try {
      // 只搜选中的那个源；没选就全源并行
      const results = await api.sources.search(keyword, activeId() || undefined);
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

  async function resolve(track) {
    if (!track || !track.isRemote) return track;
    if (track.url) return track;
    const res = await api.sources.url(track.sourceId, { id: track.id, title: track.title, raw: track.raw });
    if (!res || !res.ok) throw new Error((res && res.error) || '取流失败');
    track.url = res.proxy;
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
    // try to fetch word-level lyric from the plugin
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
    // 否则歌词页会停在「这首歌还没有歌词」不再刷新。有没有歌词都要通知，
    // 好让界面把等待态收掉。
    MU.bus.emit('player:lyric', track);
    return track;
  }

  async function play(song, contextList) {
    const track = song.__track || toTrack(song);
    MU.island.notify('正在取流…', 'download');
    try {
      await resolve(track);
    } catch (err) {
      MU.island.notify('取流失败：' + err.message, 'error');
      return;
    }
    const list = (contextList || [song]).map((s) => s.__track || toTrack(s));
    const i = list.findIndex((t) => t.id === track.id);
    MU.player.setQueue(list, i >= 0 ? i : 0);
    MU.player.load(track, true);
    MU.player.pushRecent(track);
  }

  /** 账号信息（头像/昵称/会员）。未登录返回带 error 的对象或 null。 */
  async function account() {
    if (!available()) return null;
    if (!state.list.length) await init(true);
    try {
      return await api.sources.account(null);
    } catch {
      return null;
    }
  }

  /** 账号歌单（插件可选能力）。未登录时返回带 error 的项，由界面提示。 */
  async function playlists() {
    if (!available()) return [];
    if (!state.list.length) await init(true);
    try {
      return await api.sources.playlists(null);
    } catch {
      return [];
    }
  }

  async function playlistTracks(sourceId, listId, page) {
    if (!available()) return [];
    const res = await api.sources.playlistTracks(sourceId, listId, page || 1);
    if (!res || !res.ok) throw new Error((res && res.error) || '读取歌单失败');
    return res.list;
  }

  async function openDir() {
    if (!available()) {
      MU.island.notify('音源插件需要桌面版', 'error');
      return;
    }
    await api.sources.openDir();
    MU.island.notify('把 .js 或 .native.cjs 音源脚本放进这个目录', 'info');
  }

  window.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => init(false), 800);
  });

  MU.sources = { state, init, search, resolve, toTrack, play, openDir, available, account, playlists, playlistTracks, activeId };
})();
