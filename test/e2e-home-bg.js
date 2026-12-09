/* 首页背景：挂上视频后是否只在首页显示、位置是否避开左侧栏 */
(async function () {
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const VIDEO = 'C:\\Program Files (x86)\\Steam\\steamapps\\workshop\\content\\431960\\2706541977\\Paradise_by_visualdon_loop.mp4';
  const out = {};

  MU.state.homeBg = { mode: 'file', path: VIDEO };
  MU.store.set('homeBg', MU.state.homeBg, true);

  // 点侧栏「首页」触发一次 render，让 syncHomeBg 生效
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
    hasClass: document.body.classList.contains('has-home-bg'),
    display: getComputedStyle(document.querySelector('#stage-bg')).display,
    video: v ? { readyState: v.readyState, paused: v.paused, w: v.videoWidth, h: v.videoHeight } : null,
    layerLeft: Math.round(lay.left),
    railRight: Math.round(rail.right),
    stageLeft: Math.round(stage.left),
    coversStage: Math.round(lay.left) === Math.round(stage.left) && Math.round(lay.width) === Math.round(stage.width),
  };

  // 切到别的页应该收起
  document.querySelector('.rail__item[data-view="library"]').click();
  await wait(500);
  out.otherPage = {
    hasClass: document.body.classList.contains('has-home-bg'),
    display: getComputedStyle(document.querySelector('#stage-bg')).display,
    videoPaused: (document.querySelector('#stage-bg video') || { paused: null }).paused,
  };

  // 回首页继续截图
  homeBtn.click();
  await wait(900);
  return out;
})();
