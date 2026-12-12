/* 设置页的存储块：能看到体积、点一次能清掉、清完数字要变。
   用法：node test/e2e-cache.js  → 截图 _shots/diag-cache.png / diag-cache-after.png */
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const SHOTS = path.join(ROOT, '_shots');
const spawnEnv = Object.assign({}, process.env);
delete spawnEnv.ELECTRON_RUN_AS_NODE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

/* 用户可能正开着 Muonify（单实例锁），测试用独立 userData：
   状态文件拷过来，插件目录 junction 过去。 */
const UD = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'Temp', 'muonium-cache-ui-test');
const realDir = path.join(process.env.APPDATA, 'Muonify');
fs.mkdirSync(UD, { recursive: true });
try {
  fs.copyFileSync(path.join(realDir, 'muonium-state.json'), path.join(UD, 'muonium-state.json'));
} catch {}
try {
  const linkPath = path.join(UD, 'sources');
  if (!fs.existsSync(linkPath)) fs.symlinkSync(path.join(realDir, 'sources'), linkPath, 'junction');
} catch {}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9241', '--user-data-dir=' + UD], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9241/json')).json();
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
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let seq = 0;
  const pend = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) {
      pend.get(m.id)(m);
      pend.delete(m.id);
    }
  };
  const send = (method, params) =>
    new Promise((res) => {
      const id = ++seq;
      pend.set(id, (m) => res(m && m.result));
      ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  const ev = (expr) =>
    new Promise((res) => {
      const id = ++seq;
      pend.set(id, (m) => res(m && m.result && m.result.result ? m.result.result.value : null));
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
    });
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r && r.data) fs.writeFileSync(path.join(SHOTS, 'diag-' + name + '.png'), Buffer.from(r.data, 'base64'));
  };

  await wait(7000);
  await send('Page.enable');

  out('接口', JSON.stringify(await ev(`(async () => {
    const r = await muonium.cache.info();
    return { ok: r.ok, total: r.total, groups: (r.groups || []).map(g => g.label + '=' + g.bytes), kept: (r.kept || []).map(k => k.label + '=' + k.bytes) };
  })()`)));

  // 先播一首，让「音乐缓存」有数字
  out('播放', JSON.stringify(await ev(`(async () => {
    const list = await MU.sources.search('周杰伦');
    MU.sources.play(list[0], list);
    await new Promise(r => setTimeout(r, 16000));
    const j = await muonium.cache.info();
    const g = (j.groups || []).find(x => x.key === 'media');
    return { title: list[0].title, media: g && g.bytes };
  })()`)));

  out('打开设置', JSON.stringify(await ev(`(async () => {
    document.querySelector('#btn-settings').click();
    await new Promise(r => setTimeout(r, 1500));
    const box = document.querySelector('.cache-box');
    return {
      box: !!box,
      total: (document.querySelector('.cache-total') || {}).textContent,
      lines: [...document.querySelectorAll('.cache-line')].map(l => l.textContent),
      keep: (document.querySelector('.cache-keep') || {}).textContent,
      sub: (document.querySelector('.cache-head small') || {}).textContent,
      disabled: (document.querySelector('.cache-clear') || {}).disabled,
    };
  })()`)));
  await shot('cache');

  out('点击清理', JSON.stringify(await ev(`(async () => {
    const btn = document.querySelector('.cache-clear');
    const before = document.querySelector('.cache-total').textContent;
    btn.click();
    // 锁住的缓存文件要重试，别用固定等待：等按钮回到「清除缓存」
    for (let i = 0; i < 100; i++) {
      await new Promise(r => setTimeout(r, 200));
      if (btn.textContent === '清除缓存') break;
    }
    return {
      before,
      after: document.querySelector('.cache-total').textContent,
      meta: (document.querySelector('.cache-meta') || {}).textContent,
      lines: [...document.querySelectorAll('.cache-line')].map(l => l.textContent),
      disabled: btn.disabled,
    };
  })()`)));
  await shot('cache-after');

  out('清理后接口', JSON.stringify(await ev(`(async () => {
    const r = await muonium.cache.info();
    return { total: r.total, groups: (r.groups || []).map(g => g.label + '=' + g.bytes), kept: (r.kept || []).map(k => k.label + '=' + k.bytes) };
  })()`)));

  // 清理不能把正在放的歌打断：起一首在线歌，清完还在播
  out('清理不影响播放', JSON.stringify(await ev(`(async () => {
    const list = await MU.sources.search('周杰伦');
    if (!list.length) return { skip: '没搜到歌' };
    MU.sources.play(list[0], list);
    await new Promise(r => setTimeout(r, 6000));
    const before = MU.player.audio.currentTime;
    await muonium.cache.clear();
    await new Promise(r => setTimeout(r, 2500));
    return { before: Math.round(before), after: Math.round(MU.player.audio.currentTime), playing: !MU.player.audio.paused };
  })()`)));

  proc.kill();
  process.exit(0);
})();
