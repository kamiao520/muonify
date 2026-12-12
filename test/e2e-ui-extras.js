/* 新功能验收：歌单封面 Hero 过渡、音质切换、播放速度、酷狗喜欢排序 */
'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

(async () => {
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9237'], { cwd: ROOT, stdio: 'ignore', env });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9237/json')).json();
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

  await wait(6500);

  out('Hero 过渡', JSON.stringify(await ev(`(async () => {
    MU.bus.emit('ui:navigate', 'online');
    await new Promise(r => setTimeout(r, 6000));
    const card = document.querySelector('.pl-card');
    if (!card) return { skip: '没有歌单卡片' };
    card.click();
    await new Promise(r => setTimeout(r, 120));
    const flying = document.querySelectorAll('.hero-fly').length;
    await new Promise(r => setTimeout(r, 900));
    return {
      flying,
      gone: document.querySelectorAll('.hero-fly').length === 0,
      heroImg: !!document.querySelector('.hero-art img'),
      title: (document.querySelector('.view__title') || {}).textContent || '',
    };
  })()`)));

  out('喜欢列表顺序', JSON.stringify(await ev(`(async () => {
    MU.bus.emit('ui:navigate', { view: 'onlineList', params: { sourceId: 'kugou', listId: 'collection_3_1870815830_2_0', name: '我喜欢', count: 738, sourceName: '酷狗音乐' } });
    await new Promise(r => setTimeout(r, 8000));
    const rows = [...document.querySelectorAll('.online-row')].slice(0, 3).map(r => (r.querySelector('.online-row__title') || {}).textContent);
    return { rows, count: document.querySelectorAll('.online-row').length };
  })()`)));

  out('音质菜单', JSON.stringify(await ev(`(async () => {
    // 用酷狗的歌，才能验证到「无损 / 320 / 128」这套档位
    const list = await MU.sources.playlistTracks('kugou', 'collection_3_1870815830_2_0', 1);
    const song = list.find((s) => !s.raw || Number(s.raw.payType) === 0) || list[0];
    MU.player.load(MU.sources.toTrack(song), true);
    await new Promise(r => setTimeout(r, 8000));
    document.querySelector('#pb-quality').click();
    await new Promise(r => setTimeout(r, 500));
    const items = [...document.querySelectorAll('#ctxmenu button')].map(b => b.textContent.trim());
    return { playing: !!MU.player.playing, song: song.title, items };
  })()`)));

  out('切到无损', JSON.stringify(await ev(`(async () => {
    const btns = [...document.querySelectorAll('#ctxmenu button')];
    const flac = btns.find(b => /无损/.test(b.textContent));
    if (!flac) return { skip: '菜单里没有无损', items: btns.map(b => b.textContent.trim()) };
    const before = MU.player.audio.currentTime;
    flac.click();
    await new Promise(r => setTimeout(r, 12000));
    return {
      rate: MU.player.audio.playbackRate,
      label: (MU.player.current && MU.player.current.audio && MU.player.current.audio.label) || '',
      before: Math.round(before),
      now: Math.round(MU.player.audio.currentTime),
      playing: !!MU.player.playing,
    };
  })()`)));

  out('播放速度', JSON.stringify(await ev(`(async () => {
    document.querySelector('#pb-speed').click();
    await new Promise(r => setTimeout(r, 400));
    const btns = [...document.querySelectorAll('#ctxmenu button')];
    const x15 = btns.find(b => /1\\.5×/.test(b.textContent));
    if (!x15) return { skip: '没有 1.5', items: btns.map(b => b.textContent.trim()) };
    x15.click();
    await new Promise(r => setTimeout(r, 500));
    return {
      rate: MU.player.audio.playbackRate,
      preservesPitch: MU.player.audio.preservesPitch,
      label: document.querySelector('#pb-speed').textContent,
      active: document.querySelector('#pb-speed').classList.contains('is-active'),
    };
  })()`)));

  await ev('window.close()');
  await wait(1200);
  try { proc.kill(); } catch {}
  process.exit(0);
})().catch((e) => {
  out('FAILED', e && e.message);
  process.exit(1);
});
