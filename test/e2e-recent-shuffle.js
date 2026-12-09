/* E2E：最近播放记录完整（含自动切歌）+ 随机播放一轮不重复 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const backup = {
    recent: (MU.state.recent || []).slice(),
    liked: (MU.state.liked || []).slice(),
    remoteTracks: JSON.parse(JSON.stringify(MU.state.remoteTracks || {})),
    positions: JSON.parse(JSON.stringify(MU.state.positions || {})),
    lastTrack: MU.state.lastTrack,
    queue: MU.player.queue.slice(),
    index: MU.player.index,
    mode: MU.player.mode,
    bag: MU.player._shuffleBag,
    current: MU.player.current,
  };
  const mk = (n) => ({
    id: 'src:kugou:E2E' + n,
    path: 'src:kugou:E2E' + n,
    name: 'E2E 曲目' + n,
    title: 'E2E 曲目' + n,
    artist: 'E2E',
    album: 'E2E',
    duration: 100 + n,
    isRemote: true,
    sourceId: 'kugou',
    raw: { hash: 'H' + n },
    url: '',
  });

  try {
    /* ---------- 1. play 事件即记录（自动切歌走的就是这条路） ---------- */
    MU.state.recent = [];
    MU.state.remoteTracks = {};
    for (const t of [mk(1), mk(2), mk(3)]) {
      MU.player.current = t;
      MU.player.audio.dispatchEvent(new Event('play'));
      await wait(40);
    }
    out.recentIds = (MU.state.recent || []).length;
    out.recentResolvable = MU.library.recentTracks().length;
    out.recentOrder = MU.library.recentTracks().map((t) => t.title);
    out.snapshots = Object.keys(MU.state.remoteTracks || {}).length;

    // 重播第一首：挪到最前，不新增、不留两条
    MU.player.current = mk(3);
    MU.player.audio.dispatchEvent(new Event('play'));
    await wait(40);
    out.recentAfterReplay = (MU.state.recent || []).length;
    out.recentTopAfterReplay = MU.library.recentTracks()[0].title;

    /* ---------- 2. 旧的无快照 id 会被清掉 ---------- */
    MU.state.recent.push('src:kugou:LEGACY_NO_SNAPSHOT');
    out.droppedOrphans = MU.library.dropOrphanRemote();
    out.noLegacyLeft = !(MU.state.recent || []).some((id) => String(id).indexOf('LEGACY') >= 0);

    /* ---------- 3. 随机：发完一轮不重复 ---------- */
    const p = MU.player;
    p.queue = Array.from({ length: 30 }, (_, k) => mk(100 + k));
    p.index = 0;
    p._shuffleBag = null;
    const seq = [];
    for (let k = 0; k < 29; k++) {
      const i = p._nextShuffleIndex();
      seq.push(i);
      p.index = i; // 模拟播完推进
    }
    out.shuffleCount = seq.length;
    out.shuffleUnique = new Set(seq).size === seq.length;
    out.shuffleCoversAll = new Set(seq).size === 29;
    const wrap = p._nextShuffleIndex();
    out.shuffleNoRepeatAcrossRound = wrap !== p.index;

    /* ---------- 4. 最近播放页真的列出多条 ---------- */
    MU.bus.emit('ui:navigate', 'recent');
    await wait(450);
    const txt = (document.querySelector('#stage') || {}).textContent || '';
    out.recentPageRows = document.querySelectorAll('#stage .song').length;
    out.recentPageHasAll = /E2E 曲目1/.test(txt) && /E2E 曲目2/.test(txt) && /E2E 曲目3/.test(txt);
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  } finally {
    MU.state.recent = backup.recent;
    MU.state.liked = backup.liked;
    MU.state.remoteTracks = backup.remoteTracks;
    MU.state.positions = backup.positions;
    MU.state.lastTrack = backup.lastTrack;
    MU.player.queue = backup.queue;
    MU.player.index = backup.index;
    MU.player._shuffleBag = backup.bag;
    MU.player.current = backup.current;
    MU.player.playing = false;
    document.body.classList.remove('is-playing');
    MU.bus.emit('player:playstate', false);
    MU.store.saveNow();
    MU.bus.emit('ui:navigate', 'home');
  }
  return out;
})()
