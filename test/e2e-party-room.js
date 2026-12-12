/* 进一个真实公开房间（广场第一个），验证房间卡、成员、当前曲、聊天、跟播，
   然后立刻退出。只在公开房里待十几秒，不发消息。
   用法：node test/e2e-party-room.js → 截图 _shots/diag-party-room.png */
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

const UD = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'Temp', 'muonium-party-room-test');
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
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9246', '--user-data-dir=' + UD], {
    cwd: ROOT,
    stdio: 'ignore',
    env: spawnEnv,
  });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9246/json')).json();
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
      ws.send(
        JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })
      );
    });
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r && r.data) fs.writeFileSync(path.join(SHOTS, 'diag-' + name + '.png'), Buffer.from(r.data, 'base64'));
  };

  await wait(7000);
  await send('Page.enable');

  out(
    '进公开房',
    JSON.stringify(
      await ev(`(async () => {
    document.querySelector('.rail__item[data-view="party"]').click();
    await new Promise(r => setTimeout(r, 3000));
    const btn = [...document.querySelectorAll('.party-room .btn')][0];
    if (!btn) return { err: '广场没房间' };
    btn.click();
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 300));
      if (document.querySelector('.party-chat')) break;
    }
    await new Promise(r => setTimeout(r, 3500));
    return {
      title: (document.querySelector('.party-card__title') || {}).textContent,
      sub: (document.querySelector('.party-card__head .party-room__sub') || {}).textContent,
      members: [...document.querySelectorAll('.party-person__name')].map(n => n.textContent).slice(0, 6),
      hosts: document.querySelectorAll('.party-person.is-host').length,
      nowTitle: (document.querySelector('.party-now__title') || {}).textContent,
      nowArtist: (document.querySelector('.party-now__artist') || {}).textContent,
      live: !!document.querySelector('.party-live'),
      chatLines: document.querySelectorAll('.party-chat__line').length,
      playing: MU.player.playing,
      track: MU.player.current && MU.player.current.title,
      pos: Math.round(MU.player.audio.currentTime || 0),
    };
  })()`)
    )
  );
  await shot('party-room');

  out(
    '跟播 6 秒后',
    JSON.stringify(
      await ev(`(async () => {
    await new Promise(r => setTimeout(r, 6000));
    return { track: MU.player.current && MU.player.current.title, pos: Math.round(MU.player.audio.currentTime || 0), playing: MU.player.playing };
  })()`)
    )
  );

  out(
    '离开房间',
    JSON.stringify(
      await ev(`(async () => {
    const btn = [...document.querySelectorAll('.party-panel .btn')].find(b => /离开房间|解散房间/.test(b.textContent));
    if (!btn) return { err: '没找到离开按钮' };
    btn.click();
    await new Promise(r => setTimeout(r, 2500));
    return { backToEntry: !!document.querySelector('.party-room'), hasChat: !!document.querySelector('.party-chat'), playing: MU.player.playing };
  })()`)
    )
  );

  out('进程结束', 'ok');
  try {
    proc.kill();
  } catch {}
  await wait(400);
  process.exit(0);
})();
