/* 跨音源：当前音源是网易云时，房间仍建在酷狗（1012），
   播放态靠房间聊天的 ⟪mu⟫ 消息传，对面按歌名在自己音源里找同一首。 */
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

const UD = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'Temp', 'muonium-party-cross-test');
const realDir = path.join(process.env.APPDATA, 'Muonify');
fs.mkdirSync(UD, { recursive: true });
try { fs.copyFileSync(path.join(realDir, 'muonium-state.json'), path.join(UD, 'muonium-state.json')); } catch {}
try { const l = path.join(UD, 'sources'); if (!fs.existsSync(l)) fs.symlinkSync(path.join(realDir, 'sources'), l, 'junction'); } catch {}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9248', '--user-data-dir=' + UD], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try { const l = await (await fetch('http://127.0.0.1:9248/json')).json(); page = l.find((t) => t.type === 'page'); if (page) break; } catch {}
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

  out('切到网易云并播放', JSON.stringify(await ev(`(async () => {
    MU.sources.setActive('netease');
    await new Promise(r => setTimeout(r, 1200));
    const list = await MU.sources.search('周杰伦 稻香');
    if (!list.length) return { skip: '没搜到', active: MU.sources.activeId() };
    MU.sources.play(list[0], list);
    await new Promise(r => setTimeout(r, 5000));
    return { active: MU.sources.activeId(), title: MU.player.current && MU.player.current.title, playing: MU.player.playing };
  })()`)));

  out('建房（音源=网易云）', JSON.stringify(await ev(`(async () => {
    document.querySelector('.rail__item[data-view="party"]').click();
    await new Promise(r => setTimeout(r, 2500));
    const btn = [...document.querySelectorAll('.party-panel .btn')].find(b => /开一个房间/.test(b.textContent));
    if (!btn) return { err: '没有建房按钮' };
    btn.click();
    for (let i = 0; i < 90; i++) {
      await new Promise(r => setTimeout(r, 300));
      if (document.querySelector('.party-chat') || document.querySelector('.party-error')) break;
    }
    await new Promise(r => setTimeout(r, 2500));
    return {
      error: (document.querySelector('.party-error') || {}).textContent,
      sub: (document.querySelector('.party-card__head .party-room__sub') || {}).textContent,
      nowTitle: (document.querySelector('.party-now__title') || {}).textContent,
      chatLines: document.querySelectorAll('.party-chat__line').length,
      invite: MU.kgParty.snapshot().invite,
    };
  })()`)));

  out('管道里的 meta', JSON.stringify(await ev(`(async () => {
    const meta = await muonium.kgParty.lastMeta();
    const hist = await muonium.kgParty.history();
    return {
      meta: meta && { t: meta.t, a: meta.a, p: meta.p, g: meta.g, s: meta.s },
      rawLines: (hist.list || []).filter(m => String(m.text || '').startsWith('⟪mu⟫')).length,
    };
  })()`)));
  await shot('party-cross');

  out('按 meta 跟播（模拟对面）', JSON.stringify(await ev(`(async () => {
    const list = await MU.sources.search('陈奕迅 十年');
    if (!list.length) return { skip: '没搜到' };
    const song = list[0];
    await MU.kgParty.applyMeta({ t: song.title, a: song.artist, p: 25000, g: 1, at: Date.now() });
    await new Promise(r => setTimeout(r, 6000));
    return {
      want: song.title,
      current: MU.player.current && MU.player.current.title,
      source: MU.sources.activeId(),
      pos: Math.round(MU.player.audio.currentTime || 0),
      playing: MU.player.playing,
      ok: MU.player.current && MU.player.current.title === song.title && MU.player.audio.currentTime > 25,
    };
  })()`)));

  out('离开', JSON.stringify(await ev(`(async () => {
    const btn = [...document.querySelectorAll('.party-panel .btn')].find(b => /离开房间|解散房间/.test(b.textContent));
    if (btn) btn.click();
    await new Promise(r => setTimeout(r, 2000));
    if (MU.player.playing) MU.player.pause();
    return { active: MU.kgParty.active };
  })()`)));

  out('进程结束', 'ok');
  try { proc.kill(); } catch {}
  await wait(400);
  process.exit(0);
})();
