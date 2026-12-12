/* 在线歌曲要真的落盘：播一首 → 等它下完 → 缓存体积变大 → 再播一次能从本地秒开
   用法：node test/e2e-media-cache.js */
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

/* 用户可能正开着 Muonify（单实例锁会让我这个进程直接退出），
   所以测试用一份独立的 userData：状态文件拷过来，插件目录用 junction 挂过去。 */
const UD = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'Temp', 'muonium-cache-test');
const realDir = path.join(process.env.APPDATA, 'Muonify');
fs.mkdirSync(UD, { recursive: true });
try {
  fs.copyFileSync(path.join(realDir, 'muonium-state.json'), path.join(UD, 'muonium-state.json'));
} catch {}
const linkPath = path.join(UD, 'sources');
try {
  if (!fs.existsSync(linkPath)) fs.symlinkSync(path.join(realDir, 'sources'), linkPath, 'junction');
} catch {}

(async () => {
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9247', '--user-data-dir=' + UD], { cwd: ROOT, stdio: 'ignore', env });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9247/json')).json();
      page = list.find((t) => t.type === 'page');
      if (page) break;
    } catch {}
    await wait(500);
  }
  if (!page) {
    out('连不上 CDP');
    proc.kill();
    process.exit(1);
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const ev = (expr) => new Promise((res) => {
    const id = ++seq;
    pend.set(id, (m) => res(m && m.result && m.result.result ? m.result.result.value : null));
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  });

  await wait(7000);

  out('起始', JSON.stringify(await ev(`(async () => {
    const r = await muonium.cache.info();
    const g = (r.groups || []).find(x => x.key === 'media');
    return { total: r.total, media: g && g.bytes, count: g && g.note };
  })()`)));

  // 播一首 320K 的歌，等它整体下完
  out('播放', JSON.stringify(await ev(`(async () => {
    const list = await MU.sources.search('周杰伦');
    const pick = list.find(x => x.title && x.title.length > 0) || list[0];
    MU.sources.play(pick, list);
    await new Promise(r => setTimeout(r, 3000));
    return { title: pick.title, playing: !MU.player.audio.paused, dur: Math.round(MU.player.audio.duration || 0) };
  })()`)));

  let found = null;
  for (let i = 0; i < 14; i++) {
    await wait(3000);
    const r = await ev(`(async () => {
      const j = await muonium.cache.info();
      const g = (j.groups || []).find(x => x.key === 'media');
      return { bytes: g ? g.bytes : 0, note: g ? g.note : '', t: Math.round(MU.player.audio.currentTime || 0) };
    })()`);
    if (r && r.bytes > 0) {
      found = r;
      break;
    }
  }
  out('落盘', JSON.stringify(found || { bytes: 0 }));

  out('目录', JSON.stringify((() => {
    const dir = path.join(UD, 'media-cache');
    try {
      const files = fs.readdirSync(dir).map((n) => ({ n: n.slice(0, 12), kb: Math.round(fs.statSync(path.join(dir, n)).size / 1024) }));
      return { dir: 'media-cache', files: files.slice(0, 5), n: files.length };
    } catch (e) {
      return { dir: 'media-cache', err: String(e.message) };
    }
  })()));

  // 再播一次：这次应该走本地缓存，很快 start
  out('重播', JSON.stringify(await ev(`(async () => {
    window.__rep = MU.player.current;
    MU.player.audio.pause();
    await new Promise(r => setTimeout(r, 300));
    const t0 = performance.now();
    MU.player.load(window.__rep, true, 0);
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 100));
      if (MU.player.audio.currentTime > 0.6) break;
    }
    const j = await muonium.cache.info();
    const g = (j.groups || []).find(x => x.key === 'media');
    return { ms: Math.round(performance.now() - t0), t: Number(MU.player.audio.currentTime.toFixed(1)), playing: !MU.player.audio.paused, media: g && g.bytes, hits: g && g.hits };
  })()`)));

  // 从缓存中段 seek 也要能播（验证 Range 分支）
  out('seek', JSON.stringify(await ev(`(async () => {
    MU.player.audio.currentTime = 120;
    await new Promise(r => setTimeout(r, 2500));
    return { t: Math.round(MU.player.audio.currentTime), playing: !MU.player.audio.paused };
  })()`)));

  // 清缓存要把音乐缓存一起清掉
  out('清理', JSON.stringify(await ev(`(async () => {
    const before = await muonium.cache.info();
    const r = await muonium.cache.clear();
    const after = await muonium.cache.info();
    const g = (after.groups || []).find(x => x.key === 'media');
    return { freed: r.freed, beforeTotal: r.beforeTotal, mediaAfter: g && g.bytes, totalAfter: after.total, stillPlaying: !MU.player.audio.paused };
  })()`)));

  proc.kill();
  process.exit(0);
})();
