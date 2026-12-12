/* 房客跟播：不进真房间，直接塞一份房间快照给 applyRemote，
   看它能不能自己找到/加载那首酷狗歌并跳到指定进度。
   用法：node test/e2e-party-follow.js → 截图 _shots/diag-party-follow.png */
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

const UD = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'Temp', 'muonium-party-follow-test');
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
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9244', '--user-data-dir=' + UD], {
    cwd: ROOT,
    stdio: 'ignore',
    env: spawnEnv,
  });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9244/json')).json();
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
  // 跟播用的是酷狗房间，测试固定音源，避免受用户当前选择影响
  await ev(`(async () => { MU.sources.setActive('kugou'); await new Promise(r => setTimeout(r, 1200)); return true; })()`);

  out(
    '房主推歌 / 房客跟播',
    JSON.stringify(
      await ev(`(async () => {
    const strip = (t) => String((t && (t.raw && t.raw.hash || t.id)) || '').replace(/^src:[^:]+:/i, '').toLowerCase();
    const list = await MU.sources.search('周杰伦 晴天');
    if (!list.length) return { skip: '没搜到歌' };
    const song = list[0];
    MU.sources.play(song, list);
    await new Promise(r => setTimeout(r, 4000));

    // 模拟「房间快照」：同一个 hash，进度 42 秒，暂停态
    const hash = String(song.id).toLowerCase();
    MU.kgParty.roomId = 'fake-room';
    MU.kgParty.role = 'guest';
    MU.kgParty.applyRemote({ hash, title: song.title, artist: song.artist, progress: 42000, playing: false }, Date.now());
    await new Promise(r => setTimeout(r, 2500));

    const same = strip(MU.player.current) === hash;
    const pos = MU.player.audio.currentTime;
    const playing = MU.player.playing;
    MU.kgParty.roomId = '';
    MU.kgParty.role = '';
    return { title: song.title, same, pos: Math.round(pos), playing, seekOk: Math.abs(pos - 42) < 6 };
  })()`)
    )
  );

  out(
    '队列里没有时按 hash 现造',
    JSON.stringify(
      await ev(`(async () => {
    const strip = (t) => String((t && (t.raw && t.raw.hash || t.id)) || '').replace(/^src:[^:]+:/i, '').toLowerCase();
    const list = await MU.sources.search('告白气球');
    const song = list[0];
    const want = String(song.id).toLowerCase();
    MU.player.setQueue([], 0);
    MU.kgParty.roomId = 'fake-room';
    MU.kgParty.role = 'guest';
    MU.kgParty.applyRemote({ hash: want, title: song.title, artist: song.artist, progress: 12000, playing: true }, Date.now());
    await new Promise(r => setTimeout(r, 6000));
    const cur = MU.player.current;
    const pos = MU.player.audio.currentTime;
    const ok = strip(cur) === want;
    const wasPlaying = MU.player.playing;
    MU.kgParty.roomId = '';
    MU.kgParty.role = '';
    if (MU.player.playing) MU.player.pause();
    return { title: song.title, current: cur && cur.title, ok, pos: Math.round(pos), playing: wasPlaying, inWindow: pos > 12 && pos < 26 };
  })()`)
    )
  );

  await shot('party-follow');

  out(
    '房主端没房间时不乱发请求',
    JSON.stringify(
      await ev(`(async () => {
    MU.kgParty.roomId = '';
    const before = MU.player.current;
    MU.kgParty.pushSong();
    MU.kgParty.pushPlayState();
    const r = await muonium.kgParty.progress(1000);
    return { stopped: MU.player.current === before, progress: r && r.ok };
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
