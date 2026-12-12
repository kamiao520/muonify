/* 一起听页：双人房（biz=1012）能建能退，加入不存在的房要报错，局域网那栏还在。
   用法：node test/e2e-party.js → 截图 _shots/diag-party.png */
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

const UD = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'Temp', 'muonium-party-ui-test');
const realDir = path.join(process.env.APPDATA, 'Muonify');
fs.mkdirSync(UD, { recursive: true });
try { fs.copyFileSync(path.join(realDir, 'muonium-state.json'), path.join(UD, 'muonium-state.json')); } catch {}
try { const l = path.join(UD, 'sources'); if (!fs.existsSync(l)) fs.symlinkSync(path.join(realDir, 'sources'), l, 'junction'); } catch {}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9243', '--user-data-dir=' + UD], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try { const l = await (await fetch('http://127.0.0.1:9243/json')).json(); page = l.find((t) => t.type === 'page'); if (page) break; } catch {}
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
  // 这个页面按音源切换，测试固定用酷狗，别被用户当前音源影响
  await ev(`(async () => { MU.sources.setActive('kugou'); await new Promise(r => setTimeout(r, 1200)); return true; })()`);

  out('打开页面', JSON.stringify(await ev(`(async () => {
    document.querySelector('.rail__item[data-view="party"]').click();
    await new Promise(r => setTimeout(r, 3000));
    return {
      title: document.querySelector('.view__title') && document.querySelector('.view__title').textContent,
      sub: document.querySelector('.view__sub') && document.querySelector('.view__sub').textContent,
      tabs: [...document.querySelectorAll('.party-tabs .seg__btn')].map(b => b.textContent),
      who: (document.querySelector('.party-who') || {}).textContent,
      buttons: [...document.querySelectorAll('.party-panel .btn')].map(b => b.textContent.trim()).slice(0, 3),
      rooms: document.querySelectorAll('.party-room').length,
    };
  })()`)));
  await shot('party');

  out('建房', JSON.stringify(await ev(`(async () => {
    const btn = [...document.querySelectorAll('.party-panel .btn')].find(b => /开一个房间/.test(b.textContent));
    if (!btn) return { err: '没有建房按钮' };
    btn.click();
    for (let i = 0; i < 90; i++) {
      await new Promise(r => setTimeout(r, 300));
      if (document.querySelector('.party-chat') || document.querySelector('.party-error')) break;
    }
    await new Promise(r => setTimeout(r, 1500));
    const snap = MU.kgParty.snapshot();
    return { ok: snap.active && snap.role === 'host', invite: snap.invite, isDual: /kugou:1012:/.test(snap.invite), hasChat: !!document.querySelector('.party-chat') };
  })()`)));

  out('解散', JSON.stringify(await ev(`(async () => {
    const btn = [...document.querySelectorAll('.party-panel .btn')].find(b => /解散房间|离开房间/.test(b.textContent));
    if (!btn) return { err: '没有解散按钮' };
    btn.click();
    await new Promise(r => setTimeout(r, 2500));
    return { active: MU.kgParty.active, backToEntry: !!document.querySelector('.party-field') };
  })()`)));

  out('加入不存在的房间', JSON.stringify(await ev(`(async () => {
    const input = document.querySelector('.party-field input');
    if (!input) return { err: '没有输入框' };
    input.value = 'kugou:1012:999999999999';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const btn = [...document.querySelectorAll('.party-panel .btn')].find(b => b.textContent.trim() === '加入');
    btn.click();
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 250));
      const err = document.querySelector('.party-error');
      if (err && /不存在|已结束/.test(err.textContent)) break;
    }
    return { error: (document.querySelector('.party-error') || {}).textContent, joined: MU.kgParty.active };
  })()`)));

  out('切到局域网', JSON.stringify(await ev(`(async () => {
    const tab = [...document.querySelectorAll('.party-tabs .seg__btn')].find(b => b.textContent === '局域网房间');
    tab.click();
    await new Promise(r => setTimeout(r, 400));
    return {
      activeTab: (document.querySelector('.party-tabs .seg__btn.is-active') || {}).textContent,
      buttons: [...document.querySelectorAll('.party-panel .btn')].map(b => b.textContent.trim()),
    };
  })()`)));
  await shot('party-lan');

  out('进程结束', 'ok');
  try { proc.kill(); } catch {}
  await wait(400);
  process.exit(0);
})();
