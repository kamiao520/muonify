/* 功能验证：库内视频真的能当歌词页背景解码 */
(async function () {
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  const list = await api.bgLibrary();
  out.items = (list.items || []).length;
  const v = (list.items || []).find((i) => i.type === 'video');
  if (!v) return out;

  MU.state.lyricBg = { mode: 'lib', id: v.id, name: v.name, path: v.file };
  MU.lyricsView.applyBg();
  await wait(2600);
  const host = document.querySelector('#lyr-media');
  const el = host && host.querySelector('video');
  out.hasVideo = !!el;
  out.vw = el ? el.videoWidth : 0;
  out.vh = el ? el.videoHeight : 0;
  out.readyState = el ? el.readyState : -1;
  out.err = el && el.error ? el.error.code : 0;
  out.hasMedia = MU.lyricsView.root.classList.contains('has-media');
  out.bgKey = host ? host.dataset.bgKey : '';

  // 切回封面，确认能收干净
  MU.lyricsView.setBg({ mode: 'cover', path: null });
  await wait(400);
  out.cleared = !(document.querySelector('#lyr-media video'));
  out.clearedHasMedia = MU.lyricsView.root.classList.contains('has-media');
  return out;
})();
