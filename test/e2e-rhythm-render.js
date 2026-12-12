/* 投影函数：四轨梯形顶部收窄、底部铺满；canvas 按 DPR 放大 */
'use strict';
const { openApp, out } = require('./rhythm-common');

(async () => {
  const app = await openApp(9374);
  const r = await app.ev(`(async () => {
    const track = { id: 'rhythm-render', title: '渲染测试', artist: 'test', duration: 120, isRemote: false, path: 'C:/no-such-render.mp3' };
    MU.lyricsView.onTrack(track);
    MU.lyricsView.openStage();
    MU.lyricsView.setDoc('');
    await new Promise(r => setTimeout(r, 300));
    MU.rhythm.enter(true);
    await new Promise(r => setTimeout(r, 500));
    const W = MU.rhythm._w, H = MU.rhythm._h;
    const top0 = MU.rhythm._project(0, 0);
    const top3 = MU.rhythm._project(3, 0);
    const bot0 = MU.rhythm._project(0, 1);
    const bot3 = MU.rhythm._project(3, 1);
    return {
      W, H,
      canvasW: MU.rhythm.canvas.width,
      dpr: MU.rhythm._dpr,
      top0, top3, bot0, bot3,
    };
  })()`);
  out('render', JSON.stringify(r));
  let failed = false;
  const check = (ok, label) => { if (!ok) failed = true; out(ok ? 'PASS' : 'FAIL', label); };
  const near = (a, b, tol) => Math.abs(a - b) <= tol;
  check(r && r.W > 200 && r.H > 100, '舞台尺寸有效');
  check(r && near(r.top0.x, r.W * 0.305, 6), '顶部 lane0 中心 30.5%');
  check(r && near(r.top3.x, r.W * 0.695, 6), '顶部 lane3 中心 69.5%');
  check(r && near(r.bot0.x, r.W * 0.125, 6), '底部 lane0 中心 12.5%');
  check(r && near(r.bot3.x, r.W * 0.875, 6), '底部 lane3 中心 87.5%');
  check(r && near(r.top0.w, r.W * 0.13 * 0.88, 4), '顶部音符宽约为轨道宽 88%');
  check(r && near(r.bot0.w, r.W * 0.25 * 0.88, 4), '底部音符宽约为轨道宽 88%');
  check(r && Math.abs(r.canvasW - Math.round(r.W * r.dpr)) <= 1, 'canvas 按 DPR 放大');
  await app.shot('rhythm-render');
  await app.close();
  process.exit(failed ? 1 : 0);
})();
