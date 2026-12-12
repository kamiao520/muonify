/* 视频背景回归：暂停时不空转、播放/暂停联动、视频模式下歌词层关闭毛玻璃。
   跑法同 test/e2e-opt-audit.js：
   $env:ELECTRON_RUN_AS_NODE='1'
   .\node_modules\electron\dist\electron.exe --experimental-websocket test\e2e-video-bg.js */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { openApp, wait, out } = require('./rhythm-common');

function firstVideo() {
  const dir = path.join(process.env.APPDATA || os.homedir(), 'Muonify', 'backgrounds');
  try {
    for (const name of fs.readdirSync(dir)) {
      if (/\.(mp4|webm|m4v|mov|ogv)$/i.test(name)) return path.join(dir, name);
    }
  } catch {}
  return '';
}

(async () => {
  const video = firstVideo();
  if (!video) {
    out('SKIP 没有找到视频背景文件');
    process.exit(0);
  }

  const app = await openApp(9234);
  const r = await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const oldBg = MU.state.lyricBg;
    const oldTrack = MU.lyricsView.track;

    MU.lyricsView.onTrack({ id: '__video-bg', title: '测试', artist: 'test', duration: 100, isRemote: false, path: 'C:/no-such.mp4' });
    MU.state.lyricBg = { mode: 'lib', path: ${JSON.stringify(video)}, id: 'test' };
    MU.lyricsView._bgKey = '';
    MU.lyricsView.applyBg();
    MU.lyricsView.openStage();
    await wait(500);

    const host = document.querySelector('#lyr-media');
    const v = host && host.querySelector('video');
    const stage = document.querySelector('#lyr');
    const sample = document.querySelector('#lyr .lyr__transport') || document.querySelector('#lyr .lyr__style-cur');
    const out = {
      hasVideoBg: stage.classList.contains('has-video-bg'),
      isVideo: !!v,
      pausedWhenIdle: v ? v.paused : null,
      blurWhenVideo: sample ? getComputedStyle(sample).backdropFilter || getComputedStyle(sample).webkitBackdropFilter : 'no-sample',
    };

    MU.bus.emit('player:playstate', true);
    await wait(800);
    out.playingAfterTrue = v ? !v.paused : null;

    MU.bus.emit('player:playstate', false);
    await wait(300);
    out.pausedAfterFalse = v ? v.paused : null;

    MU.lyricsView.close();
    MU.state.lyricBg = oldBg;
    MU.lyricsView._bgKey = '';
    MU.lyricsView.applyBg();
    MU.lyricsView.track = oldTrack;
    return out;
  })()`);

  out('video-bg', JSON.stringify(r));
  const pass =
    r &&
    r.isVideo === true &&
    r.hasVideoBg === true &&
    r.pausedWhenIdle === true &&
    r.playingAfterTrue === true &&
    r.pausedAfterFalse === true &&
    (r.blurWhenVideo === 'none' || r.blurWhenVideo === 'no-sample');
  out(pass ? 'PASS' : 'FAIL');
  await app.close();
  process.exit(pass ? 0 : 1);
})().catch((e) => {
  out('FAILED', e && e.message);
  process.exit(1);
});
