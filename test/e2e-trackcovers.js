/* 验证歌单曲目封面 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);
    MU.bus.emit('ui:navigate', 'online');
    for (let i = 0; i < 30; i++) { if (document.querySelectorAll('.pl-card').length) break; await wait(300); }
    await wait(600);
    const cards = Array.from(document.querySelectorAll('.pl-card'));
    out.playlistCovers = cards.map((c) => Boolean(c.querySelector('.pl-card__art img')));

    cards[0].click();
    for (let i = 0; i < 40; i++) { if (document.querySelectorAll('.online-row').length) break; await wait(300); }
    await wait(1000);
    const rows = Array.from(document.querySelectorAll('.online-row'));
    out.tracks = rows.length;
    out.tracksWithImg = rows.filter((r) => r.querySelector('.online-row__art img')).length;
    const first = rows[0] && rows[0].querySelector('.online-row__art img');
    out.firstCover = first ? first.src.slice(0, 80) : null;
  } catch (e) { out.fail = (e && e.message) || String(e); }
  return out;
})()
