/* E2E：在线歌的歌词能否在取流之后正确补渲染 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const api = window.muonium;
  const backup = { current: MU.player.current, queue: MU.player.queue.slice(), index: MU.player.index };

  try {
    const pls = await api.sources.playlists(null);
    const fav = (pls || []).find((p) => p && p.isFav && !p.error);
    if (!fav) {
      out.fail = 'no fav playlist';
      return out;
    }
    const r = await api.sources.playlistTracks(fav.sourceId || 'kugou', fav.id, 1);
    const list = (r && r.list) || [];
    const track = MU.sources.toTrack(list[1] || list[0]);
    out.track = track.title;

    MU.player.setQueue([track], 0);
    MU.player.load(track, false); // 只取流取词，不自动播

    await wait(150);
    out.pendingText = (document.querySelector('#lyr-stage') || {}).textContent.replace(/\s+/g, ' ').trim().slice(0, 30);

    for (let i = 0; i < 48; i++) {
      if (track.lyricsRaw || track.lyricFailed) break;
      await wait(250);
    }
    await wait(500);

    out.hasRaw = !!track.lyricsRaw;
    out.rawLen = (track.lyricsRaw || '').length;
    out.lyricFailed = !!track.lyricFailed;
    out.lineEls = document.querySelectorAll('#lyr-stage .lyr-line').length;
    out.wordSpans = document.querySelectorAll('#lyr-stage .lyr-w').length;
    out.factsRows = document.querySelectorAll('#lyr-facts > *').length;
    out.stageText = (document.querySelector('#lyr-stage') || {}).textContent.replace(/\s+/g, ' ').trim().slice(0, 60);
    out.title = (document.querySelector('#lyr-title') || {}).textContent || '';
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  } finally {
    MU.player.current = backup.current;
    MU.player.queue = backup.queue;
    MU.player.index = backup.index;
  }
  return out;
})()
