/* 验证音质标签与歌词页信息卡 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);
    MU.bus.emit('ui:navigate', 'online');
    for (let i = 0; i < 30; i++) {
      if (document.querySelectorAll('.pl-card').length) break;
      await wait(300);
    }
    document.querySelectorAll('.pl-card')[0].click();
    for (let i = 0; i < 40; i++) {
      if (document.querySelectorAll('.online-row').length) break;
      await wait(300);
    }
    await wait(400);
    const rows = document.querySelectorAll('.online-row');
    rows[1] && rows[1].click();
    for (let i = 0; i < 40 && !(MU.player.current && MU.player.current.url); i++) await wait(250);
    await wait(1500);

    const t = MU.player.current;
    out.title = t && t.title;
    out.artist = t && t.artist;
    out.album = t && t.album;
    out.language = t && t.language;
    out.audio = t && t.audio;

    const badge = document.querySelector('#pb-quality');
    out.badgeHidden = badge ? badge.hidden : 'no-el';
    out.badgeText = badge ? badge.textContent : null;
    out.badgeKind = badge ? badge.dataset.kind : null;

    // 打开歌词页，让信息卡渲染
    MU.lyricsView.openStage();
    await wait(900);
    const facts = document.querySelector('#lyr-facts');
    out.facts = facts ? Array.from(facts.children).map((e) => e.textContent) : 'no-el';
    out.lyrTitle = (document.querySelector('#lyr-title') || {}).textContent;
    out.lyrArtist = (document.querySelector('#lyr-artist') || {}).textContent;
    out.lyricLines = document.querySelectorAll('.lyr-line').length;
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  }
  return out;
})()
