(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);
    MU.bus.emit('ui:navigate', 'online');
    for (let i = 0; i < 30; i++) { if (document.querySelectorAll('.pl-card').length) break; await wait(300); }
    document.querySelectorAll('.pl-card')[0].click();
    for (let i = 0; i < 40; i++) { if (document.querySelectorAll('.online-row').length) break; await wait(300); }
    await wait(500);
    const rows = document.querySelectorAll('.online-row');
    rows[1] && rows[1].click();
    for (let i = 0; i < 40 && !(MU.player.current && MU.player.current.url); i++) await wait(250);
    await wait(1500);

    const t = MU.player.current;
    out.title = t && t.title;
    out.trackCoverUrl = t && t.coverUrl;
    out.coverResolved = t ? MU.tags.coverUrl(t) : null;
    const pb = document.querySelector('.pb-cover img');
    out.pbImgSrc = pb ? pb.src.slice(0, 80) : 'no-img';
    const isl = document.querySelector('#island .island__cover, .island img');
    out.islandImg = isl ? (isl.src || '').slice(0, 80) : 'no-img';
    // 歌词页封面
    const lyr = document.querySelector('.lyr__cover');
    out.lyrCover = lyr ? (lyr.getAttribute('src') || 'none') : 'no-el';
    out.playbarText = (document.querySelector('.pb-meta') || {}).textContent;
  } catch (e) { out.fail = (e && e.message) || String(e); }
  return out;
})()
