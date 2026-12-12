/* 在线歌单页验证：装了几家只登一家时，登了的那家要正常出歌单，
   不能因为其他音源没登录就整页变成「还没有登录音源账号」。 */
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
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9225'], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9225/json')).json();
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
    const list = await MU.sources.playlists();
    return {
      total: list.length,
      ok: list.filter(p => p && !p.error && p.id).length,
      failed: list.filter(p => p && p.error).map(p => p.sourceId + ':' + String(p.error).slice(0, 20)),
    };
  })()`)));

  // 点侧栏的「在线歌单」
  out('点击导航', JSON.stringify(await ev(`(() => {
    const label = [...document.querySelectorAll('*')].find(n => !n.children.length && n.textContent.trim() === '在线歌单');
    if (!label) return { found: false };
    let t = label;
    while (t && t !== document.body && t.tagName !== 'BUTTON' && t.tagName !== 'A') t = t.parentElement;
    (t || label).click();
    return { found: true, tag: (t || label).tagName };
  })()`)));

  await wait(2500);
  out('页面', JSON.stringify(await ev(`(() => {
    const sub = document.querySelector('.view__sub');
    const cards = document.querySelectorAll('.pl-grid .pl-card, .pl-grid > *');
    return {
      sub: sub ? sub.textContent : null,
      cards: cards.length,
      emptyText: (document.querySelector('.pl-grid .empty, .pl-grid') || {}).textContent?.slice(0, 60) || '',
    };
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
