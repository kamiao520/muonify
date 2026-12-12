/* 续播修复的端到端验证：
   启动 App → 播一首 → 等 10 秒 → 正常关窗 → 检查 state 里的 positions / lastTrack。
   关窗走 window.close()，会真的触发 beforeunload，验证同步落盘。 */
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
/* WorkBuddy 的 shell 里带着 ELECTRON_RUN_AS_NODE=1，直接启动会让 Electron
   退回 node 模式（require('electron') 变成路径字符串）。这里显式去掉，
   并且直接调 electron.exe，绕开 .bin 的 shim。 */
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const spawnEnv = Object.assign({}, process.env);
delete spawnEnv.ELECTRON_RUN_AS_NODE;
const STATE = path.join(process.env.APPDATA, 'Muonify', 'muonium-state.json');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

async function findPage() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9222/json')).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch {}
    await wait(500);
  }
  return null;
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE, 'utf8'));
  } catch {
    return null;
  }
}

(async () => {
  // 备份当前状态，验证完可以对照
  try {
    fs.copyFileSync(STATE, STATE.replace(/\.json$/, '.before-resume.json'));
  } catch {}

  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9222'], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });

  const page = await findPage();
  if (!page) {
    out('无法连上 CDP，App 可能没起来');
    proc.kill();
    return;
  }
  out('已连上 CDP');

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
  const call = (method, params) =>
    new Promise((res) => {
      const id = ++seq;
      pend.set(id, res);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const ev = async (expr) => {
    const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    const v = r && r.result && r.result.result ? r.result.result.value : null;
    if (r && r.result && r.result.exceptionDetails) return { error: String(r.result.exceptionDetails.text) };
    return v;
  };

  await wait(4000);

  // 1) 用「最近播放」里的第一首，模拟真实续听场景
  const played = await ev(`(async () => {
    const id = (MU.state.recent || [])[0];
    if (!id) return 'no-recent';
    const t = MU.library.findTrack(id);
    if (!t) return 'no-track:' + id;
    MU.player.load(t, true);
    return { id: t.id, title: t.title };
  })()`);
  out('播放', JSON.stringify(played));

  // 2) 播 10 秒：如果每 5 秒落一次，positions 应该已经更新
  await wait(10000);
  const mid = await ev(`(() => {
    const id = MU.player.current && MU.player.current.id;
    return { id, pos: (MU.state.positions || {})[id] || 0, currentTime: MU.player.audio.currentTime || 0 };
  })()`);
  out('播放中', JSON.stringify(mid));

  // 3) 正常关窗（触发 beforeunload）
  await ev('window.close()');
  await wait(3500);
  try {
    proc.kill();
  } catch {}

  // 4) 读盘
  const st = readState();
  if (!st) {
    out('state 文件读不到');
    return;
  }
  const savedId = st.lastTrack;
  const savedPos = (st.positions || {})[savedId] || 0;
  out('落盘 lastTrack', savedId);
  out('落盘 position', savedPos.toFixed(1) + 's');
  out('判定', savedPos > 3 ? 'PASS 进度已保存' : 'FAIL 进度仍是 0');

  // 5) 模拟重开：再起一次，看 restoreLastTrack 有没有把 pendingSeek 设上
  const proc2 = spawn(ELECTRON, ['.', '--remote-debugging-port=9223'], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });
  let page2 = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9223/json')).json();
      page2 = list.find((t) => t.type === 'page');
      if (page2) break;
    } catch {}
    await wait(500);
  }
  if (page2) {
    const ws2 = new WebSocket(page2.webSocketDebuggerUrl);
    await new Promise((res) => {
      ws2.onopen = res;
    });
    const call2 = (method, params) =>
      new Promise((res) => {
        const id = ++seq;
        pend.set(id, res);
        ws2.send(JSON.stringify({ id, method, params }));
      });
    ws2.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) {
        pend.get(m.id)(m);
        pend.delete(m.id);
      }
    };
    const ev2 = async (expr) => {
      const r = await call2('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      return r && r.result && r.result.result ? r.result.result.value : null;
    };
    await wait(5000);
    const restored = await ev2(`(() => ({
      current: MU.player.current && MU.player.current.id,
      pendingSeek: MU.player._pendingSeek,
      title: MU.player.current && MU.player.current.title,
    }))()`);
    out('重开后', JSON.stringify(restored));
  } else {
    out('第二次启动没连上，跳过恢复验证');
  }
  try {
    proc2.kill();
  } catch {}
  process.exit(0);
})().catch((e) => {
  out('FAILED', e && e.message);
  process.exit(1);
});
