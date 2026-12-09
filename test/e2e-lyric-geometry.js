/* 歌词锚点探针：当前句必须落在舞台高度的 38%，前进/回退/全屏都不能漂 */
(async function () {
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const lists = await api.sources.playlists('kugou');
  const arr = Array.isArray(lists) ? lists : (lists && lists.list) || [];
  const fav = arr.find((p) => p.name && p.name.indexOf('我喜欢') >= 0);
  const page = await api.sources.playlistTracks('kugou', fav.id, 1);
  const items = Array.isArray(page) ? page : (page && page.list) || [];
  const item = items.find((s) => String(s.title).indexOf('Gotta Have You') >= 0) || items[1];
  const track = MU.sources.toTrack(Object.assign({}, item, { sourceId: 'kugou' }));
  await MU.sources.resolve(track);
  for (let i = 0; i < 20 && !track.lyricsRaw; i++) await wait(400);

  MU.player.current = track;
  MU.player.audio.currentTime = 0;
  MU.bus.emit('player:track', track);

  const V = MU.lyricsView;
  const measure = (tag) => {
    const stage = document.querySelector('#lyr-stage');
    const sc = document.querySelector('.lyr__scroller');
    const rows = [...document.querySelectorAll('.lyr-line')];
    const cur = rows.findIndex((r) => r.dataset.state === 'current');
    const sb = stage.getBoundingClientRect();
    const anchor = sb.top + sb.height * 0.38;
    const rb = cur >= 0 ? rows[cur].getBoundingClientRect() : null;
    return {
      tag,
      winH: window.innerHeight,
      stageTop: Math.round(sb.top),
      stageH: Math.round(sb.height),
      anchor: Math.round(anchor),
      cur,
      curMid: rb ? Math.round((rb.top + rb.bottom) / 2) : null,
      delta: rb ? Math.round((rb.top + rb.bottom) / 2 - anchor) : null,
      // 当前句顶部离窗口顶部多远，占窗口高度的百分比
      curTopPct: rb ? Math.round((rb.top / window.innerHeight) * 100) : null,
      below: rb ? Math.round(sb.bottom - rb.bottom) : null,
      font: cur >= 0 ? getComputedStyle(rows[cur].querySelector('.lyr-line__main')).fontSize : null,
    };
  };

  V.openStage();
  for (let i = 0; i < 30 && !V.scroller; i++) await wait(200);
  await wait(1200);

  const out = { atOpen: measure('open') };

  // 播放器在暂停态会不停把时间推回 0，先冻住它，才能单独看「中段定位」
  const origOnTime = V.onTime.bind(V);
  V.onTime = () => {};
  origOnTime(62, 214);
  await wait(60);
  out.midNow = measure('mid-now');
  await wait(1200);
  out.midSettled = measure('mid-settled');

  // 往回跳：不能停在旧位置
  origOnTime(18, 214);
  await wait(60);
  out.backNow = measure('back-now');
  await wait(1200);
  out.backSettled = measure('back-settled');
  V.onTime = origOnTime;

  // 全屏
  document.querySelector('#win-full').click();
  await wait(1500);
  out.fullscreen = measure('fullscreen');

  // 退出全屏
  document.querySelector('#full-exit').click();
  await wait(1500);
  out.restored = measure('restored');

  MU.store.save();
  return out;
})();
