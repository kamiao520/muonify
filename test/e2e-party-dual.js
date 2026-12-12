/* 一起听（biz=1012 双人房）界面全流程：建房 → 房间卡 → 离开。
   用法：node test/e2e-party-dual.js → 截图 _shots/diag-party-dual.png */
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

const UD = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'Temp', 'muonium-party-dual-test');
const realDir = path.join(process.env.APPDATA, 'Muonify');
fs.mkdirSync(UD, { recursive: true });
try { fs.copyFileSync(path.join(realDir, 'muonium-state.json'), path.join(UD, 'muonium-state.json')); } catch {}
try { const l = path.join(UD, 'sources'); if (!fs.existsSync(l)) fs.symlinkSync(path.join(realDir, 'sources'), l, 'junction'); } catch {}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9247', '--user-data-dir=' + UD], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try { const l = await (await fetch('http://127.0.0.1:9247/json')).json(); page = l.find((t) => t.type === 'page'); if (page) break; } catch {}
    await wait(500);
  }
  if (!page) { out('连不上 CDP'); proc.kill(); process.exit(1); }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params) => new Promise((res) => { const id = ++seq; pend.set(id, (m) => res(m && m.result)); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  const ev = (expr) => new Promise((res) => { const id = ++seq; pend.set(id, (m) => res(m && m.result && m.result.result ? m.result.result.value : null)); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); });
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r && r.data) fs.writeFileSync(path.join(SHOTS, 'diag-' + name + '.png'), Buffer.from(r.data, 'base64')); };

  await wait(7000);
  await send('Page.enable');

  // 先放一首，让房间一建好就有歌
  out('准备播放', JSON.stringify(await ev(`(async () => {
    const list = await MU.sources.search('周杰伦 晴天');
    if (!list.length) return { skip: '没搜到' };
    MU.sources.play(list[0], list);
    await new Promise(r => setTimeout(r, 5000));
    return { title: MU.player.current && MU.player.current.title, playing: MU.player.playing };
  })()`)));

  out('建房', JSON.stringify(await ev(`(async () => {
    document.querySelector('.rail__item[data-view="party"]').click();
    await new Promise(r => setTimeout(r, 2500));
    const btn = [...document.querySelectorAll('.party-panel .btn')].find(b => /开一个房间/.test(b.textContent));
    if (!btn) return { err: '没有建房按钮' };
    btn.click();
    for (let i = 0; i < 80; i++) {
      await new Promise(r => setTimeout(r, 300));
      if (document.querySelector('.party-chat') || document.querySelector('.party-error')) break;
    }
    await new Promise(r => setTimeout(r, 2000));
    const state = MU.kgParty.snapshot();
    return {
      error: (document.querySelector('.party-error') || {}).textContent,
      roomName: (document.querySelector('.party-card__title') || {}).textContent,
      sub: (document.querySelector('.party-card__head .party-room__sub') || {}).textContent,
      nowTitle: (document.querySelector('.party-now__title') || {}).textContent,
      nowArtist: (document.querySelector('.party-now__artist') || {}).textContent,
      live: !!document.querySelector('.party-live'),
      invite: state.invite,
      role: state.role,
      roomId: state.roomId,
    };
  })()`)));
  await shot('party-dual');

  out('房间状态', JSON.stringify(await ev(`(async () => {
    const r = await muonium.kgParty.state();
    return r && r.state ? { hash: r.state.hash, progress: r.state.progress, playing: r.state.playing, title: r.state.title, listVersion: r.state.listVersion } : r;
  })()`)));

  out('离开', JSON.stringify(await ev(`(async () => {
    const btn = [...document.querySelectorAll('.party-panel .btn')].find(b => /离开房间|解散房间/.test(b.textContent));
    if (!btn) return { err: '没找到离开按钮' };
    btn.click();
    await new Promise(r => setTimeout(r, 2500));
    return { back: !!document.querySelector('.party-room') || !!document.querySelector('.party-panel .party-hint'), active: MU.kgParty.active };
  })()`)));

  out('进程结束', 'ok');
  try { proc.kill(); } catch {}
  await wait(400);
  process.exit(0);
})();
