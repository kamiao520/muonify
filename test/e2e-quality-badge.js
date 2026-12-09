/* E2E：取流完成后播放条的音质徽标是否会补上 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const api = window.muonium;
  const backup = { current: MU.player.current, queue: MU.player.queue.slice(), index: MU.player.index };

  try {
    const pls = await api.sources.playlists(null);
    const fav = (pls || []).find((p) => p && p.isFav && !p.error);
    const r = await api.sources.playlistTracks(fav.sourceId || 'kugou', fav.id, 1);
    const track = MU.sources.toTrack(((r && r.list) || [])[0]);

    MU.player.setQueue([track], 0);
    MU.player.load(track, false);

    await wait(120);
    const early = document.querySelector('#pb-quality');
    out.badgeBeforeFetch = early ? { text: early.textContent, hidden: early.hidden } : null;

    for (let i = 0; i < 48; i++) {
      if (track.audio) break;
      await wait(250);
    }
    await wait(400);

    const badge = document.querySelector('#pb-quality');
    out.audioLabel = track.audio ? track.audio.label : null;
    out.audioFormat = track.audio ? track.audio.format : null;
    out.badgeAfterFetch = badge ? { text: badge.textContent, hidden: badge.hidden, kind: badge.dataset.kind } : null;
    out.title = (document.querySelector('#pb-title') || {}).textContent || '';
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  } finally {
    MU.player.current = backup.current;
    MU.player.queue = backup.queue;
    MU.player.index = backup.index;
    MU.bus.emit('sync:nowplaying');
  }
  return out;
})()
