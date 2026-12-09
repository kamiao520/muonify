/* 队列里混入一首取流会失败的歌，应当自动跳过继续放 */
(async () => {
  const out = { events: [] };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);
    const res = await MU.sources.playlists(null);
    const arr = Array.isArray(res) ? res : (res && res.list) || [];
    const fav = arr.find((p) => p.isFav) || arr[0];
    const tracks = await MU.sources.playlistTracks(fav.sourceId, fav.id);

    // 造一首必定失败的远程曲目
    const bad = MU.sources.toTrack({
      id: 'BAD-1', sourceId: 'nope', title: 'BAD 测试曲', artist: 'nobody', duration: 10, raw: {},
    });
    bad.title = 'BAD 测试曲';

    const queue = [bad, tracks[0], tracks[1]];
    MU.player.setQueue(queue, 0);

    const realResolve = MU.sources.resolve;
    out.resolveCalls = [];
    MU.sources.resolve = async (t) => {
      out.resolveCalls.push(String(t.title).slice(0, 14));
      if (t.title === 'BAD 测试曲') throw new Error('测试：取流被拒');
      return realResolve(t);
    };

    out.loads = [];
    const realLoad = MU.player.load.bind(MU.player);
    MU.player.load = (t, ap) => { out.loads.push(String(t && t.title).slice(0, 16)); return realLoad(t, ap); };
    out.queueTitles = queue.map((t) => String(t.title).slice(0, 14));
    MU.player.load(queue[0], true);

    for (let i = 0; i < 60; i++) {
      const t = MU.player.current;
      if (t && t.title !== 'BAD 测试曲' && MU.player.audio.currentTime > 0.3) break;
      await wait(250);
    }

    const t = MU.player.current;
    out.endedOn = t && String(t.title).slice(0, 20);
    out.badMarked = Boolean(bad.failed);
    out.playing = MU.player.playing;
    out.t = +(MU.player.audio.currentTime || 0).toFixed(2);
    out.index = MU.player.index;
    const a = MU.player.audio;
    out.audio = { readyState: a.readyState, networkState: a.networkState, err: a.error ? a.error.code : 0, paused: a.paused, src: String(a.src).slice(0, 60) };
    out.tokens = { load: MU.player._loadToken, src: MU.player._srcToken, fail: MU.player._failToken };
    out.pendingResolve = MU.player.pendingResolve;

    MU.sources.resolve = realResolve;
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  }
  return out;
})()
