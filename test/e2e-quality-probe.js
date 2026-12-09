/* 探针：在线歌实际取到的音质，与界面标签是否一致 */
(async () => {
  const out = { rows: [] };
  const api = window.muonium;
  try {
    const pls = await api.sources.playlists(null);
    const fav = (pls || []).find((p) => p && p.isFav && !p.error);
    if (!fav) {
      out.fail = 'no fav playlist';
      return out;
    }
    const r = await api.sources.playlistTracks(fav.sourceId || 'kugou', fav.id, 1);
    const list = (r && r.list) || [];
    out.sampleSize = Math.min(list.length, 8);

    for (const s of list.slice(0, 8)) {
      const t = MU.sources.toTrack(s);
      const row = {
        title: (t.title || '').slice(0, 22),
        rawBitrate: s.bitrate || s.bitRate || s.Bitrate || null,
        rawPrivilege: s.privilege || null,
      };
      try {
        const res = await api.sources.url('kugou', { id: t.id, title: t.title, raw: t.raw });
        if (res && res.ok) {
          row.label = res.quality.label;
          row.bitrate = res.quality.bitrate;
          row.format = res.quality.format;
          row.sizeMB = res.quality.size ? +(res.quality.size / 1048576).toFixed(1) : 0;
          // 模拟一次 resolve：看 track.audio 会不会被写进去、标签会不会显示
          if (res.quality && res.quality.label) t.audio = res.quality;
          const q = MU.util.qualityOf(t);
          row.badge = q ? q.text + '/' + q.kind : null;
          // url 里能不能看出文件类型
          const m = /\.(flac|mp3|m4a|ogg|ape|wav)(\?|$)/i.exec(res.url || '');
          row.urlExt = m ? m[1] : '(无扩展名)';
        } else {
          row.err = (res && res.error) || 'no ok';
        }
      } catch (e) {
        row.err = (e && e.message) || String(e);
      }
      out.rows.push(row);
    }
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  }
  return out;
})()
