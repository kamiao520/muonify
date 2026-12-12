/* 首页「在线发现」验证：数据层拿到榜单/每日推荐/热搜，首页出现三个区块，
   榜单卡片能点进详情（rank:<id> 虚拟歌单）。 */
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const spawnEnv = Object.assign({}, process.env);
delete spawnEnv.ELECTRON_RUN_AS_NODE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

(async () => {
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9226'], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9226/json')).json();
      page = list.find((t) => t.type === 'page');
      if (page) break;
    } catch {}
    await wait(500);
  }
  if (!page) {
    out('连不上 CDP');
    proc.kill();
    return;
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
  const ev = (expr) =>
    new Promise((res) => {
      const id = ++seq;
      pend.set(id, (m) => res(m && m.result && m.result.result ? m.result.result.value : null));
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
    });

  await wait(6000);

  out('数据层', JSON.stringify(await ev(`(async () => {
    const r = await MU.sources.discovery();
    return {
      ok: r.ok, source: r.sourceName,
      ranks: (r.ranks || []).length,
      daily: (r.daily || []).length,
      hot: (r.hot || []).length,
      firstRank: (r.ranks || [])[0] && r.ranks[0].name,
      firstDaily: (r.daily || [])[0] && r.daily[0].title,
      hotSample: (r.hot || []).slice(0, 3),
    };
  })()`)));

  out('首页区块', JSON.stringify(await ev(`(async () => {
    MU.bus.emit('ui:navigate', 'home');
    await new Promise(r => setTimeout(r, 3500));
    const titles = [...document.querySelectorAll('.section__title')].map(n => n.textContent);
    const hot = document.querySelectorAll('.hotword').length;
    return { titles, hotwords: hot, cards: document.querySelectorAll('.shelf .card').length };
  })()`)));

  out('榜单取曲目', JSON.stringify(await ev(`(async () => {
    const r = await MU.sources.discovery();
    const rk = (r.ranks || [])[0];
    if (!rk) return { skip: true };
    const list = await MU.sources.playlistTracks(r.sourceId, 'rank:' + rk.id, 1);
    return { rank: rk.name, tracks: list.length, first: list[0] && list[0].title };
  })()`)));

  await ev('window.close()');
  await wait(1500);
  try {
    proc.kill();
  } catch {}
  process.exit(0);
})().catch((e) => {
  out('FAILED', e && e.message);
  process.exit(1);
});
