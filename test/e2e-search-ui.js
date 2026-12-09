/* E2E 2：搜索页展示在线音源结果，并验证可播/不可播两类 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);
    out.sources = MU.sources.state.list.map((s) => s.id);

    MU.bus.emit('ui:navigate', 'library');
    await wait(300);
    const input = document.querySelector('.field input[type="search"]');
    input.value = '海阔天空';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    for (let i = 0; i < 30; i++) {
      if (document.querySelectorAll('.online-row').length) break;
      await wait(300);
    }

    const rows = Array.from(document.querySelectorAll('.online-row'));
    out.onlineRows = rows.length;
    out.vipRows = rows.filter((r) => r.dataset.paywall === '1').length;
    out.freeRows = rows.length - out.vipRows;

    // 点第一条可播的（无 data-paywall 标记）
    const playable = rows.find((r) => r.dataset.paywall !== '1');
    if (!playable) {
      out.fail = '没有可播的行';
      return out;
    }
    out.clickedRow = playable.textContent.replace(/\s+/g, ' ').trim().slice(0, 50);
    playable.click();

    for (let i = 0; i < 40 && !(MU.player.current && MU.player.current.url); i++) await wait(250);
    const a = MU.player.audio;
    for (let i = 0; i < 25 && !(a.duration > 0); i++) await wait(200);

    out.nowPlaying = MU.player.current ? `${MU.player.current.title} - ${MU.player.current.artist}` : null;
    out.dur = +(a.duration || 0).toFixed(2);
    out.playing = MU.player.playing;
    out.errCode = a.error ? a.error.code : 0;
    await wait(1500);
    out.tAfter = +a.currentTime.toFixed(2);
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  }
  return out;
})()
