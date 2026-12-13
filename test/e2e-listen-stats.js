/* 听歌统计端到端：播放 3.5 秒应累计约 3 秒；拖动进度条不应造成跳变；
   关窗时未落盘的那一段应通过同步写补上。
   跑法：ELECTRON_RUN_AS_NODE=1 electron --experimental-websocket test/e2e-listen-stats.js */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openApp, wait, out } = require('./rhythm-common');

const PORT = 9248;
const SR = 44100;
const DUR = 8;
const DIR = path.join(os.tmpdir(), 'muonium-listen-' + PORT);
const UD = path.join(os.tmpdir(), 'muonium-e2e-' + PORT);
const STATS = path.join(UD, 'listen-stats.json');

function wav() {
  const n = SR * DUR;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24);
  b.writeUInt32LE(SR * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / SR) * 12000), 44 + i * 2);
  }
  return b;
}

/* 先删 junction 再删目录，避免递归删除跟到真实 sources */
function clearUD() {
  const link = path.join(UD, 'sources');
  try { if (fs.existsSync(link)) fs.rmSync(link, { recursive: false, force: true }); } catch {}
  try { fs.rmSync(UD, { recursive: true, force: true }); } catch (e) { out('clean-ud ' + e.code); }
}

function readDisk() {
  try {
    return JSON.parse(fs.readFileSync(STATS, 'utf8'));
  } catch (e) {
    out('read-stats ' + e.code);
    return null;
  }
}

(async () => {
  clearUD();
  fs.rmSync(DIR, { recursive: true, force: true });
  fs.mkdirSync(DIR, { recursive: true });

  const file = path.join(DIR, 'listen.wav');
  fs.writeFileSync(file, wav());

  const app = await openApp(PORT, { keepUserData: true });

  // 1. 正常播放 3.6 秒后主动 flush（异步写盘）
  const played = await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const url = window.muonium.mediaUrl(${JSON.stringify(file)});
    const track = { id: 'listen-test', title: 'Listen Test', artist: 'Tester', path: ${JSON.stringify(file)}, url, duration: ${DUR}, isRemote: false };
    // 只留测试曲目：否则拖到曲尾会自动切到恢复队列里的真实歌曲，统计多出一条，断言失真
    MU.player.setQueue([track], 0, { autoplay: true });
    await wait(3600);
    MU.listenStats.flush();
    await wait(400);
    return { playing: MU.player.playing, t: MU.player.audio.currentTime, stats: MU.listenStats.get() };
  })()`);
  await wait(300);
  const diskAfterFlush = readDisk();

  // 2. 拖动进度条：跳 20 秒（超出文件长度会被夹住），不应把这 20 秒计入
  const seeked = await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const a = MU.player.audio;
    const before = MU.listenStats.get().total;
    a.currentTime = Math.min(a.duration - 0.2, a.currentTime + 20);
    await wait(1200);
    MU.listenStats.flush();
    return { before, after: MU.listenStats.get().total };
  })()`);

  // 3. 再放同一首 0.9 秒后立即关窗（不调 flush），验证关窗同步落盘
  const tail = await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const url = window.muonium.mediaUrl(${JSON.stringify(file)});
    const track = { id: 'listen-test', title: 'Listen Test', artist: 'Tester', path: ${JSON.stringify(file)}, url, duration: ${DUR}, isRemote: false };
    const before = MU.listenStats.get().total;
    MU.player.load(track, true);
    await wait(900);
    return { before, after: MU.listenStats.get().total };
  })()`);

  await app.close();
  const diskAfterClose = readDisk();

  const s = played && played.stats;
  const trackKeys = s ? Object.keys(s.tracks) : [];
  const rec = trackKeys.length ? s.tracks[trackKeys[0]] : null;
  const seekDelta = seeked ? seeked.after - seeked.before : 99;
  const diskFlushTotal = diskAfterFlush ? Number(diskAfterFlush.total) : -1;
  const diskCloseTotal = diskAfterClose ? Number(diskAfterClose.total) : -1;
  const diskCloseTracks = diskAfterClose && diskAfterClose.tracks ? Object.keys(diskAfterClose.tracks).length : -1;

  out(JSON.stringify({
    playing: played && played.playing,
    t: played && Number(played.t.toFixed(2)),
    total: s && Number(s.total.toFixed(2)),
    dailyKeys: s ? Object.keys(s.daily) : [],
    trackKeys,
    trackSec: rec && Number(rec.s.toFixed(2)),
    plays: rec && rec.p,
    seekDelta: Number(seekDelta.toFixed(2)),
    tailGain: tail && Number((tail.after - tail.before).toFixed(2)),
    diskFlushTotal: Number(diskFlushTotal.toFixed(2)),
    diskCloseTotal: Number(diskCloseTotal.toFixed(2)),
    diskCloseTracks,
  }));

  const pass =
    played && played.playing &&
    s && s.total >= 2.5 && s.total <= 4.5 &&
    rec && rec.s >= 2 && rec.p === 0 &&
    seekDelta < 1.5 &&
    diskAfterFlush && diskFlushTotal >= 2.5 && diskFlushTotal <= 4.5 &&
    diskAfterFlush.tracks && Object.keys(diskAfterFlush.tracks).length === 1 &&
    tail && tail.after - tail.before >= 0.3 &&
    diskCloseTotal > diskFlushTotal + 0.3 &&
    diskCloseTracks === 1;

  out(pass ? 'PASS' : 'FAIL');

  clearUD();
  fs.rmSync(DIR, { recursive: true, force: true });
  process.exit(pass ? 0 : 1);
})().catch((e) => {
  out('FAILED ' + (e && e.message));
  clearUD();
  fs.rmSync(DIR, { recursive: true, force: true });
  process.exit(1);
});
