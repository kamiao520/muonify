/* 验收：
   1) 上次停在结尾的歌，再点会从头播，不会一出声就跳下一首
   2) 从别处播着歌，进「我喜欢」按随机，队列收回到这一页的收藏
*/
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

const UD = path.join(process.env.LOCALAPPDATA, 'Temp', 'muonium-e2e-shuffle-scope');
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
  const port = 9277;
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
  await wait(7000);

  out('结尾位置重播', JSON.stringify(await ev(`(async () => {
    const r = await MU.sources.likedSongs('kugou', 1);
    const raw = r[0].list[0];
    const t = MU.sources.toTrack(raw);       // 队列里真正用的 id 带 src: 前缀
    const dur = Number(t.duration) || 0;
    MU.state.positions[t.id] = dur;          // 模拟「上次听到结尾」
    MU.player.setQueue([t], 0);
    MU.player.load(t, false);
    for (let i = 0; i < 50; i++) {
      await new Promise(r2 => setTimeout(r2, 200));
      if (MU.player.audio.readyState >= 1) break;
    }
    const at = Number(MU.player.audio.currentTime.toFixed(1));
    MU.player.persistPosition();
    return { title: t.title, dur: Math.round(dur), startAt: at, saved: MU.state.positions[t.id] };
  })()`)));

  out('随机收到本页', JSON.stringify(await ev(`(async () => {
    // 先在别处播一首（首页每日推荐），队列就是那 12 首
    const d = await MU.sources.discovery('kugou');
    const daily = d.daily || [];
    if (!daily.length) return { skip: '每日推荐为空' };
    MU.player.pause();
    MU.sources.play(daily[0], daily);
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 500));
      if (MU.player.queue.length > 1) break;
    }
    const beforeQueue = MU.player.queue.length;

    MU.bus.emit('ui:navigate', 'liked');
    for (let i = 0; i < 50; i++) {
      await new Promise(r => setTimeout(r, 300));
      if (document.querySelectorAll('.online-row').length) break;
    }
    const titles = new Set([...document.querySelectorAll('.online-row__title')].map(e => e.textContent.trim()));

    MU.player.setMode('sequential');
    ['repeat-all', 'repeat-one', 'shuffle'].forEach(() => document.getElementById('pb-mode').click());
    await new Promise(r => setTimeout(r, 800));

    const q = MU.player.queue;
    const outside = q.filter(t => t && t.title && !titles.has(t.title)).length;
    const played = [];
    for (let i = 0; i < 6; i++) {
      MU.player.next();
      await new Promise(r => setTimeout(r, 900));
      const c = MU.player.current;
      played.push({ title: c && c.title, inPage: c ? titles.has(c.title) : false });
    }
    return { mode: MU.player.mode, beforeQueue, afterQueue: q.length, outside, played };
  })()`)));

  proc.kill();
  process.exit(0);
})();
