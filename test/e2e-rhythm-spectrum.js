/* 假频谱注入：峰值生成音符、节流、暂停不生成 */
'use strict';
const { openApp, out } = require('./rhythm-common');

(async () => {
  const app = await openApp(9375);
  const r = await app.ev(`(async () => {
    MU.rhythm.enter(true);
    await new Promise(r => setTimeout(r, 300));
    MU.rhythm.notes = [];
    for (let i = 0; i < 10; i++) MU.rhythm._feedLevels(new Uint8Array(64), i * 0.1);
    const quiet = MU.rhythm.notes.length;
    const loud = new Uint8Array(64);
    for (let i = 1; i <= 6; i++) loud[i] = 230;
    for (let i = 0; i < 30; i++) MU.rhythm._feedLevels(loud, i * 0.1);
    const peak = MU.rhythm.notes.length;
    MU.rhythm.notes = [];
    MU.rhythm._paused = true;
    for (let i = 0; i < 20; i++) MU.rhythm._feedLevels(loud, i * 0.1);
    const paused = MU.rhythm.notes.length;
    MU.rhythm._paused = false;
    return { quiet, peak, paused };
  })()`);
  out('spectrum', JSON.stringify(r));
  let failed = false;
  const check = (ok, label, detail) => { if (!ok) failed = true; out(ok ? 'PASS' : 'FAIL', label, detail === undefined ? '' : JSON.stringify(detail)); };
  check(r && r.quiet === 0, '静音不生成', r.quiet);
  check(r && r.peak >= 4 && r.peak <= 20, '峰值生成且被节流', r.peak);
  check(r && r.paused === 0, '暂停不生成', r.paused);
  await app.close();
  process.exit(failed ? 1 : 0);
})();
