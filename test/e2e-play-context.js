/* 首页推荐卡播放后，队列索引必须对上，按「下一首」要真的换歌 */
(async function () {
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};

  const lists = await api.sources.playlists('kugou');
  const arr = Array.isArray(lists) ? lists : (lists && lists.list) || [];
  const fav = arr.find((p) => p.name && p.name.indexOf('我喜欢') >= 0);
  const page = await api.sources.playlistTracks('kugou', fav.id, 1);
  const items = Array.isArray(page) ? page : (page && page.list) || [];
  const mk = (i) => MU.sources.toTrack(Object.assign({}, items[i], { sourceId: 'kugou' }));
  const t1 = mk(1);
  const t2 = mk(2);

  // 先把「最近播放」替换成可控的两首，首页推荐卡会拿它当上下文
  const lib = MU.library.lib;
  const origin = (lib.recent || []).slice();
  const push = (t) => {
    const known = MU.library.findTrack(t.id);
    if (!known && lib.tracks) lib.tracks.push(t);
  };
  push(t1);
  push(t2);
  lib.recent = [t1.id, t2.id];
  MU.state.recent = [t1.id, t2.id];

  MU.views.renderHome(document.querySelector('#stage'));
  await wait(300);

  const hero = document.querySelector('.hero.glass--accent');
  const btn = hero && hero.querySelector('.hero__actions .btn--primary');
  out.hero = { title: hero ? hero.querySelector('.hero__title').textContent : null, hasButton: !!btn };
  if (!btn) {
    out.error = 'hero button not found';
    return out;
  }

  btn.click();
  await wait(500);
  out.afterPlay = {
    current: MU.player.current && MU.player.current.title,
    queue: MU.player.queue.map((t) => t.title),
    index: MU.player.index,
    indexMatchesCurrent: !!(MU.player.queue[MU.player.index] && MU.player.current && MU.player.queue[MU.player.index].id === MU.player.current.id),
  };

  const before = MU.player.current && MU.player.current.id;
  MU.player.next();
  await wait(400);
  out.afterNext = {
    current: MU.player.current && MU.player.current.title,
    changed: !!(MU.player.current && MU.player.current.id !== before),
  };

  // 直接调用的兜底路径：上下文里没有这首歌时，索引要指向真实播放的那首
  MU.views.playTrackIn(t1, [t2]);
  await wait(200);
  out.direct = {
    queue: MU.player.queue.map((t) => t.title),
    index: MU.player.index,
    indexMatchesCurrent: !!(MU.player.queue[MU.player.index] && MU.player.current && MU.player.queue[MU.player.index].id === MU.player.current.id),
  };

  // 停机并还原最近播放
  try {
    MU.player.audio.pause();
  } catch {}
  lib.recent = origin;
  MU.state.recent = origin;
  return out;
})();
