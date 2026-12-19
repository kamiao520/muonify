/* ============================================================
   sleep.js — 睡眠定时
   两种模式：倒计时到点暂停；播完当前歌曲暂停（由 player 的
   handleEnded 调 onTrackEnd，接缝处直接停，不会让下一首先响一声）。
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;

  const MODE_TIME = 'time';
  const MODE_TRACK = 'track';

  let mode = '';
  let deadline = 0;
  let timer = 0;
  let stopAfterTrack = false;

  function emit() {
    MU.bus.emit('sleep:changed');
  }

  function clear() {
    if (timer) {
      clearInterval(timer);
      timer = 0;
    }
    deadline = 0;
    stopAfterTrack = false;
    mode = '';
  }

  function active() {
    return mode !== '';
  }

  function kind() {
    return mode;
  }

  function wantsStopAfterTrack() {
    return stopAfterTrack;
  }

  function label() {
    if (mode === MODE_TRACK) return '播完这首暂停';
    if (mode !== MODE_TIME) return '';
    const left = Math.max(0, deadline - Date.now());
    const s = Math.ceil(left / 1000);
    return '还剩 ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  /** 到点：停掉计时再暂停，避免 pause 触发的回调又进来一次 */
  function fire(message) {
    clear();
    emit();
    try {
      MU.player.pause();
    } catch {}
    MU.island.notify(message, 'info');
  }

  function start(minutes) {
    const min = Number(minutes);
    if (!(min > 0)) return;
    clear();
    mode = MODE_TIME;
    deadline = Date.now() + min * 60e3;
    timer = setInterval(() => {
      if (Date.now() >= deadline) {
        fire('睡眠定时结束，已暂停');
        return;
      }
      emit(); // 让按钮上的剩余时间跟着走
    }, 1000);
    emit();
    MU.island.notify(min + ' 分钟后暂停播放', 'info');
  }

  function untilTrackEnd() {
    clear();
    mode = MODE_TRACK;
    stopAfterTrack = true;
    emit();
    MU.island.notify('播完当前歌曲后暂停', 'info');
  }

  function cancel(silent) {
    if (!active()) return;
    clear();
    emit();
    if (!silent) MU.island.notify('睡眠定时已取消', 'info');
  }

  /** player.handleEnded 调用：到这里就不再往下切歌 */
  function onTrackEnd() {
    if (!stopAfterTrack) return;
    clear();
    emit();
    MU.island.notify('已播完当前歌曲，暂停', 'info');
  }

  MU.sleep = {
    start,
    untilTrackEnd,
    cancel,
    active,
    kind,
    label,
    wantsStopAfterTrack,
    onTrackEnd,
  };
})();
