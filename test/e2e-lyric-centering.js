/* 三个版式的水平居中检查：每一行的中线都应落在舞台中线附近 */
(async function () {
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};

  const lists = await api.sources.playlists('kugou');
  const arr = Array.isArray(lists) ? lists : (lists && lists.list) || [];
  const fav = arr.find((p) => p.name && p.name.indexOf('我喜欢') >= 0);
  const page = await api.sources.playlistTracks('kugou', fav.id, 1);
  const items = Array.isArray(page) ? page : (page && page.list) || [];
  const item = items.find((s) => String(s.title).indexOf('Gotta Have You') >= 0) || items[1];
  const track = MU.sources.toTrack(Object.assign({}, item, { sourceId: 'kugou' }));
  await MU.sources.resolve(track);
  for (let i = 0; i < 20 && !track.lyricsRaw; i++) await wait(400);

  MU.player.current = track;
  MU.bus.emit('player:track', track);
  MU.lyricsView.openStage();
  for (let i = 0; i < 30 && !MU.lyricsView.scroller; i++) await wait(200);
  const orig = MU.lyricsView.onTime.bind(MU.lyricsView);
  MU.lyricsView.onTime = () => {};
  orig(78, 214);
  await wait(900);

  for (const id of ['classic', 'cinema', 'tele', 'cascade', 'cloud']) {
    MU.lyricsView.setStyle(id);
    await wait(900);
    const stage = document.querySelector('#lyr-stage');
    const sb = stage.getBoundingClientRect();
    const stageMid = sb.left + sb.width / 2;
    const rows = [...document.querySelectorAll('.lyr-line')].filter(
      (r) => getComputedStyle(r).display !== 'none'
    );
    // 只量内容真正可见的行（淡到几乎透明的行不参与）
    const live = rows.filter((r) => Number(getComputedStyle(r).opacity) > 0.3);
    const mains = live.map((r) => {
      const m = r.querySelector('.lyr-line__main');
      const b = m.getBoundingClientRect();
      return { mid: b.left + b.width / 2, w: b.width };
    });
    const deltas = mains.map((m) => Math.round(m.mid - stageMid));
    const maxAbs = Math.max(...deltas.map(Math.abs));
    out[id] = {
      stageMid: Math.round(stageMid),
      rows: mains.length,
      maxOffset: maxAbs,
      sample: deltas.slice(0, 4),
      align: getComputedStyle(live[0].querySelector('.lyr-line__main')).textAlign,
      lineLeft: Math.round(live[0].getBoundingClientRect().left),
      lineRight: Math.round(live[0].getBoundingClientRect().right),
    };
  }
  MU.lyricsView.setStyle('classic');
  return out;
})();
