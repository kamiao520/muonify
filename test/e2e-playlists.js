/* E2E 3：在线歌单页（未登录 → 引导态） */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);
    out.sources = MU.sources.state.list.map((s) => s.id);

    // 直接问一次歌单，看插件返回什么
    const raw = await MU.sources.playlists();
    out.raw = raw.map((p) => (p.error ? { error: String(p.error).slice(0, 60) } : { name: p.name, count: p.count }));

    MU.bus.emit('ui:navigate', 'online');
    for (let i = 0; i < 25; i++) {
      if (document.querySelector('.pl-card') || document.querySelector('#stage .empty')) break;
      await wait(300);
    }
    await wait(500);
    out.cards = document.querySelectorAll('.pl-card').length;
    out.stageText = (document.querySelector('#stage') || {}).textContent.replace(/\s+/g, ' ').trim().slice(0, 160);
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  }
  return out;
})()
