/* 悬浮窗主窗口侧探针：pb-mini 开关、设置面板、真实开窗/关窗往返 */
(async function () {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const api = window.muonium;

  out.hasApi = !!(api && api.mini);
  const btn = document.getElementById('pb-mini');
  out.hasButton = !!btn;
  out.iconUse = btn ? (btn.querySelector('use') || {}).getAttribute?.('href') : null;

  // 设置入口在音源插件下面
  const setBtn = document.getElementById('btn-settings');
  const srcBtn = document.getElementById('btn-sources');
  out.settingsAfterSources = !!(
    setBtn && srcBtn && srcBtn.compareDocumentPosition(setBtn) & Node.DOCUMENT_POSITION_FOLLOWING
  );

  // 开
  await MU.mini.open();
  await wait(700);
  let info = await api.mini.info();
  out.afterOpen = { open: info.open, w: info.w, h: info.h };
  out.btnActive = btn.classList.contains('is-active');
  out.savedOn = !!(MU.state.mini && MU.state.mini.on);

  // 重复开不应报错，也不应变成两个（这里只能验证接口幂等 + 尺寸不变）
  await MU.mini.open();
  await wait(400);
  const info2 = await api.mini.info();
  out.reopenSame = info2.open && Math.abs(info2.w - info.w) <= 6 && Math.abs(info2.h - info.h) <= 6;

  // 改宽度能跟着变
  MU.state.mini.w = 480;
  await api.mini.sync({ w: 480 });
  await wait(400);
  const info3 = await api.mini.info();
  out.resized = { w: info3.w, h: info3.h };

  // 关
  await MU.mini.close();
  await wait(400);
  const info4 = await api.mini.info();
  out.afterClose = { open: info4.open, btnActive: btn.classList.contains('is-active') };

  // 播放条按钮点一下能开、再点能关
  btn.click();
  await wait(800);
  out.btnOpens = (await api.mini.info()).open;
  btn.click();
  await wait(600);
  out.btnCloses = !(await api.mini.info()).open;

  // 歌词开关要能改高度，关掉要能回到原位
  await MU.mini.open();
  await wait(700);
  const h0 = (await api.mini.info()).h;
  MU.mini.lyrics(true);
  await wait(800);
  const h1 = (await api.mini.info()).h;
  MU.mini.lyrics(false);
  await wait(800);
  const h2 = (await api.mini.info()).h;
  out.lyricHeight = { h0, h1, h2, grew: h1 > h0 + 20, restored: Math.abs(h2 - h0) <= 4 };
  await MU.mini.close();
  await wait(300);

  // 还原配置：别把测试用的宽度留在用户设置里
  MU.state.mini = Object.assign({}, MU.state.mini, { w: 340, opacity: 0.96, bg: 1, lyrics: false, on: false });
  MU.store.save();

  // 设置面板结构
  MU.mini.settings();
  await wait(300);
  const modal = document.querySelector('.settings');
  out.settings = {
    exists: !!modal,
    sliders: document.querySelectorAll('.settings input[type=range]').length,
    switches: document.querySelectorAll('.settings .switch').length,
    title: modal ? modal.querySelector('.modal__title').textContent : null,
    sliderFill: [...document.querySelectorAll('.settings input[type=range]')].map((i) => i.style.getPropertyValue('--fill')),
  };
  return out;
})();
