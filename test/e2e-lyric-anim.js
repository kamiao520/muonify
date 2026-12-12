/* 歌词「唱到哪字跳哪字」+ 影院逐行高亮 + 节奏页退出 UI 删除 的回归。
   用法：node test/e2e-lyric-anim.js */
'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

const UD = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'Temp', 'muonium-lyric-anim');
const real = path.join(process.env.APPDATA, 'Muonify');
fs.mkdirSync(UD, { recursive: true });
try { fs.copyFileSync(path.join(real, 'muonium-state.json'), path.join(UD, 'muonium-state.json')); } catch {}
try { const l = path.join(UD, 'sources'); if (!fs.existsSync(l)) fs.symlinkSync(path.join(real, 'sources'), l, 'junction'); } catch {}

(async () => {
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9263', '--user-data-dir=' + UD], { cwd: ROOT, stdio: 'ignore', env });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try { const l = await (await fetch('http://127.0.0.1:9263/json')).json(); page = l.find((t) => t.type === 'page'); if (page) break; } catch {}
    await wait(400);
  }
  if (!page) { out('连不上 CDP'); proc.kill(); process.exit(1); }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const ev = (expr) => new Promise((res) => { const id = ++seq; pend.set(id, (m) => res(m && m.result && m.result.result ? m.result.result.value : null)); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); });
  const send = (method, params) => new Promise((res) => { const id = ++seq; pend.set(id, (m) => res(m && m.result)); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  const SHOTS = path.join(ROOT, '_shots');
  fs.mkdirSync(SHOTS, { recursive: true });
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r && r.data) fs.writeFileSync(path.join(SHOTS, 'diag-' + name + '.png'), Buffer.from(r.data, 'base64'));
  };

  await wait(7000);

  out('准备', JSON.stringify(await ev(`(async () => {
    MU.sources.setActive('kugou');
    await new Promise(r => setTimeout(r, 1200));
    const list = await MU.sources.search('周杰伦 晴天');
    if (!list.length) return { skip: '没搜到' };
    MU.sources.play(list[0], list);
    await new Promise(r => setTimeout(r, 4000));
    MU.player.seek(20);
    MU.lyricsView.openStage();
    await new Promise(r => setTimeout(r, 1500));
    return { title: MU.player.current && MU.player.current.title, lines: document.querySelectorAll('.lyr-line').length };
  })()`)));

  await send('Page.enable');
  await ev(`(() => { MU.lyricsView.setStyle('cinema'); return true; })()`);
  await wait(900);
  await shot('lyric-cinema-settled');

  // 1) 影院：入场只有淡入；唱到的字有 transform 跳动
  out('影院跳动', JSON.stringify(await ev(`(async () => {
    const view = MU.lyricsView;
    let bumps = 0;
    const ps = [];
    const orig = view._bumpWord.bind(view);
    view._bumpWord = (el) => {
      bumps++;
      // 记录起跳时该字已高亮到多少：应该都在 0.2 附近（先亮再跳）
      ps.push(+((el && el.style.getPropertyValue('--p')) || 0));
      return orig(el);
    };

    const rows = [...document.querySelectorAll('.lyr-line')];
    const cur = rows.find(r => r.dataset.state === 'current');
    const lineIdx = Number(cur.dataset.index);
    MU.player.seek(view.doc.lines[lineIdx].time + 0.1);
    await new Promise(r => setTimeout(r, 320));

    // 抓刚起跳的字，看它身上有没有独立的 transform 动画
    const live = [...document.querySelectorAll('.lyr-line[data-state="current"] .lyr-w')]
      .map(el => ({ el, anims: el.getAnimations().filter(a => a.animationName !== 'lyr-char-in') }))
      .filter(x => x.anims.length);
    const sample = live[0];
    const tf = sample ? getComputedStyle(sample.el).transform : null;

    await new Promise(r => setTimeout(r, 2400));
    view._bumpWord = orig;

    const row2 = [...document.querySelectorAll('.lyr-line')].find(r => r.dataset.state === 'current');
    const first = row2 && row2.querySelector('.lyr-w');
    const cs = first ? getComputedStyle(first) : null;
    return {
      bumps,
      litAt: ps.slice(0, 6).map((x) => +x.toFixed(2)),
      jumping: live.length,
      transform: tf,
      fadeAnim: cs && cs.animationName,
      fadeDur: cs && cs.animationDuration,
      rule: row2 ? getComputedStyle(row2, '::after').animationName : '',
    };
  })()`)));

  await shot('lyric-cinema-bump');

  // 2) 其他版式：入场都是淡入（lyr-char-in）
  out('其他版式', JSON.stringify(await ev(`(async () => {
    const res = {};
    for (const id of ['classic', 'tele', 'cascade', 'cloud']) {
      MU.lyricsView.setStyle(id);
      await new Promise(r => setTimeout(r, 400));
      const cur = [...document.querySelectorAll('.lyr-line')].find(r => r.dataset.state === 'current');
      const w = cur && cur.querySelector('.lyr-w');
      const cs = w ? getComputedStyle(w) : null;
      res[id] = cs ? cs.animationName + '/' + cs.animationDuration : '无当前行';
    }
    MU.lyricsView.setStyle('cinema');
    return res;
  })()`)));

  // 3) 节奏页：画面里的「退出节奏」已删，ESC 仍可退
  out('节奏 UI', JSON.stringify(await ev(`(async () => {
    const btnInView = !!document.querySelector('#rhythm-exit');
    const texts = [...document.querySelectorAll('#rhythm button')].map(e => e.textContent.trim());
    MU.rhythm.enter(true);
    await new Promise(r => setTimeout(r, 400));
    const entered = MU.rhythm.active;
    const topBtn = !!document.querySelector('#lyr-rhythm-btn');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise(r => setTimeout(r, 400));
    const afterEsc = MU.rhythm.active;
    return { btnInView, texts, entered, topBtn, afterEsc };
  })()`)));

  out('完成', 'ok');
  try { proc.kill(); } catch {}
  await wait(400);
  process.exit(0);
})();
