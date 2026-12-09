/* 拖动稳定性：40 次移动，窗口尺寸必须完全不漂移 */
(async function () {
  const out = { sizes: [], moves: 0 };
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  await MU.mini.open();
  await wait(600);
  const b = await api.mini.info();
  out.start = { w: b.w, h: b.h, x: b.x, y: b.y };

  const seen = new Set();
  for (let i = 1; i <= 40; i++) {
    // 来回晃，覆盖四个方向
    const dx = Math.round(18 * Math.sin(i / 3));
    const dy = Math.round(9 * Math.cos(i / 2));
    await api.mini.move(b.x - 60 + dx * 2, b.y - 30 + dy * 2);
    await wait(45);
    const s = await api.mini.info();
    seen.add(`${s.w}x${s.h}`);
    out.moves++;
  }
  out.sizes = [...seen];

  const a = await api.mini.info();
  out.end = { w: a.w, h: a.h };
  out.stable = out.sizes.length === 1;
  // 松手提交位置，看主窗口有没有记下
  api.mini.commit();
  await wait(300);
  out.savedPos = { x: MU.state.mini.x, y: MU.state.mini.y };

  await api.mini.move(out.start.x, out.start.y);
  await wait(200);
  await MU.mini.close();
  MU.state.mini = Object.assign({}, MU.state.mini, { on: false, w: 340, x: null, y: null });
  MU.store.save();
  return out;
})();
