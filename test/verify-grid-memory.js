/* 节奏模式内存测量：播放 → 进入节奏（离线解码峰值）→ 网格生效 → 退出 → 二次进入走缓存。
   进程 workingSet 由后台 PowerShell 采样（同 exe、启动时间晚于本次测试的进程），
   避免把测试脚本自己算进去。跑法：
   electron --experimental-websocket test/verify-grid-memory.js */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { openApp, wait, out, ROOT } = require('./rhythm-common');

const PORT = 9252;
const DIR = path.join(os.tmpdir(), 'muonium-grid-mem-' + PORT);
const SR = 44100;
const DUR = Number(process.env.GRID_MEM_DUR) || 180;   // 秒；真实歌曲一般 200–260
const CH = Number(process.env.GRID_MEM_CH) || 1;       // 声道数；立体声解码内存翻倍
const BPM = 120;
const BEAT = 60 / BPM;

let seed = 20261212;
function rnd() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}

function wav(samples, ch) {
  const frames = samples.length;
  const n = frames * ch;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(ch, 22);
  b.writeUInt32LE(SR, 24);
  b.writeUInt32LE(SR * 2 * ch, 28);
  b.writeUInt16LE(2 * ch, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < frames; i++) {
    const v = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
    for (let c = 0; c < ch; c++) b.writeInt16LE(v, 44 + (i * ch + c) * 2);
  }
  return b;
}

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
  for (let k = 0; k * BEAT < DUR - 0.6; k++) {
    add(k * BEAT, BEAT * 0.72, (t) => Math.sin(Math.PI * 2 * (440 + 6 * Math.sin(Math.PI * 2 * 5.5 * t)) * t)
      * 0.07 * Math.min(1, t * 12) * Math.min(1, (BEAT * 0.72 - t) * 8));
  }
  return wav(s, CH);
}

