/* 全局背景：挂上视频后是否在所有主页面显示、位置是否避开左侧栏、切页不暂停 */
(async function () {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const VIDEO = 'C:\\Program Files (x86)\\Steam\\steamapps\\workshop\\content\\431960\\2706541977\\Paradise_by_visualdon_loop.mp4';
  const out = {};

  MU.state.homeBg = { mode: 'file', path: VIDEO };
  MU.store.set('homeBg', MU.state.homeBg, true);

  // 点侧栏「首页」触发一次 render，让 syncAppBg 生效
  const homeBtn = document.querySelector('.rail__item[data-view="home"]');
  homeBtn.click();
  for (let i = 0; i < 30; i++) {
    const v = document.querySelector('#stage-bg video');
    if (v && v.readyState >= 2) break;
    await wait(300);
  }

  const lay = document.querySelector('#stage-bg').getBoundingClientRect();
  const stage = document.querySelector('#stage').getBoundingClientRect();
  const rail = document.querySelector('.rail').getBoundingClientRect();
  const v = document.querySelector('#stage-bg video');
  out.home = {
    hasClass: document.body.classList.contains('has-app-bg'),
    display: getComputedStyle(document.querySelector('#stage-bg')).display,
    video: v ? { readyState: v.readyState, paused: v.paused, w: v.videoWidth, h: v.videoHeight } : null,
    layerLeft: Math.round(lay.left),
    railRight: Math.round(rail.right),
    stageLeft: Math.round(stage.left),
    coversStage: Math.round(lay.left) === Math.round(stage.left) && Math.round(lay.width) === Math.round(stage.width),
  };

  // 切到别的页应该继续显示，视频不暂停、不重建
  document.querySelector('.rail__item[data-view="library"]').click();
  await wait(600);
  const v2 = document.querySelector('#stage-bg video');
  out.otherPage = {
    hasClass: document.body.classList.contains('has-app-bg'),
    display: getComputedStyle(document.querySelector('#stage-bg')).display,
    sameVideo: v2 === v,
    videoPaused: (v2 || { paused: null }).paused,
  };

  // 歌词页打开时全局背景暂停；关闭后恢复（没有歌曲时跳过）
  if (MU.lyricsView && MU.lyricsView.track) {
    MU.lyricsView.openStage();
    await wait(400);
    out.lyricsOpen = {
      hasClass: document.body.classList.contains('has-app-bg'),
      videoPaused: (document.querySelector('#stage-bg video') || { paused: null }).paused,
    };
    MU.lyricsView.close();
    await wait(400);
    out.lyricsClosed = {
      videoPaused: (document.querySelector('#stage-bg video') || { paused: null }).paused,
    };
  } else {
    out.lyricsOpen = 'no-track';
  }

  // 回首页继续截图
  homeBtn.click();
  await wait(900);
  return out;
})()
