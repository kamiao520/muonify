/* E2E 4：在线歌单 → 我喜欢 → 播放 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);

    // 1. 歌单列表
    MU.bus.emit('ui:navigate', 'online');
    for (let i = 0; i < 30; i++) {
      if (document.querySelectorAll('.pl-card').length) break;
      await wait(300);
    }
    const cards = Array.from(document.querySelectorAll('.pl-card'));
    out.playlists = cards.map((c) => c.querySelector('.pl-card__name').textContent.trim());
    out.cardCount = cards.length;
    if (!cards.length) {
      out.fail = '没有歌单卡片';
      out.stageText = (document.querySelector('#stage') || {}).textContent.slice(0, 150);
      return out;
    }

    // 2. 点「我喜欢」（第一张，已按 fav 排序）
    cards[0].click();
    for (let i = 0; i < 40; i++) {
      if (document.querySelectorAll('.online-row').length) break;
      await wait(300);
    }
    const rows = document.querySelectorAll('.online-row');
    out.tracks = rows.length;
    out.firstTrack = rows[1] ? rows[0].textContent.replace(/\s+/g, ' ').trim().slice(0, 60) : null;

    // 3. 播放第一首
    if (rows.length) {
      rows[1].click();
      for (let i = 0; i < 40 && !(MU.player.current && MU.player.current.url); i++) await wait(250);
      const a = MU.player.audio;
      for (let i = 0; i < 25 && !(a.duration > 0); i++) await wait(200);
      out.nowPlaying = MU.player.current ? `${MU.player.current.title} - ${MU.player.current.artist}` : null;
      out.dur = +(a.duration || 0).toFixed(2);
      out.playing = MU.player.playing;
      out.errCode = a.error ? a.error.code : 0;
      out.lyricLines = ((MU.player.current && MU.player.current.lyricsRaw) || '').split('\n').filter(Boolean).length;
      await wait(1500);
      out.tAfter = +a.currentTime.toFixed(2);
    }
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  }
  return out;
})()
