/* 全屏：按钮 / F11 / Esc / 退出按钮 四条路径都要能进出，布局不能错位 */
(async function () {
  const out = {};
  const api = window.muonium;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const body = document.body;
  const $ = (s) => document.querySelector(s);

  const snap = async (tag) => {
    const s = await api.getWindowState();
    return {
      tag,
      cls: body.classList.contains('is-fullscreen'),
      fullscreen: !!(s && s.fullscreen),
      titlebar: getComputedStyle($('.titlebar')).display,
      rows: getComputedStyle($('#app')).gridTemplateRows,
      exitBtn: !$('#full-exit').hidden,
      maxBtn: getComputedStyle($('#win-max')).display,
      stageH: Math.round($('#stage').getBoundingClientRect().height),
      shellH: Math.round($('.shell').getBoundingClientRect().height),
      appH: Math.round($('#app').getBoundingClientRect().height),
      stageTop: Math.round($('#stage').getBoundingClientRect().top),
      winH: window.innerHeight,
    };
  };

  out.start = await snap('start');

  $('#win-full').click();
  await wait(1200);
  out.byButton = await snap('byButton');

  // Esc 退出
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(1200);
  out.afterEsc = await snap('afterEsc');

  // F11 进入
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', bubbles: true }));
  await wait(1200);
  out.byF11 = await snap('byF11');

  // 右上角退出按钮
  const exit = $('#full-exit');
  if (exit && !exit.hidden) exit.click();
  else $('#win-full').click();
  await wait(1200);
  out.afterExitBtn = await snap('afterExitBtn');

  return out;
})();
