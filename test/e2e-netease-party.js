/* 网易云原生一起听端到端：建房 → 房间状态 → 解散。
   用法：node test/e2e-netease-party.js
   注意：会使用本机真实网易云登录态，建完会立即解散。 */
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

const UD = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'Temp', 'muonium-netease-party');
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
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9252', '--user-data-dir=' + UD], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try { const l = await (await fetch('http://127.0.0.1:9252/json')).json(); page = l.find((t) => t.type === 'page'); if (page) break; } catch {}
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

  const setup = await ev(`(async () => {
    MU.sources.setActive('netease');
    await new Promise(r => setTimeout(r, 1200));
    const track = {
      id: 'src:netease:1945895728',
      sourceId: 'netease',
      title: '一起听测试曲目',
      artist: '测试歌手',
      album: '',
      cover: '',
      duration: 180,
      raw: { id: 1945895728 },
    };
    MU.player.queue = [track];
    MU.player.index = 0;
    MU.player.current = track;
    if (MU.nav && MU.nav.go) MU.nav.go('party');
    else document.querySelector('.rail__item[data-view="party"]').click();
    await new Promise(r => setTimeout(r, 2000));
    return {
      hasCreate: !!([...document.querySelectorAll('button')].find(b => /开一个房间/.test(b.textContent))),
      account: MU.neParty && MU.neParty.snapshot().account,
    };
  })()`);
  out('setup', JSON.stringify(setup));
  check(setup && setup.hasCreate, '网易云页面出现建房按钮', setup);

  const created = await ev(`(async () => {
    const btn = [...document.querySelectorAll('button')].find(b => /开一个房间/.test(b.textContent));
    if (!btn) return { err: '没有建房按钮' };
    btn.click();
    await new Promise(r => setTimeout(r, 3500));
    const s = MU.neParty.snapshot();
    const state = s.state || {};
    const cmd = state.playCommand || {};
    return {
      active: s.active,
      role: s.role,
      roomId: s.roomId,
      invite: s.invite,
      members: s.members,
      error: s.error,
      panel: (document.querySelector('.party-panel') || {}).textContent || '',
      target: String(cmd.targetSongId || ''),
      playStatus: cmd.playStatus || '',
      playlistIds: state.playlistIds || [],
    };
  })()`);
  out('created', JSON.stringify(created));
  check(created && created.active === true, '房间已创建', created);
  check(created && created.role === 'host', '当前身份是房主', created && created.role);
  check(created && /^netease:/.test(created.invite || ''), '邀请码格式正确', created && created.invite);
  check(created && created.target === '1945895728', '房间已同步当前曲目', created && created.target);
  check(
    created && Array.isArray(created.playlistIds) && created.playlistIds.map(String).includes('1945895728'),
    '房间歌单已同步',
    created && created.playlistIds
  );
  check(created && Array.isArray(created.members) && created.members.length >= 1, '房内能看到成员', created && created.members);
  check(created && /解散房间/.test(created.panel || ''), '页面显示解散按钮', created && created.panel);
  await shot('netease-party-room');

  const left = await ev(`(async () => {
    const btn = [...document.querySelectorAll('button')].find(b => /解散房间/.test(b.textContent));
    if (!btn) return { err: '没有解散按钮' };
    btn.click();
    await new Promise(r => setTimeout(r, 2200));
    const s = MU.neParty.snapshot();
    return { active: s.active, role: s.role, roomId: s.roomId, panel: (document.querySelector('.party-panel') || {}).textContent || '' };
  })()`);
  out('left', JSON.stringify(left));
  check(left && left.active === false, '房间已解散', left);
  check(left && /开一个房间/.test(left.panel || ''), '解散后回到建房入口', left && left.panel);

  out('完成', failed ? 'failed' : 'ok');
  try { proc.kill(); } catch {}
  await wait(400);
  process.exit(failed ? 1 : 0);
})();
