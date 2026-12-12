/* 纯音乐：显示歌词 -> 5 秒后自动进入；切歌/关闭退出；非纯音乐不自动进入 */
'use strict';
const { openApp, out, wait } = require('./rhythm-common');

(async () => {
  const app = await openApp(9373);
  const fake = await app.ev(`(async () => {
    const track = { id: 'rhythm-test-a', title: '纯音乐测试', artist: 'test', duration: 180, isRemote: false, path: 'C:/no-such.mp3' };
    MU.lyricsView.onTrack(track);
    MU.lyricsView.openStage();
    MU.lyricsView.setDoc('[00:00.00]纯音乐，请欣赏');
    return { open: MU.lyricsView.open, track: MU.lyricsView.track && MU.lyricsView.track.id };
  })()`);
  out('setup', JSON.stringify(fake));
  await wait(5600);
  const auto = await app.ev(`(() => ({ active: MU.rhythm.active, hidden: document.querySelector('#rhythm').hidden }))()`);
  out('auto', JSON.stringify(auto));

  const normal = await app.ev(`(async () => {
    MU.rhythm.exit();
    await new Promise(r => setTimeout(r, 300));
    const track = { id: 'rhythm-test-b', title: 'B', artist: 'test', duration: 120, isRemote: false, path: 'C:/no-such2.mp3' };
    MU.lyricsView.onTrack(track);
    MU.lyricsView.openStage();
    MU.lyricsView.setDoc('[00:00.00]普通歌词第一行\\n[00:03.00]普通歌词第二行');
    await new Promise(r => setTimeout(r, 5600));
    return { active: MU.rhythm.active };
  })()`);
  out('normal', JSON.stringify(normal));

  const closeExit = await app.ev(`(async () => {
    MU.rhythm.enter(true);
    await new Promise(r => setTimeout(r, 200));
    MU.lyricsView.close();
    await new Promise(r => setTimeout(r, 200));
    return { active: MU.rhythm.active, open: MU.lyricsView.open };
  })()`);
  out('close', JSON.stringify(closeExit));

  let failed = false;
  const check = (ok, label, detail) => { if (!ok) failed = true; out(ok ? 'PASS' : 'FAIL', label, detail === undefined ? '' : JSON.stringify(detail)); };
  check(auto && auto.active === true && auto.hidden === false, '纯音乐 5 秒后自动进入', auto);
  check(normal && normal.active === false, '非纯音乐不自动进入', normal);
  check(closeExit && closeExit.active === false, '关闭歌词页退出节奏', closeExit);
  await app.close();
  process.exit(failed ? 1 : 0);
})();
