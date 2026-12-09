/* 随机模式：跳到未取流的远程曲目时，是否会自动取流并播放 */
(async () => {
  const out = { steps: [] };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);
    const res = await MU.sources.playlists(null);
    const arr = Array.isArray(res) ? res : (res && res.list) || [];
    const fav = arr.find((p) => p.isFav) || arr[0];
    const tracks = await MU.sources.playlistTracks(fav.sourceId, fav.id);
    out.queueSize = tracks.length;

    await MU.sources.play(tracks[0], tracks);
    for (let i = 0; i < 40 && !(MU.player.current && MU.player.current.url); i++) await wait(250);
    await wait(800);
    out.mode = MU.player.mode;

    MU.player.setMode('shuffle');
    out.modeAfter = MU.player.mode;

    for (let step = 0; step < 4; step++) {
      MU.player.next(true);
      // 等它取流并真的出声：要求两次采样时间在推进（暂停时会冻结在上一次的值）
      let prevT = -1;
      for (let i = 0; i < 60; i++) {
        const a = MU.player.audio;
        if (!a.paused && a.currentTime > 0.2) {
          if (prevT >= 0 && a.currentTime > prevT) break;
          prevT = a.currentTime;
        }
        await wait(250);
      }
      const t = MU.player.current;
      out.steps.push({
        title: t && String(t.title).slice(0, 18),
        hasUrl: Boolean(t && t.url),
        srcSet: Boolean(MU.player.audio.src),
        t: +(MU.player.audio.currentTime || 0).toFixed(2),
        playing: MU.player.playing,
        failed: Boolean(t && t.failed),
        srcMatch: Boolean(t && t.url && MU.player.audio.src === t.url),
      });
    }
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  }
  return out;
})()
