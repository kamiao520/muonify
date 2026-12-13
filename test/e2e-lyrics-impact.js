/* 瀑布打击轨道端到端：拍点落粒子、命中当前行、切版式/关歌词停循环。
   跑法：ELECTRON_RUN_AS_NODE=1 electron --experimental-websocket test/e2e-lyrics-impact.js */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openApp, wait, out } = require('./rhythm-common');

const PORT = 9264;
const SR = 44100;
const DUR = 20;
const DIR = path.join(os.tmpdir(), 'muonium-lyrics-impact-' + PORT);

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
    b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / SR) * 8000), 44 + i * 2);
  }
  return b;
}

(async () => {
  fs.rmSync(DIR, { recursive: true, force: true });
  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, 'impact.wav');
  fs.writeFileSync(file, wav());

  const app = await openApp(PORT);

  const r = await app.ev(`(async () => {
    try {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const url = window.muonium.mediaUrl(${JSON.stringify(file)});
    const track = { id: 'cascade-e2e', title: 'Cascade', artist: 'T', path: ${JSON.stringify(file)}, url, duration: ${DUR}, isRemote: false };
    MU.player.load(track, true);
    await wait(800);

    const L = MU.lyricsView;
    const FX = MU.lyricsFx;
    L.setStyle('cascade');
    L.openStage();
    L.setDoc([
      '[00:00.00]第一句 穿过人海',
      '[00:04.00]第二句 风把云吹成线',
      '[00:08.00]第三句 雨停之后',
      '[00:12.00]第四句 我才听见',
      '[00:16.00]第五句 你留在昨天'
    ].join('\\n'));
    await wait(400);

    // 注入确定性节拍网格
    const inject = () => {
      FX._gridToken++;
      const now = MU.player.audio.currentTime;
      const beats = [];
      for (let b = now + 0.1; b < now + 6; b += 0.5) beats.push(b);
      FX._grid = { bpm: 120, beats };
      FX._resetCursor(now);
    };
    inject();
    FX.hits = 0;
    FX.spawned = 0;

    // 采样 1.2 秒，抓命中瞬间的竖条变量
    let maxHit = 0;
    for (let i = 0; i < 24; i++) {
      await wait(50);
      const line = document.querySelector('.lyr-line[data-state="current"]');
      const v = line ? parseFloat(line.style.getPropertyValue('--cascade-hit')) || 0 : 0;
      if (v > maxHit) maxHit = v;
    }
    const hits = FX.hits;
    const spawned = FX.spawned;
    const sideSpawned = FX.sideSpawned;
    const frames = FX.stats.frames;
    const degraded = FX.degraded;

    // 切回经典：循环必须停
    L.setStyle('classic');
    await wait(250);
    const rafAfterClassic = !!FX._raf;

    // 切回瀑布：重新跑起来
    L.setStyle('cascade');
    await wait(350);
    const rafAfterCascade = !!FX._raf;

    // 关歌词：循环停
    L.close();
    await wait(250);
    const rafAfterClose = !!FX._raf;

    // reduceMotion：仍然计数命中，但只保留亮度脉冲，不写宽度
    MU.state.reduceMotion = true;
    L.openStage();
    L.setStyle('cascade');
    await wait(350);
    inject();
    FX.hits = 0;
    let reduceHit = 0;
    let reduceGlow = 0;
    for (let i = 0; i < 24; i++) {
      await wait(50);
      const line = document.querySelector('.lyr-line[data-state="current"]');
      if (!line) continue;
      const h = parseFloat(line.style.getPropertyValue('--cascade-hit')) || 0;
      const g = parseFloat(line.style.getPropertyValue('--cascade-glow')) || 0;
      if (h > reduceHit) reduceHit = h;
      if (g > reduceGlow) reduceGlow = g;
    }
    const reduceHits = FX.hits;
    const reduceFlag = FX._reduce;
    MU.state.reduceMotion = false;

    // 拖动进度：在飞粒子清空
    await wait(200);
    inject();
    await wait(300);
    MU.player.audio.currentTime = Math.min(${DUR} - 1, MU.player.audio.currentTime + 8);
    await wait(250);
    const afterSeek = FX._particles.length;

    L.close();
    return {
      hits,
      spawned,
      sideSpawned,
      frames,
      degraded,
      maxHit,
      rafAfterClassic,
      rafAfterCascade,
      rafAfterClose,
      reduceHits,
      reduceFlag,
      reduceHit,
      reduceGlow,
      afterSeek,
      canvas: !!document.querySelector('#lyr-fx canvas')
    };
    } catch (e) {
      return { err: String(e && e.message), stack: String(e && e.stack).slice(0, 600) };
    }
  })()`);

  out(JSON.stringify(r));
  await app.close();
  fs.rmSync(DIR, { recursive: true, force: true });

  const pass =
    r && r.canvas && r.spawned >= 2 && r.hits >= 2 && r.maxHit > 0 &&
    r.sideSpawned > 0 && r.frames > 10 && !r.degraded &&
    !r.rafAfterClassic && r.rafAfterCascade && !r.rafAfterClose &&
    r.reduceFlag && r.reduceHits > 0 && r.reduceHit === 0 && r.reduceGlow > 0 &&
    r.afterSeek <= 2;
  out(pass ? 'PASS' : 'FAIL');
  process.exit(pass ? 0 : 1);
})().catch((e) => {
  out('FAILED ' + (e && e.message));
  fs.rmSync(DIR, { recursive: true, force: true });
  process.exit(1);
});
