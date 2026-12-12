/* 节奏覆盖层与入口按钮存在、默认隐藏、在歌词舞台内 */
'use strict';
const { openApp, out } = require('./rhythm-common');

(async () => {
  const app = await openApp(9372);
  const r = await app.ev(`(() => ({
    layer: !!document.querySelector('#rhythm'),
    canvas: !!document.querySelector('#rhythm-canvas'),
    hidden: (document.querySelector('#rhythm') || {}).hidden,
    btn: !!document.querySelector('#lyr-rhythm-btn'),
    // 画面里不再放「退出节奏」：顶栏音符按钮是唯一开关，ESC 兜底
    exitBtnGone: !document.querySelector('#rhythm-exit'),
    noButtonsInLayer: document.querySelectorAll('#rhythm button').length === 0,
    rhythmInStage: !!document.querySelector('#lyr-stage #rhythm'),
  }))()`);
  out('DOM', JSON.stringify(r));
  let failed = false;
  const check = (ok, label) => { if (!ok) failed = true; out(ok ? 'PASS' : 'FAIL', label); };
  check(r && r.layer, '覆盖层存在');
  check(r && r.canvas, 'canvas 存在');
  check(r && r.hidden === true, '默认隐藏');
  check(r && r.btn, '歌词页节奏按钮存在');
  check(r && r.exitBtnGone && r.noButtonsInLayer, '覆盖层内已无退出按钮');
  check(r && r.rhythmInStage, '覆盖层在歌词舞台内');
  await app.close();
  process.exit(failed ? 1 : 0);
})();
