/* 把不透明度拖到 50，检查滑块位置与数值是否对齐 */
(async function () {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  MU.mini.settings();
  await wait(250);

  const ranges = [...document.querySelectorAll('.settings input[type=range]')];
  const op = ranges[1];
  op.value = '50';
  op.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(120);

  const r = op.getBoundingClientRect();
  const track = { left: r.left, width: r.width };
  return {
    label: document.querySelectorAll('.settings .num')[1].textContent,
    fill: op.style.getPropertyValue('--fill'),
    thumbAtPctOfTrack: ((50 - Number(op.min)) / (Number(op.max) - Number(op.min))) * 100,
    trackWidth: Math.round(track.width),
    savedOpacity: MU.state.mini.opacity,
  };
})();
