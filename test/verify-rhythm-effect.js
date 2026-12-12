/* 节奏模式效果验证：多乐器 120 BPM，量「脉冲落线时刻」与真实拍点的偏差，
   并验证节拍缓存已落盘。跑法：
   electron --experimental-websocket test/verify-rhythm-effect.js */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openApp, wait, out } = require('./rhythm-common');

const PORT = 9251;
const DIR = path.join(os.tmpdir(), 'muonium-grid-effect-' + PORT);
const SR = 44100;
const DUR = 40;
const BPM = 120;
const BEAT = 60 / BPM;

/* 固定种子，保证每次测的是同一条音频 */
let seed = 20261212;
function rnd() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}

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

/* 底鼓 + 军鼓(2/4 拍) + 八分踩镲 + 贝斯换音 + 和弦铺底 + 人声感持续音 */
function poly() {
  const n = SR * DUR;
  const s = new Float32Array(n);
  const add = (start, len, fn) => {
    const i0 = Math.floor(start * SR);
    const i1 = Math.min(n, i0 + Math.floor(len * SR));
    for (let i = Math.max(0, i0); i < i1; i++) s[i] += fn((i - i0) / SR);
  };
  for (let k = 0; k * BEAT < DUR - 0.5; k++) {
    add(k * BEAT, 0.16, (t) => Math.sin(Math.PI * 2 * (85 - 45 * Math.min(1, t / 0.06)) * t) * Math.exp(-t * 22) * 0.8);
  }
  for (let k = 0; k * BEAT < DUR - 0.5; k++) {
    if (k % 4 !== 1 && k % 4 !== 3) continue;
    add(k * BEAT, 0.13, (t) => (rnd() * 2 - 1) * Math.exp(-t * 35) * 0.32);
  }
  for (let k = 0; k * BEAT * 0.5 < DUR - 0.4; k++) {
    add(k * BEAT * 0.5, 0.045, (t) => (rnd() * 2 - 1) * Math.exp(-t * 90) * 0.1);
  }
  const notes = [55, 73.42, 82.41, 61.74, 55, 65.41, 73.42, 49];
  for (let k = 0; k * BEAT * 0.5 < DUR - 0.4; k++) {
    const f = notes[k % notes.length];
    add(k * BEAT * 0.5, 0.24, (t) => Math.sin(Math.PI * 2 * f * t) * Math.exp(-t * 6) * 0.26);
  }
  add(0, DUR, (t) => (Math.sin(Math.PI * 2 * 220 * t) + Math.sin(Math.PI * 2 * 277.18 * t) + Math.sin(Math.PI * 2 * 329.63 * t))
    * 0.028 * (0.7 + 0.3 * Math.sin(Math.PI * 2 * 0.25 * t)));
  for (let k = 0; k * BEAT < DUR - 0.6; k++) {
    add(k * BEAT, BEAT * 0.72, (t) => Math.sin(Math.PI * 2 * (440 + 6 * Math.sin(Math.PI * 2 * 5.5 * t)) * t)
      * 0.07 * Math.min(1, t * 12) * Math.min(1, (BEAT * 0.72 - t) * 8));
  }
  return wav(s);
}

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true });
  fs.mkdirSync(DIR, { recursive: true });
  const UD = path.join(os.tmpdir(), 'muonium-e2e-' + PORT);
  if (fs.existsSync(UD)) {
    const link = path.join(UD, 'sources');
    try { if (fs.existsSync(link)) fs.rmSync(link, { recursive: false, force: true }); } catch (e) { out('unlink-sources ' + e.code); }
    try { fs.rmSync(UD, { recursive: true, force: true }); } catch (e) { out('rm-ud ' + e.code); }
  }

  const file = path.join(DIR, 'poly-120.wav');
  fs.writeFileSync(file, poly());

  const app = await openApp(PORT);
  const started = await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const url = window.muonium.mediaUrl(${JSON.stringify(file)});
    const track = { id: 'grid-effect-120', title: 'grid', artist: 'test', path: ${JSON.stringify(file)}, url, duration: ${DUR}, isRemote: false };
    MU.player.load(track, true);
    await wait(900);
    // 节奏画面挂在歌词舞台里，必须先开舞台才看得见
    MU.lyricsView.openStage();
    await wait(500);
    MU.rhythm.enter(true);
    return { playing: MU.player.playing, active: MU.rhythm.active, ctx: MU.player.ctx && MU.player.ctx.state, stage: MU.lyricsView.open };
  })()`);

  // 等离线网格（首次分析）
  const t0 = Date.now();
  const grid = await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 80; i++) {
      if (MU.rhythm._grid) break;
      await wait(250);
    }
    const g = MU.rhythm._grid;
    return g ? { bpm: g.bpm, beats: g.beats.length, confidence: g.confidence, period: 60 / g.bpm } : { timeout: true };
  })()`);
  const analyzeMs = Date.now() - t0;

  // 开始采样（在页面里持续记录落线时刻，外层好在中途截图）
  await app.ev(`(() => {
    MU.rhythm.ripples = [];
    window.__rec = { seen: new Set(), hits: [], start: 0, end: 0, frames: 0, fps: 0, running: true };
    setTimeout(() => {
      window.__rec.start = MU.player.audio.currentTime;
      window.__rec.timer = setInterval(() => {
        for (const r of (MU.rhythm.ripples || [])) {
          const k = r.at.toFixed(3) + '|' + r.lane;
          if (window.__rec.seen.has(k)) continue;
          window.__rec.seen.add(k);
          window.__rec.hits.push({ at: +r.at.toFixed(4), lane: r.lane, level: r.level || 1 });
        }
      }, 40);
      const tick = () => {
        if (!window.__rec.running) return;
        window.__rec.frames++;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, 1800);
    return true;
  })()`);

  await wait(2600);
  await app.shot('grid-a');
  await wait(1500);
  await app.shot('grid-b');
  await wait(1500);
  await app.shot('grid-c');

  const measure = await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(4600);
    const r = window.__rec;
    r.running = false;
    clearInterval(r.timer);
    r.end = MU.player.audio.currentTime;
    return {
      hits: r.hits, start: r.start, end: r.end, frames: r.frames,
      fps: r.frames / Math.max(0.001, r.end - r.start),
      notes: MU.rhythm.notes.length,
      playing: MU.player.playing,
      cursor: MU.rhythm._gridCursor,
      period: MU.rhythm._period,
      grid: !!MU.rhythm._grid,
    };
  })()`);

  // 缓存落盘检查
  await wait(1200);
  let cacheInfo = { exists: false };
  const cachePath = path.join(UD, 'beat-cache.json');
  if (fs.existsSync(cachePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      const rows = Object.values(raw.entries || {});
      cacheInfo = {
        exists: true,
        version: raw.version,
        entries: rows.length,
        beats: rows[0] ? rows[0].beats.length : 0,
        bpm: rows[0] ? +Number(rows[0].bpm).toFixed(2) : 0,
      };
    } catch (e) {
      cacheInfo = { exists: true, error: e.message };
    }
  }

  await app.close();
  fs.rmSync(DIR, { recursive: true, force: true });

  /* ---------- 统计 ---------- */
  const hits = (measure && measure.hits) || [];
  // 同一拍可能多轨同时落线，按时间合并
  const times = [];
  for (const h of hits) {
    if (!times.length || h.at - times[times.length - 1] > 0.04) times.push(h.at);
  }
  const errs = times.map((t) => {
    const m = ((t % BEAT) + BEAT) % BEAT;
    return Math.min(m, BEAT - m);
  }).sort((a, b) => a - b);
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  const onBeat = gaps.filter((g) => Math.abs(g - BEAT) < 0.06).length;
  const median = errs.length ? errs[Math.floor(errs.length / 2)] : 9;
  const p90 = errs.length ? errs[Math.floor(errs.length * 0.9)] : 9;
  const span = measure ? measure.end - measure.start : 0;

  const report = {
    playing: started && started.playing,
    audioCtx: started && started.ctx,
    grid: grid && grid.timeout ? { timeout: true } : grid,
    analyzeMs,
    window: { start: measure && +measure.start.toFixed(2), end: measure && +measure.end.toFixed(2), span: +span.toFixed(2) },
    pulses: times.length,
    perSec: span > 0 ? +(times.length / span).toFixed(2) : 0,
    medianErrMs: +(median * 1000).toFixed(1),
    p90ErrMs: +(p90 * 1000).toFixed(1),
    gapOnBeat: onBeat,
    gapTotal: gaps.length,
    gaps: gaps.map((g) => +g.toFixed(3)),
    times: times.map((t) => +t.toFixed(3)),
    levels: hits.reduce((m, h) => { m[h.level] = (m[h.level] || 0) + 1; return m; }, {}),
    lanes: [...new Set(hits.map((h) => h.lane))].sort(),
    fps: measure && +measure.fps.toFixed(1),
    notesInFlight: measure && measure.notes,
    period: measure && +measure.period.toFixed(4),
    cache: cacheInfo,
  };
  out(JSON.stringify(report));

  const ok =
    report.playing &&
    !report.grid.timeout &&
    Math.abs(report.grid.bpm - BPM) <= 2.5 &&
    report.grid.beats >= 60 &&
    report.pulses >= 12 &&
    report.medianErrMs <= 60 &&
    report.gapOnBeat >= report.gapTotal * 0.9 &&
    report.perSec >= 1.6 && report.perSec <= 2.4 &&
    Math.abs(report.period - BEAT) <= 0.02 &&
    report.cache.exists && report.cache.beats >= 60;
  out(ok ? 'PASS' : 'FAIL');
  process.exit(ok ? 0 : 1);
})().catch((e) => {
  out('FAILED ' + (e && e.message));
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch {}
  process.exit(1);
});
