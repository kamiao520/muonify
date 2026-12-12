/* 验收「切换音源」：账号卡、我喜欢、在线歌单都只跟当前音源 */
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

const UD = path.join(process.env.LOCALAPPDATA, 'Temp', 'muonium-e2e-active-source');
// sources 是指回真实目录的 junction，先删链接再删目录，否则 rmdir 报 ENOTEMPTY
try { if (fs.existsSync(path.join(UD, 'sources'))) fs.rmSync(path.join(UD, 'sources'), { recursive: false, force: true }); } catch {}
fs.rmSync(UD, { recursive: true, force: true });
fs.mkdirSync(UD, { recursive: true });
const real = path.join(process.env.APPDATA, 'Muonify');
try {
  fs.copyFileSync(path.join(real, 'muonium-state.json'), path.join(UD, 'muonium-state.json'));
} catch {}
try {
  fs.symlinkSync(path.join(real, 'sources'), path.join(UD, 'sources'), 'junction');
} catch {}

(async () => {
  const port = 9281;
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=' + port, '--user-data-dir=' + UD], {
    cwd: ROOT,
    stdio: 'ignore',
    env,
  });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const l = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
      page = l.find((t) => t.type === 'page');
      if (page) break;
    } catch {}
    await wait(500);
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
  const ev = (expr) => new Promise((res) => {
    const id = ++seq;
    pend.set(id, (m) => res(m && m.result && m.result.result ? m.result.result.value : null));
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  });
  await wait(8000);

  const snapshot = `(async () => {
    MU.bus.emit('ui:navigate', 'liked');
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 250));
      if (document.querySelectorAll('.online-row').length) break;
    }
    await new Promise(r => setTimeout(r, 600));
    return {
      active: MU.state.sourceActive,
      sourcesLoaded: MU.sources.state.list.length,
      railName: (document.querySelector('.rail__account-name') || {}).textContent,
      railSub: (document.querySelector('.rail__account-sub') || {}).textContent,
      likedSub: (document.querySelector('.view__sub') || {}).textContent,
      section: (document.querySelector('.section__title') || {}).textContent,
      rows: document.querySelectorAll('.online-row').length,
    };
  })()`;

  out('启动状态', JSON.stringify(await ev(snapshot)));

  out('切到酷狗', JSON.stringify(await ev(`(async () => {
    MU.sources.setActive('kugou');
    await new Promise(r => setTimeout(r, 1200));
    MU.bus.emit('ui:navigate', 'liked');
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 250));
      if (document.querySelectorAll('.online-row').length) break;
    }
    await new Promise(r => setTimeout(r, 900));
    return {
      active: MU.state.sourceActive,
      railName: (document.querySelector('.rail__account-name') || {}).textContent,
      railSub: (document.querySelector('.rail__account-sub') || {}).textContent,
      likedSub: (document.querySelector('.view__sub') || {}).textContent,
      section: (document.querySelector('.section__title') || {}).textContent,
      rows: document.querySelectorAll('.online-row').length,
    };
  })()`)));

  out('切回网易云', JSON.stringify(await ev(`(async () => {
    MU.sources.setActive('netease');
    await new Promise(r => setTimeout(r, 1200));
    MU.bus.emit('ui:navigate', 'liked');
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 250));
      if (document.querySelectorAll('.online-row').length) break;
    }
    await new Promise(r => setTimeout(r, 900));
    return {
      active: MU.state.sourceActive,
      railName: (document.querySelector('.rail__account-name') || {}).textContent,
      railSub: (document.querySelector('.rail__account-sub') || {}).textContent,
      likedSub: (document.querySelector('.view__sub') || {}).textContent,
      section: (document.querySelector('.section__title') || {}).textContent,
      rows: document.querySelectorAll('.online-row').length,
    };
  })()`)));

  out('网易云歌单页', JSON.stringify(await ev(`(async () => {
    MU.bus.emit('ui:navigate', 'online');
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 250));
      if (document.querySelectorAll('.pl-card').length) break;
    }
    await new Promise(r => setTimeout(r, 600));
    return {
      sub: (document.querySelector('.view__sub') || {}).textContent,
      cards: document.querySelectorAll('.pl-card').length,
      names: [...document.querySelectorAll('.pl-card__name')].map(e => e.textContent.trim()).slice(0, 4),
    };
  })()`)));

  out('搜索只搜当前源', JSON.stringify(await ev(`(async () => {
    const list = await MU.sources.search('周杰伦');
    return { rows: list.length, sources: [...new Set(list.map(x => x.sourceId))] };
  })()`)));

  out('面板点标签切换', JSON.stringify(await ev(`(async () => {
    MU.SourcePanel.open();
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 250));
      if (document.querySelectorAll('.srctab').length >= 4) break;
    }
    await new Promise(r => setTimeout(r, 2500)); // 等登录状态回来
    const tabs = [...document.querySelectorAll('.srctab')];
    const kg = tabs.find(t => t.dataset.id === 'kugou');
    const ne = tabs.find(t => t.dataset.id === 'netease');
    kg && kg.click();
    await new Promise(r => setTimeout(r, 1500));
    const afterKg = { active: MU.state.sourceActive, rail: (document.querySelector('.rail__account-name') || {}).textContent };
    ne && ne.click();
    await new Promise(r => setTimeout(r, 1500));
    const afterNe = { active: MU.state.sourceActive, rail: (document.querySelector('.rail__account-name') || {}).textContent };
    const layer = document.querySelector('.srcpanel-layer');
    if (layer) layer.remove();
    return { afterKg, afterNe };
  })()`)));

  proc.kill();
  process.exit(0);
})();
