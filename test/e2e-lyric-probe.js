/* 探针：在线歌的歌词接口到底返回什么 */
(async () => {
  const out = { samples: [] };
  const api = window.muonium;

  // 1. 用户最近播的那首（纯音乐）
  const rawBe = {
    id: '7E3A823F558A04DC68C8D1777F25E9A1',
    hash: '7E3A823F558A04DC68C8D1777F25E9A1',
    albumId: '155259699',
    albumAudioId: 477794081,
    title: 'Be alone',
    artist: 'Bigdog oof',
    album: 'びーとてーぷ！',
    duration: 175.595,
    language: '纯音乐',
    payType: 0,
  };
  try {
    const r = await api.sources.lyric('kugou', { id: 'src:kugou:' + rawBe.hash, title: rawBe.title, raw: rawBe });
    out.beAlone = r
      ? { len: (r.lyric || '').length, preview: (r.lyric || '').replace(/\n/g, ' | ').slice(0, 90), credits: (r.credits || []).length, lang: r.language }
      : 'NULL';
  } catch (e) {
    out.beAlone = 'ERR ' + ((e && e.message) || e);
  }

  // 2. 从「我喜欢」里取三首，看一般歌曲的情况
  try {
    const pls = await api.sources.playlists(null);
    const fav = (pls || []).find((p) => p && p.isFav && !p.error);
    out.favName = fav ? fav.name + ' / ' + fav.count : null;
    if (fav) {
      const r = await api.sources.playlistTracks(fav.sourceId || 'kugou', fav.id, 1);
      const list = (r && r.list) || [];
      out.listLen = list.length;
      for (const s of list.slice(0, 3)) {
        const t = MU.sources.toTrack(s);
        let ly = null;
        let err = '';
        try {
          ly = await api.sources.lyric('kugou', { id: t.id, title: t.title, raw: t.raw });
        } catch (e) {
          err = (e && e.message) || String(e);
        }
        out.samples.push({
          title: t.title,
          lang: t.language || '(空)',
          hasLyric: !!(ly && ly.lyric),
          len: ly && ly.lyric ? ly.lyric.length : 0,
          credits: ly && ly.credits ? ly.credits.length : 0,
          err,
        });
      }
    }
  } catch (e) {
    out.listErr = (e && e.message) || String(e);
  }

  return out;
})()
