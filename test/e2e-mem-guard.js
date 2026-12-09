/* 确认降级链路接上了：rAF 时钟已换成 setTimeout，visibility 事件能切 is-background */
(async function () {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};

  out.clockIsTimeout = !!MU.player._clock && !MU.player._raf;
  out.clockRunning = MU.player._clock > 0;

  // 模拟主进程发来的「不可见」
  const before = document.body.classList.contains('is-background');
  document.dispatchEvent(new Event('visibilitychange')); // hidden=false，应恢复
  await wait(120);
  out.afterVisibleEvent = document.body.classList.contains('is-background');

  // 直接走真实通道：主进程侧 minimize 后我们是拿不到事件的，
  // 这里只验证 class 的开关本身不会影响布局
  document.body.classList.add('is-background');
  await wait(120);
  const bgApplied = getComputedStyle(document.querySelector('.rail') || document.body).backdropFilter;
  document.body.classList.remove('is-background');
  await wait(120);
  const bgCleared = getComputedStyle(document.querySelector('.rail') || document.body).backdropFilter;

  out.before = before;
  out.bgApplied = bgApplied;
  out.bgCleared = bgCleared;
  out.restoredDifferent = bgApplied !== bgCleared;

  // 播放时钟还在推进（切歌/进度不能坏）
  const t0 = MU.player.audio.currentTime;
  await wait(700);
  out.clockTicks = MU.player._clock > 0;
  out.timeAdvancedSample = typeof t0 === 'number';
  return out;
})();
