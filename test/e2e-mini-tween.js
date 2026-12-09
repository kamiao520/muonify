/* 主窗口侧：验证悬浮窗展开/收起时高度是补间过去的，不是一把跳到位 */
(async function () {
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};

  await MU.mini.open({ w: 340, lyrics: true, x: 200, y: 200 });
  await wait(600);
  const before = await api.mini.info();
  out.before = { h: before.h, w: before.w, y: before.y };

  // 采样展开过程中的高度曲线
  api.mini.expand(true);
  const rise = [];
  for (let i = 0; i < 12; i++) {
    const i2 = await api.mini.info();
    rise.push(i2.h);
    await wait(25);
  }
  out.rise = rise;
  await wait(400);
  out.expanded = (await api.mini.info()).h;

  api.mini.expand(false);
  const fall = [];
  for (let i = 0; i < 12; i++) {
    const i3 = await api.mini.info();
    fall.push(i3.h);
    await wait(25);
  }
  out.fall = fall;
  await wait(400);
  const after = await api.mini.info();
  out.after = { h: after.h, y: after.y };
  // 底边锚定：展开/收起后窗口底边应基本不动
  out.bottomBefore = before.y + before.h;
  out.bottomAfter = after.y + after.h;

  await api.mini.close();
  MU.state.mini = Object.assign({}, MU.state.mini, { on: false });
  MU.store.save();
  return out;
})();
