/* 首页 hero 播放按钮的状态同步验证：
   初始应显示「继续播放」→ 播放后变「暂停」+ pause 图标 → 暂停后变回。 */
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
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9224'], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });

  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9224/json')).json();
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
      ws.send(
        JSON.stringify({
          id,
          method: 'Runtime.evaluate',
          params: { expression: expr, awaitPromise: true, returnByValue: true },
        }),
      );
    });

  await wait(5000);

  const probe = `(() => {
    const btn = document.querySelector('.hero__play');
    if (!btn) return { btn: false };
    return {
      label: (btn.querySelector('span') || {}).textContent,
      isPlayingClass: btn.classList.contains('is-playing'),
      pauseIconShown: getComputedStyle(btn.querySelector('.ic--pause')).display,
      playIconShown: getComputedStyle(btn.querySelector('.ic--play')).display,
      playerPlaying: !!MU.player.playing,
    };
  })()`;

  out('初始', JSON.stringify(await ev(probe)));

  await ev('MU.player.play()');
  await wait(2000);
  out('播放中', JSON.stringify(await ev(probe)));

  await ev('MU.player.pause()');
  await wait(1200);
  out('暂停后', JSON.stringify(await ev(probe)));

  await ev('window.close()');
  await wait(2000);
  try {
    proc.kill();
  } catch {}
  process.exit(0);
})().catch((e) => {
  out('FAILED', e && e.message);
  process.exit(1);
});
