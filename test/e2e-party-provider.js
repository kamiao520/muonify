/* 一起听页按音源切换：网易云/酷狗各有官方房间，QQ/汽水只留局域网；不再出现酷狗转接。
   用法：node test/e2e-party-provider.js */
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

const UD = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'Temp', 'muonium-party-provider');
const realDir = path.join(process.env.APPDATA, 'Muonify');
fs.mkdirSync(UD, { recursive: true });
try { fs.copyFileSync(path.join(realDir, 'muonium-state.json'), path.join(UD, 'muonium-state.json')); } catch {}
try { const l = path.join(UD, 'sources'); if (!fs.existsSync(l)) fs.symlinkSync(path.join(realDir, 'sources'), l, 'junction'); } catch {}

let failed = false;
function check(ok, label, detail) {
  if (!ok) failed = true;
  out(ok ? 'PASS' : 'FAIL', label, detail === undefined ? '' : JSON.stringify(detail));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9251', '--user-data-dir=' + UD], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try { const l = await (await fetch('http://127.0.0.1:9251/json')).json(); page = l.find((t) => t.type === 'page'); if (page) break; } catch {}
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

  const probe = `(() => {
    const tabs = [...document.querySelectorAll('.party-tabs .seg__btn')].map(b => ({ t: b.textContent, on: b.classList.contains('is-active') }));
    const titles = [...document.querySelectorAll('.party-card__title')].map(e => e.textContent);
    const panelText = (document.querySelector('.party-panel') || {}).textContent || '';
    return {
      sub: (document.querySelector('.view__sub') || {}).textContent || '',
      tabs,
      titles,
      hasSquare: titles.some(t => /广场/.test(t)),
      hasRelay: tabs.some(t => /酷狗房间转接/.test(t.t)),
      hasCreate: /开一个房间/.test(panelText),
      loginHint: /先用网易云账号登录/.test(panelText),
      panelText: panelText.slice(0, 300),
    };
  })()`;

  // 1) 网易云：应出现「一起听房间 / 局域网房间」，不出现酷狗广场和转接
  await ev(`(async () => {
    MU.sources.setActive('netease');
    await new Promise(r => setTimeout(r, 1500));
    if (!MU.nav || !MU.nav.go) document.querySelector('.rail__item[data-view="party"]').click();
    else MU.nav.go('party');
    await new Promise(r => setTimeout(r, 2500));
    return true;
  })()`);
  const netease = await ev(probe);
  out('网易云', JSON.stringify(netease));
  await shot('party-provider-netease');
  check(netease.tabs.map((t) => t.t).join('|') === '一起听房间|局域网房间', '网易云 tab 为官方房 + 局域网', netease.tabs);
  check(!netease.hasSquare, '网易云不显示酷狗广场');
  check(!netease.hasRelay, '网易云不显示酷狗房间转接');
  check(netease.hasCreate || netease.loginHint, '网易云显示建房入口或登录提示', netease.panelText);

  // 2) 网易云下切局域网：原来的本地房间仍然可用
  const lan = await ev(`(async () => {
    const btn = [...document.querySelectorAll('.party-tabs .seg__btn')].find(b => /局域网房间/.test(b.textContent));
    if (!btn) return { err: '没有局域网 tab' };
    btn.click();
    await new Promise(r => setTimeout(r, 1200));
    return { text: (document.querySelector('.party-panel') || {}).textContent || '' };
  })()`);
  out('网易云-局域网', JSON.stringify(lan));
  check(/创建房间/.test(lan.text || '') && /加入房间/.test(lan.text || ''), '网易云下局域网房间可用', lan);

  // 3) 酷狗：仍是官方房 + 局域网
  await ev(`(async () => {
    MU.sources.setActive('kugou');
    await new Promise(r => setTimeout(r, 1800));
    return true;
  })()`);
  const kugou = await ev(probe);
  out('酷狗', JSON.stringify(kugou));
  await shot('party-provider-kugou');
  check(kugou.tabs.map((t) => t.t).join('|') === '一起听房间|局域网房间', '酷狗 tab 为官方房 + 局域网', kugou.tabs);
  check(!kugou.hasRelay, '酷狗不显示房间转接');

  // 4) QQ / 汽水：没有官方一起听，只留局域网，不再出现酷狗转接
  for (const id of ['qq', 'qishui']) {
    const r = await ev(`(async () => {
      MU.sources.setActive('${id}');
      await new Promise(r => setTimeout(r, 1500));
      const tabs = [...document.querySelectorAll('.party-tabs .seg__btn')].map(b => b.textContent);
      const sub = (document.querySelector('.view__sub') || {}).textContent || '';
      return { sub, tabs, hasRelay: tabs.some(t => /酷狗房间转接/.test(t)) };
    })()`);
    out(id, JSON.stringify(r));
    check((r.tabs || []).join('|') === '局域网房间', id + ' 只保留局域网', r.tabs);
    check(!r.hasRelay, id + ' 不显示酷狗转接');
  }

  out('完成', failed ? 'failed' : 'ok');
  try { proc.kill(); } catch {}
  await wait(400);
  process.exit(failed ? 1 : 0);
})();
