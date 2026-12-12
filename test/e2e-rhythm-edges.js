/* 暂停停循环、seek 清音符、设置关闭后不自动进入 */
'use strict';
const { openApp, out } = require('./rhythm-common');

(async () => {
  const app = await openApp(9376);
  const r = await app.ev(`(async () => {
    MU.rhythm.enter(true);
    await new Promise(r => setTimeout(r, 300));
    MU.rhythm.notes = [{ lane: 1, t0: 0 }];
    MU.player.playing = false;
    MU.rhythm._syncLoop();
    await new Promise(r => setTimeout(r, 100));
    const loopStopped = !MU.rhythm._raf;
    MU.rhythm.notes = [{ lane: 1, t0: 5 }];
    MU.rhythm._lastTime = 5;
    MU.player.playing = true;
    MU.player.audio.currentTime = 30;
    MU.rhythm._frame();
    const afterSeek = MU.rhythm.notes.length;
    MU.rhythm.exit();
    MU.state.rhythmAuto = false;
    MU.rhythm.onLyrics({ id: 'x', title: 'x', language: '纯音乐' }, { synced: false, lines: [] });
    await new Promise(r => setTimeout(r, 400));
    const autoOff = MU.rhythm.active;
    MU.state.rhythmAuto = true;
    return { loopStopped, afterSeek, autoOff };
  })()`);
  out('edges', JSON.stringify(r));
  let failed = false;
  const check = (ok, label, detail) => { if (!ok) failed = true; out(ok ? 'PASS' : 'FAIL', label, detail === undefined ? '' : JSON.stringify(detail)); };
  check(r && r.loopStopped, '暂停停止渲染循环', r);
  check(r && r.afterSeek === 0, 'seek 后清空音符', r && r.afterSeek);
  check(r && r.autoOff === false, '设置关闭后不自动进入', r && r.autoOff);
  await app.close();
  process.exit(failed ? 1 : 0);
})();
