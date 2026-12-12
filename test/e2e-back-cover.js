/* 两件事的回归：
   1) 详情页的「返回」回到刚才那一页（不是固定回在线歌单）
   2) 平台没给封面的歌，占位图带首字母，并会去别的音源补一张
   用法：node test/e2e-back-cover.js → 截图 _shots/diag-cover.png */
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const SHOTS = path.join(ROOT, '_shots');
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9257'], { cwd: ROOT, stdio: 'ignore', env });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9257/json')).json();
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
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params) => new Promise((res) => { const id = ++seq; pend.set(id, (m) => res(m && m.result)); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  const ev = (expr) => new Promise((res) => {
    const id = ++seq;
    pend.set(id, (m) => res(m && m.result && m.result.result ? m.result.result.value : null));
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  });
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r && r.data) fs.writeFileSync(path.join(SHOTS, 'diag-' + name + '.png'), Buffer.from(r.data, 'base64'));
  };

  await wait(7000);
  await send('Page.enable');

  out('音源', JSON.stringify(await ev(`(async () => {
    await MU.sources.init(true);
    const l = await muonium.sources.list();
    return { n: l.length, ids: l.map((x) => x.id) };
  })()`)));

  // 1. 首页 → 榜单详情 → 返回，应该回首页
  out('首页进详情', JSON.stringify(await ev(`(async () => {
    MU.bus.emit('ui:navigate', 'home');
    await new Promise(r => setTimeout(r, 1200));
    MU.bus.emit('ui:navigate', { view: 'onlineList', params: { sourceId: 'kugou', listId: 'rank:6666', name: '测试榜', sourceName: '酷狗' } });
    await new Promise(r => setTimeout(r, 1500));
    const btn = document.querySelector('.btn--back');
    return { btn: !!btn, label: btn && btn.textContent.trim(), canBack: MU.nav.canBack(), title: (document.querySelector('.view__title') || {}).textContent };
  })()`)));

  await shot('back');

  out('返回首页', JSON.stringify(await ev(`(async () => {
    document.querySelector('.btn--back').click();
    await new Promise(r => setTimeout(r, 1500));
    return { canBack: MU.nav.canBack(), home: !!document.querySelector('.hero__kind'), title: (document.querySelector('.hero__kind') || {}).textContent };
  })()`)));

  // 2. 在线歌单 → 详情 → 返回，应该回在线歌单
  out('在线歌单进详情', JSON.stringify(await ev(`(async () => {
    MU.bus.emit('ui:navigate', 'online');
    await new Promise(r => setTimeout(r, 2500));
    const card = document.querySelector('.pl-card');
    if (!card) return { skip: '没有歌单卡片' };
    card.click();
    await new Promise(r => setTimeout(r, 1800));
    return { canBack: MU.nav.canBack(), title: (document.querySelector('.view__title') || {}).textContent };
  })()`)));

  out('返回在线歌单', JSON.stringify(await ev(`(async () => {
    document.querySelector('.btn--back').click();
    await new Promise(r => setTimeout(r, 1800));
    return { canBack: MU.nav.canBack(), cards: document.querySelectorAll('.pl-card').length };
  })()`)));

  // 3. 补封面：真实有图的歌能补上，没图的安静失败
  out('补封面', JSON.stringify(await ev(`(async () => {
    const mk = (title, artist, id) => ({ id, isRemote: true, sourceId: 'kugou', title, artist, coverUrl: '' });
    const a = mk('晴天', '周杰伦', 'src:kugou:TEST1');
    const b = mk('剧终の小曲 (THE END热版)', 'QAQA、ReeFen', 'src:kugou:CC2CAC56C173EAA2EB656B8393509A81');
    const ua = await MU.sources.ensureCover(a);
    const ub = await MU.sources.ensureCover(b);
    return { hit: String(ua).slice(0, 46), hitOk: /^https?:/.test(ua), miss: ub === '', trackCover: !!a.coverUrl };
  })()`)));

  // 4. 播一首没封面的：首页 hero 应该显示首字母色块，而不是一块空白
  out('无封面占位', JSON.stringify(await ev(`(async () => {
    // 直接看占位组件：没图的卡片应该是「首字母 + 按 id 固定的色相」
    const holder = document.createElement('div');
    holder.style.cssText = 'position:fixed;left:24px;top:80px;z-index:9999;display:flex;gap:10px';
    const titles = ['剧终の小曲', 'Faded Light', 'Counting stars', '晴天'];
    const nodes = titles.map((t, i) => {
      const art = MU.views.coverNode({ id: 'fake:' + i, title: t, isRemote: false }, 'card__art');
      art.style.cssText = 'width:88px;height:88px;border-radius:12px;overflow:hidden';
      holder.appendChild(art);
      return { text: art.textContent.trim(), hue: art.querySelector('.card__placeholder') ? art.querySelector('.card__placeholder').style.getPropertyValue('--ph-h') : '' };
    });
    document.body.appendChild(holder);
    await new Promise(r => setTimeout(r, 400));
    return { nodes };
  })()`)));
  await shot('cover');

  proc.kill();
  process.exit(0);
})();
