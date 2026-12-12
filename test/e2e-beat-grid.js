/* 离线节拍网格回归：多乐器 120 BPM，要求锁定 BPM 且相位误差 ≤ 60ms。
   跑法：electron test/e2e-beat-grid.js */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openApp, wait, out } = require('./rhythm-common');

const PORT = 9247;
const DIR = path.join(os.tmpdir(), 'muonium-beat-grid-' + PORT);
const SR = 44100;
const DUR = 20;

function wav(samples) {
  const n = samples.length;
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
    b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  }
  return b;
}

/* 与 Phase 0 相同的多乐器混音：底鼓 + 军鼓 + 踩镲 + 贝斯 + 铺底 + 人声感 */
function poly(bpm) {
  const n = SR * DUR;
  const s = new Float32Array(n);
  const beat = 60 / bpm;
  const add = (start, len, fn) => {
    const i0 = Math.floor(start * SR);
    const i1 = Math.min(n, i0 + Math.floor(len * SR));
    for (let i = Math.max(0, i0); i < i1; i++) s[i] += fn((i - i0) / SR);
  };
  for (let k = 0; k * beat < DUR - 0.5; k++) {
    add(k * beat, 0.16, (t) => Math.sin(Math.PI * 2 * (85 - 45 * Math.min(1, t / 0.06)) * t) * Math.exp(-t * 22) * 0.8);
  }
  for (let k = 0; k * beat < DUR - 0.5; k++) {
    if (k % 4 !== 1 && k % 4 !== 3) continue;
    add(k * beat, 0.13, (t) => (Math.random() * 2 - 1) * Math.exp(-t * 35) * 0.32);
  }
  for (let k = 0; k * beat * 0.5 < DUR - 0.4; k++) {
    add(k * beat * 0.5, 0.045, (t) => (Math.random() * 2 - 1) * Math.exp(-t * 90) * 0.1);
  }
  const notes = [55, 73.42, 82.41, 61.74, 55, 65.41, 73.42, 49];
  for (let k = 0; k * beat * 0.5 < DUR - 0.4; k++) {
    const f = notes[k % notes.length];
    add(k * beat * 0.5, 0.24, (t) => Math.sin(Math.PI * 2 * f * t) * Math.exp(-t * 6) * 0.26);
  }
  add(0, DUR, (t) => (Math.sin(Math.PI * 2 * 220 * t) + Math.sin(Math.PI * 2 * 277.18 * t) + Math.sin(Math.PI * 2 * 329.63 * t)) * 0.028 * (0.7 + 0.3 * Math.sin(Math.PI * 2 * 0.25 * t)));
  for (let k = 0; k * beat < DUR - 0.6; k++) {
    add(k * beat, beat * 0.72, (t) => Math.sin(Math.PI * 2 * (440 + 6 * Math.sin(Math.PI * 2 * 5.5 * t)) * t) * 0.07 * Math.min(1, t * 12) * Math.min(1, (beat * 0.72 - t) * 8));
  }
  return wav(s);
}

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true });
  fs.mkdirSync(DIR, { recursive: true });
  // 清掉上一轮残留的临时 userData（里面可能有旧的 beat-cache）
  // sources 是指回真实目录的 junction，必须先删链接再删目录，否则 rmdir 会报 ENOTEMPTY
  const UD = path.join(os.tmpdir(), 'muonium-e2e-' + PORT);
  if (fs.existsSync(UD)) {
    const link = path.join(UD, 'sources');
    try { if (fs.existsSync(link)) fs.rmSync(link, { recursive: false, force: true }); } catch (e) { out('unlink-sources ' + e.code); }
    try { fs.rmSync(UD, { recursive: true, force: true }); } catch (e) { out('rm-ud ' + e.code); }
  }
  const file = path.join(DIR, 'poly-120.wav');
  fs.writeFileSync(file, poly(120));

  const app = await openApp(PORT);
  await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const url = window.muonium.mediaUrl(${JSON.stringify(file)});
    const track = { id: 'beat-grid-120', title: 'grid', artist: 'test', path: ${JSON.stringify(file)}, url, duration: ${DUR}, isRemote: false };
    MU.player.load(track, true);
    await wait(900);
    MU.rhythm.enter(true);
    return { playing: MU.player.playing, active: MU.rhythm.active };
  })()`);

  // 等离线分析完成（解码 + 分片分析）
  const r = await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 60; i++) {
      if (MU.rhythm._grid) break;
      await wait(250);
    }
    const g = MU.rhythm._grid;
    if (!g) return { timeout: true, playing: MU.player.playing, t: MU.player.audio.currentTime };
    await wait(2200);
    const P = 0.5;
    const errs = g.beats.slice(1, 13).map((b) => {
      const m = ((b % P) + P) % P;
      return Math.min(m, P - m);
    }).sort((a, b) => a - b);
    const median = errs.length ? errs[Math.floor(errs.length / 2)] : 9;
    return {
      bpm: g.bpm,
      confidence: g.confidence,
      beats: g.beats.length,
      medianErr: median,
      period: MU.rhythm._period,
      cursor: MU.rhythm._gridCursor,
      notes: MU.rhythm.notes.length,
    };
  })()`);

  await app.close();
  fs.rmSync(DIR, { recursive: true, force: true });
  out(JSON.stringify(r));
  const pass = r && !r.timeout && Math.abs(r.bpm - 120) <= 2.5 && r.beats >= 20 && r.medianErr <= 0.06 && Math.abs(r.period - 0.5) <= 0.02;
  out(pass ? 'PASS' : 'FAIL');
  process.exit(pass ? 0 : 1);
})().catch((e) => {
  out('FAILED ' + (e && e.message));
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch {}
  process.exit(1);
});
