/* 节奏模式测试公共脚手架：启动 Electron + CDP，返回 ev/send/shot/close */
'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const SHOTS = path.join(ROOT, '_shots');
const REAL_DIR = path.join(process.env.APPDATA || os.homedir(), 'Muonify');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

async function openApp(port, opts) {
  /* keepUserData：关窗后保留临时目录，供测试检查落盘文件（默认清掉） */
  const keepUserData = !!(opts && opts.keepUserData);
  fs.mkdirSync(SHOTS, { recursive: true });
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  /* 每个测试用独立的临时 userData：测试会改 state / 关窗落盘，
     直接跑在真实 %APPDATA%\Muonify 上会把用户的播放状态和当前音源写坏。
     sources 用 junction 指回真实目录，插件和登录态仍然可用。 */
  const UD = path.join(os.tmpdir(), 'muonium-e2e-' + port);
  fs.mkdirSync(UD, { recursive: true });
  try {
    fs.copyFileSync(path.join(REAL_DIR, 'muonium-state.json'), path.join(UD, 'muonium-state.json'));
  } catch {}
  const link = path.join(UD, 'sources');
  try {
    if (!fs.existsSync(link)) fs.symlinkSync(path.join(REAL_DIR, 'sources'), link, 'junction');
  } catch {}
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=' + port, '--user-data-dir=' + UD], { cwd: ROOT, stdio: 'ignore', env });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const l = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
      page = l.find((t) => t.type === 'page');
      if (page) break;
    } catch {}
    await wait(500);
  }
  if (!page) { proc.kill(); throw new Error('连不上 CDP'); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pend = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  };
  const send = (method, params) => new Promise((res) => {
    const id = ++seq;
    pend.set(id, (m) => res(m && m.result));
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  const ev = (expr) => new Promise((res) => {
    const id = ++seq;
    pend.set(id, (m) => res(m && m.result && m.result.result ? m.result.result.value : null));
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  });
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r && r.data) fs.writeFileSync(path.join(SHOTS, 'diag-' + name + '.png'), Buffer.from(r.data, 'base64'));
  };
  await wait(6000);
  await send('Page.enable');
  return {
    ev, send, shot,
    close: async () => {
      try { await ev('window.close()'); } catch {}
      await wait(1200);
      try { proc.kill(); } catch {}
      await wait(300);
      // 先删 junction 再删临时目录，避免递归删除跟到真实 sources。
      // junction 在 Windows 的 Node 里 isSymbolicLink() 为 false，只能靠非递归 rm 删链接本身
      if (!keepUserData) {
        try { if (fs.existsSync(link)) fs.rmSync(link, { recursive: false, force: true }); } catch {}
        try { fs.rmSync(UD, { recursive: true, force: true }); } catch {}
      }
    },
  };
}

module.exports = { openApp, wait, out, ROOT };
