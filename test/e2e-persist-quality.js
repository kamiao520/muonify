/* 音质/速度要能记住：设一次 → 关窗 → 重开还在 */
'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

async function open(port) {
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=' + port], { cwd: ROOT, stdio: 'ignore', env });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
      page = list.find((t) => t.type === 'page');
      if (page) break;
    } catch {}
    await wait(500);
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pend = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  };
  const ev = (expr) => new Promise((res) => {
    const id = ++seq;
    pend.set(id, (m) => res(m && m.result && m.result.result ? m.result.result.value : null));
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  });
  return { proc, ev };
}

(async () => {
  const a = await open(9239);
  await wait(6000);
  out('写入', JSON.stringify(await a.ev(`(() => {
    MU.sources.setQuality('kugou', 'flac');
    MU.player.setRate(1.25);
    return { q: MU.state.qualityBySource.kugou, rate: MU.state.rate };
  })()`)));
  await a.ev('window.close()');
  await wait(2500);
  try { a.proc.kill(); } catch {}

  const b = await open(9240);
  await wait(6000);
  out('重开', JSON.stringify(await b.ev(`({
    q: MU.state.qualityBySource.kugou || '',
    rate: MU.state.rate,
    btn: (document.querySelector('#pb-speed') || {}).textContent || '',
  })`)));
  await b.ev('window.close()');
  await wait(1200);
  try { b.proc.kill(); } catch {}
  process.exit(0);
})().catch((e) => {
  out('FAILED', e && e.message);
  process.exit(1);
});
