/* 主窗口侧：验证歌词真的进了推送载荷，且开关/背景状态一致 */
(async function () {
  const out = {};
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const lists = await api.sources.playlists('kugou');
  const arr = Array.isArray(lists) ? lists : (lists && lists.list) || [];
  const fav = arr.find((p) => p.name && p.name.indexOf('我喜欢') >= 0);
  const page = await api.sources.playlistTracks('kugou', fav.id, 1);
  const items = Array.isArray(page) ? page : (page && page.list) || [];
  const item = items.find((s) => String(s.title).indexOf('Gotta Have You') >= 0) || items[1];

  const track = MU.sources.toTrack(Object.assign({}, item, { sourceId: 'kugou' }));
  await MU.sources.resolve(track); // 取流 + 取歌词
  // 等歌词异步回来
  for (let i = 0; i < 20 && !track.lyricsRaw; i++) await wait(400);

  out.hasLyrics = !!track.lyricsRaw;
  out.lyricsLen = (track.lyricsRaw || '').length;

  // 假装在播这首，位置设到中段
  MU.player.current = track;
  MU.player.audio.currentTime = 0;

  MU.mini.lyrics(true);
  await wait(120);
  const p1 = MU.mini.payload();
  out.lyricOn = { on: p1.lyrics, bg: p1.bg, cur: p1.line && p1.line.cur, next: p1.line && p1.line.next };

  MU.mini.lyrics(false);
  await wait(120);
  const p2 = MU.mini.payload();
  out.lyricOff = { on: p2.lyrics, line: p2.line };

  // 背景值要跟着配置走
  MU.state.mini.bg = 0.42;
  await wait(50);
  out.bgPushed = MU.mini.payload().bg;

  // 还原
  MU.state.mini = Object.assign({}, MU.state.mini, { on: false, lyrics: false, bg: 1, opacity: 0.96, w: 340, x: null, y: null });
  MU.store.save();
  return out;
})();