/* 后台采样器：同一个 electron.exe、启动时间晚于 sinceTicks 的进程，累加 workingSet */
function startSampler(exe, sinceTicks, csv, stopFlag) {
  const ps1 = path.join(DIR, 'sample.ps1');
  // PowerShell 5 读没有 BOM 的 UTF-8 会把中文路径读坏，必须带 BOM
  fs.writeFileSync(ps1, '\uFEFF' + `
$ErrorActionPreference = 'SilentlyContinue'
$exe = '${exe.replace(/'/g, "''")}'
$since = [long]${sinceTicks}
$csv = '${csv.replace(/'/g, "''")}'
$stop = '${stopFlag.replace(/'/g, "''")}'
while (-not (Test-Path $stop)) {
  $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $sum = 0
  $n = 0
  $parts = @()
  foreach ($p in (Get-Process -Name electron -ErrorAction SilentlyContinue)) {
    try {
      if ($p.Path -ne $exe) { continue }
      if ($p.StartTime.ToUniversalTime().Ticks -lt $since) { continue }
      $sum += $p.WorkingSet64
      $n++
      $parts += ([string]$p.Id + ':' + [string][math]::Round($p.WorkingSet64/1MB))
    } catch {}
  }
  try { [IO.File]::AppendAllText($csv, "$t,$([math]::Round($sum/1MB,1)),$n,$($parts -join '|')" + [Environment]::NewLine) } catch {}
  Start-Sleep -Milliseconds 150
}
`, 'utf8');
  const proc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { stdio: 'ignore', windowsHide: true });
  return proc;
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

  const file = path.join(DIR, 'poly-120-180s.wav');
  fs.writeFileSync(file, poly());

  const exe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const since = Date.now() - 500;
  // .NET Ticks 起点是 0001-01-01，需要加上 1970 之前的偏移，否则过滤条件永远成立
  const sinceTicks = (since + 62135596800000) * 10000;
  const csv = path.join(DIR, 'mem.csv');
  const stopFlag = path.join(DIR, 'stop.flag');
  fs.writeFileSync(csv, '');
  const sampler = startSampler(exe, sinceTicks, csv, stopFlag);

  const app = await openApp(PORT);
  const marks = [];
  const mark = (label) => marks.push({ label, t: Date.now() });

  // 1) 空闲
  mark('idle');
  await wait(3000);
  mark('idle-end');

  // 2) 起播（未进节奏）
  mark('play');
  await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const url = window.muonium.mediaUrl(${JSON.stringify(file)});
    const track = { id: 'grid-mem-120', title: 'grid', artist: 'test', path: ${JSON.stringify(file)}, url, duration: ${DUR}, isRemote: false };
    MU.player.load(track, true);
    await wait(800);
    return MU.player.playing;
  })()`);
  await wait(3000);
  mark('play-end');

  // 3) 进入节奏：离线解码 + 分析
  mark('enter');
  await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    MU.lyricsView.openStage();
    await wait(300);
    MU.rhythm.enter(true);
    return true;
  })()`);
  const grid = await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 120; i++) {
      if (MU.rhythm._grid) break;
      await wait(200);
    }
    const g = MU.rhythm._grid;
    return g ? { bpm: g.bpm, beats: g.beats.length } : { timeout: true };
  })()`);
  mark('grid-on');
  await wait(1500);
  mark('grid-steady-start');

  // 4) 网格生效后稳定 4 秒
  await wait(4000);
  mark('grid-steady-end');

  // 5) 退出节奏
  await app.ev('MU.rhythm.exit(), true');
  await wait(3000);
  mark('exit-end');

  // 6) 二次进入（只读缓存，不应再解码整曲）
  mark('reenter');
  await app.ev(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    MU.rhythm.enter(true);
    await wait(50);
    return !!MU.rhythm._grid;
  })()`);
  await wait(2500);
  mark('reenter-end');

  const afterExit = await app.ev('({ playing: MU.player.playing, t: MU.player.audio.currentTime })');
  await app.close();

  // 停采样、读数据
  fs.writeFileSync(stopFlag, '1');
  await wait(500);
  try { sampler.kill(); } catch {}
  const rows = fs.readFileSync(csv, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((l) => {
    const [t, mb, n, parts] = l.split(',');
    const procs = (parts || '').split('|').filter(Boolean).map((s) => {
      const [pid, m] = s.split(':');
      return { pid: Number(pid), mb: Number(m) };
    });
    return { t: Number(t), mb: Number(mb), n: Number(n), procs };
  });
  fs.rmSync(DIR, { recursive: true, force: true });

  const range = (a, b) => rows.filter((r) => r.t >= a && r.t <= b);
  const stat = (a, b) => {
    const rs = range(a, b);
    if (!rs.length) return { n: 0, avg: 0, max: 0 };
    const sum = rs.reduce((s, r) => s + r.mb, 0);
    return {
      n: rs.length,
      avg: +(sum / rs.length).toFixed(1),
      max: +Math.max(...rs.map((r) => r.mb)).toFixed(1),
      procs: Math.max(...rs.map((r) => r.n)),
    };
  };
  const at = (label) => (marks.find((m) => m.label === label) || {}).t || 0;

  // 各进程在某个区间里的峰值，用来判断涨的是渲染进程还是 GPU
  const peakParts = (a, b) => {
    const rs = range(a, b);
    const map = new Map();
    for (const r of rs) for (const p of r.procs) map.set(p.pid, Math.max(map.get(p.pid) || 0, p.mb));
    return [...map.entries()].sort((x, y) => y[1] - x[1]).map(([pid, mb]) => `${pid}:${mb}`);
  };
  const midParts = (a, b) => {
    const rs = range(a, b).slice().sort((x, y) => x.mb - y.mb);
    const r = rs[Math.floor(rs.length / 2)];
    return r ? r.procs.slice().sort((x, y) => y.mb - x.mb).map((p) => `${p.pid}:${p.mb}`) : [];
  };

  const idle = stat(at('idle') + 400, at('idle-end'));
  const play = stat(at('play') + 800, at('play-end'));
  const enterAll = stat(at('enter'), at('grid-on'));
  const steady = stat(at('grid-steady-start'), at('grid-steady-end'));
  const exited = stat(at('exit-end') - 1500, at('exit-end'));
  const reenter = stat(at('reenter'), at('reenter-end'));
  const analyzeMs = at('grid-on') - at('enter');

  const report = {
    grid: grid && grid.timeout ? { timeout: true } : grid,
    analyzeMs,
    samples: rows.length,
    idle, play, enterPeak: enterAll, steady, exited, reenter,
    idleParts: midParts(at('idle') + 400, at('idle-end')),
    playParts: midParts(at('play') + 800, at('play-end')),
    enterPeakParts: peakParts(at('enter'), at('grid-on')),
    steadyParts: midParts(at('grid-steady-start'), at('grid-steady-end')),
    deltaEnterPeak: +(enterAll.max - play.avg).toFixed(1),
    deltaSteady: +(steady.avg - play.avg).toFixed(1),
    deltaExit: +(exited.avg - play.avg).toFixed(1),
    deltaReenterPeak: +(reenter.max - steady.avg).toFixed(1),
    afterExit,
  };
  out(JSON.stringify(report));

  // 峰值预算：4 分钟立体声 WAV（42MB 文件）实测约 +233MB，压缩音源会低一截，
  // 这里按最坏情况留到 260，超过说明解码路径又变胖了
  const ok =
    !report.grid.timeout &&
    Math.abs(report.grid.bpm - BPM) <= 2.5 &&
    report.samples > 40 &&
    report.deltaEnterPeak <= 260 &&
    report.deltaSteady <= 80 &&
    report.deltaReenterPeak <= 25 &&
    report.deltaExit <= 80;
  out(ok ? 'PASS' : 'FAIL');
  process.exit(ok ? 0 : 1);
})().catch((e) => {
  out('FAILED ' + (e && e.message));
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch {}
  process.exit(1);
});
