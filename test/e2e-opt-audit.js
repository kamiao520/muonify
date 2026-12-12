/* 优化回归：P0 总线监听不累积、P2 悬浮窗封面缓存有上限、P3 位置落盘降频。
   跑法（本机没有独立 node，用 Electron 内置 Node）：
   $env:ELECTRON_RUN_AS_NODE='1'
   .\node_modules\electron\dist\electron.exe --experimental-websocket test\e2e-opt-audit.js */
'use strict';

const { openApp, wait, out } = require('./rhythm-common');

(async () => {
  const app = await openApp(9233);
  const results = {};

  // P0：进出音乐库 5 次，player:track 监听数不应增长
  const listenerCount = () => app.ev('MU.bus.map.get("player:track").size');
  const base = await listenerCount();
  for (let i = 0; i < 5; i++) {
    await app.ev('MU.bus.emit("ui:navigate", "library")');
    await wait(250);
    await app.ev('MU.bus.emit("ui:navigate", "home")');
    await wait(250);
  }
  const after = await listenerCount();
  results.bus = { base, after, leaked: after - base };

  // P2：10 首不同歌的封面 data URL，缓存应停在 8
  results.miniCovers = await app.ev(`(() => {
    const old = MU.player.current;
    for (let i = 0; i < 10; i++) {
      MU.player.current = { id: '__cover' + i, title: 't', cover: { mime: 'image/jpeg', data: new Uint8Array([1, 2, 3, 4]) } };
      MU.mini.payload();
    }
    MU.player.current = old;
    const cache = MU.mini._coverCache;
    return { size: cache ? cache.size : -1, keys: cache ? Array.from(cache.keys()) : [] };
  })()`);

  // P3：播放中位置落盘应为 20 秒一次（stub 掉显式 save 调用计数）
  results.persist = await app.ev(`(() => {
    const oldSave = MU.store.save;
    const oldCur = MU.player.current;
    const oldLoaded = MU.player._loadedId;
    const oldPlaying = MU.player.playing;
    const oldAt = MU.player._lastPersistAt;
    let saves = 0;
    MU.store.save = function () { saves += 1; };
    MU.player.current = { id: '__persist', duration: 300 };
    MU.player._loadedId = '__persist';
    MU.player.playing = true;
    MU.player._lastPersistAt = performance.now() - 6000;
    MU.player.emitTime(true);
    const at6s = saves;
    MU.player._lastPersistAt = performance.now() - 21000;
    MU.player.emitTime(true);
    const at21s = saves;
    MU.store.save = oldSave;
    MU.player.current = oldCur;
    MU.player._loadedId = oldLoaded;
    MU.player.playing = oldPlaying;
    MU.player._lastPersistAt = oldAt;
    return { at6s, at21s };
  })()`);

  out(JSON.stringify(results));
  const pass =
    results.bus.leaked === 0 &&
    results.miniCovers.size === 8 &&
    results.miniCovers.keys[0] === '__cover2' &&
    results.persist.at6s === 0 &&
    results.persist.at21s === 1;
  out(pass ? 'PASS' : 'FAIL');
  await app.close();
  process.exit(pass ? 0 : 1);
})().catch((e) => {
  out('FAILED', e && e.message);
  process.exit(1);
});
