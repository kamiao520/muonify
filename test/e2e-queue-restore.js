/* 重启续播队列回归：队列持久化、听完自动下一首、老状态用最近播放兜底。
   跑法同 test/e2e-opt-audit.js：
   $env:ELECTRON_RUN_AS_NODE='1'
   .\node_modules\electron\dist\electron.exe --experimental-websocket test\e2e-queue-restore.js */
'use strict';

const { openApp, wait, out } = require('./rhythm-common');

(async () => {
  const app = await openApp(9235);
  const results = {};

  // 1) 造三首在线队列，重启后应原样恢复并把游标对准 lastTrack
  await app.ev(`(() => {
    ['__q1','__q2','__q3'].forEach((id) => {
      MU.library.rememberRemote({ id, isRemote: true, sourceId: 'kugou', title: id, artist: 'test', duration: 180 });
    });
    MU.state.queue = ['__q1','__q2','__q3'];
    MU.state.queueIndex = 1;
    MU.state.lastTrack = '__q2';
    MU.state.playMode = 'sequential';
    // 重载会触发 beforeunload -> persistPosition：把舞台上那首也换成 __q2，
    // 否则它会把真实的 lastTrack 写回去，盖掉这里的造数
    MU.player.current = { id: '__q2', title: '__q2', isRemote: true, sourceId: 'kugou', duration: 180 };
    MU.player._loadedId = '__q2';
    MU.player.playing = false;
    MU.store.saveNowSync();
  })()`);
  await app.send('Page.reload', {});
  await wait(8000);

  results.restored = await app.ev(`(() => ({
    queue: MU.player.queue.map((t) => t.id),
    index: MU.player.index,
    current: MU.player.current && MU.player.current.id,
  }))()`);

  // 2) 模拟这首播放结束：应自动切到队列下一首
  results.ended = await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    MU.player.audio.dispatchEvent(new Event('ended'));
    await wait(300);
    return { current: MU.player.current && MU.player.current.id, index: MU.player.index };
  })()`);

  // 3) 老状态没有队列：用最近播放兜底，仍然有下一首
  await app.ev(`(() => {
    MU.state.queue = [];
    MU.state.lastTrack = '__q2';
    MU.state.recent = ['__q2','__q1','__q3'];
    MU.state.playMode = 'sequential';
    MU.player.current = { id: '__q2', title: '__q2', isRemote: true, sourceId: 'kugou', duration: 180 };
    MU.player._loadedId = '__q2';
    MU.player.playing = false;
    MU.store.saveNowSync();
  })()`);
  await app.send('Page.reload', {});
  await wait(8000);

  results.fallback = await app.ev(`(() => ({
    len: MU.player.queue.length,
    index: MU.player.index,
    current: MU.player.current && MU.player.current.id,
  }))()`);

  out(JSON.stringify(results));
  const pass =
    results.restored.current === '__q2' &&
    results.restored.index === 1 &&
    results.restored.queue.join(',') === '__q1,__q2,__q3' &&
    results.ended.current === '__q3' &&
    results.ended.index === 2 &&
    results.fallback.len >= 2 &&
    results.fallback.index >= 0 &&
    results.fallback.current === '__q2';
  out(pass ? 'PASS' : 'FAIL');
  await app.close();
  process.exit(pass ? 0 : 1);
})().catch((e) => {
  out('FAILED', e && e.message);
  process.exit(1);
});
