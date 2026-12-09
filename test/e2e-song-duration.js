/* 端到端：从在线歌单挑几首，实际取流并用 <audio> 读元数据时长，
   与歌单标注时长比对。对不上就是放错了音频。 */
(async function () {
  const out = { songs: [] };
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const phase = (t) => {
    const a = new Audio(t.url);
    a.preload = 'metadata';
    return new Promise((res) => {
      let done = false;
      const fin = (v) => {
        if (done) return;
        done = true;
        res(v);
      };
      a.addEventListener('loadedmetadata', () => fin(a.duration));
      a.addEventListener('error', () => fin(-1));
      setTimeout(() => fin(-2), 20000);
    });
  };

  const lists = await api.sources.playlists('kugou');
  const arr = Array.isArray(lists) ? lists : (lists && lists.list) || [];
  const fav = arr.find((p) => p.name && p.name.indexOf('我喜欢') >= 0);
  if (!fav) {
    out.error = 'no playlist';
    out.saw = arr.map((p) => p.name);
    return out;
  }
  const page = await api.sources.playlistTracks('kugou', fav.id, 1);
  const items = Array.isArray(page) ? page : (page && page.list) || [];
  out.count = items.length;

  const picks = [
    (s) => String(s.title || '').indexOf('溯') >= 0,
    () => true,
    () => true,
    () => true,
  ];

  const used = new Set();
  for (const pick of picks) {
    const item = items.find((s) => !used.has(s.id) && pick(s));
    if (!item) continue;
    used.add(item.id);

    const track = MU.sources.toTrack(Object.assign({}, item, { sourceId: 'kugou' }));
    try {
      await MU.sources.resolve(track);
    } catch (e) {
      out.songs.push({ title: item.title, err: e.message });
      continue;
    }
    const dur = await phase(track);
    const listed = Math.round(Number(item.duration) || 0);
    const got = Math.round(dur > 0 ? dur : 0);
    out.songs.push({
      title: String(item.title).slice(0, 24),
      listed,
      got,
      diff: listed && got ? Math.abs(got - listed) : null,
      quality: (track.audio && track.audio.label) || '',
      sizeMB: track.audio && track.audio.size ? Math.round((track.audio.size / 1048576) * 10) / 10 : 0,
    });
    await wait(150);
  }
  return out;
})();
