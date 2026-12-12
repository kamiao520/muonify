/* 各音源的「发现 + 喜欢」链路验证：
   - 插件能力标记（hasDiscovery/hasLiked/hasLike）
   - 每个音源的发现四块（榜单/每日推荐/热搜/推荐歌单）
   - 在线行的平台心形、在线「我喜欢」页
   - 未登录时的写操作要给出可读提示，且绝不真的写账号（只对未登录音源试写） */
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const spawnEnv = Object.assign({}, process.env);
delete spawnEnv.ELECTRON_RUN_AS_NODE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (...a) => process.stdout.write('RESULT ' + a.join(' ') + '\n');

(async () => {
  const proc = spawn(ELECTRON, ['.', '--remote-debugging-port=9231'], { cwd: ROOT, stdio: 'ignore', env: spawnEnv });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9231/json')).json();
      page = list.find((t) => t.type === 'page');
      if (page) break;
    } catch {}
    await wait(500);
  }
  if (!page) {
    out('连不上 CDP');
    proc.kill();
    return;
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
  const ev = (expr) =>
    new Promise((res) => {
      const id = ++seq;
      pend.set(id, (m) => res(m && m.result && m.result.result ? m.result.result.value : null));
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
    });

  await wait(6000);

  out('能力标记', JSON.stringify(await ev(`(async () => {
    await MU.sources.init(true);
    return MU.sources.state.list.map(s => ({
      id: s.id, disc: !!s.hasDiscovery, liked: !!s.hasLiked, like: !!s.hasLike,
    }));
  })()`)));

  out('各音源发现', JSON.stringify(await ev(`(async () => {
    const ids = MU.sources.state.list.map(s => s.id);
    const rows = [];
    for (const id of ids) {
      const r = await MU.sources.discovery(id);
      rows.push({
        id,
        ok: r.ok !== false,
        err: r.error || '',
        ranks: (r.ranks || []).length,
        daily: (r.daily || []).length,
        dailyHasSource: !!(r.daily && r.daily[0] && r.daily[0].sourceId),
        hot: (r.hot || []).length,
        rec: (r.recommends || []).length,
      });
    }
    return rows;
  })()`)));

  out('在线喜欢页', JSON.stringify(await ev(`(async () => {
    MU.bus.emit('ui:navigate', 'onlineLiked');
    await new Promise(r => setTimeout(r, 6000));
    return {
      title: (document.querySelector('.view__title') || {}).textContent || '',
      sub: (document.querySelector('.view__sub') || {}).textContent || '',
      sections: [...document.querySelectorAll('.section__title')].map(n => n.textContent),
      rows: document.querySelectorAll('.online-row').length,
      hearts: document.querySelectorAll('.online-row__like').length,
    };
  })()`)));

  out('榜单页心形', JSON.stringify(await ev(`(async () => {
    const r = await MU.sources.discovery('qq');
    const rk = (r.ranks || [])[0];
    if (!rk) return { skip: '没有榜单' };
    MU.bus.emit('ui:navigate', { view: 'onlineList', params: { sourceId: 'qq', listId: 'rank:' + rk.id, name: rk.name, count: 0, sourceName: r.sourceName } });
    await new Promise(res => setTimeout(res, 4500));
    return {
      rank: rk.name,
      rows: document.querySelectorAll('.online-row').length,
      hearts: document.querySelectorAll('.online-row__like').length,
      likedHearts: document.querySelectorAll('.online-row__like.is-liked').length,
    };
  })()`)));

  out('未登录写喜欢', JSON.stringify(await ev(`(async () => {
    const st = await window.muonium.sources.loginStatus('qq');
    if (st && st.loggedIn) return { skip: 'qq 已登录，不做写入测试' };
    const song = { sourceId: 'qq', id: '0027oMO61wWi55', raw: { id: '0027oMO61wWi55', songId: 718475, title: '发如雪' } };
    const r = await window.muonium.sources.likeSong('qq', song, true);
    return { ok: r.ok, error: r.error };
  })()`)));

  await ev('window.close()');
  await wait(1500);
  try {
    proc.kill();
  } catch {}
  process.exit(0);
})().catch((e) => {
  out('FAILED', e && e.message);
  process.exit(1);
});
