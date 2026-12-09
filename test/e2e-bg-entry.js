/* 入口验证：歌词页右上角菜单 → 背景库 → 弹层 */
(async function () {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  try {
    MU.lyricsView.openStage();
  } catch (e) {
    out.stageErr = e.message;
  }
  await wait(1000);
  out.hasPicker = !!document.querySelector('#lyr-bgpick');
  out.menuItems = [...document.querySelectorAll('.lyr__bgpick-item')].map((b) => b.dataset.mode);
  const lib = [...document.querySelectorAll('.lyr__bgpick-item')].find((b) => b.dataset.mode === 'lib');
  if (lib) {
    lib.click();
    await wait(1300);
  }
  out.layer = !!document.querySelector('.bglib-layer');
  out.cards = document.querySelectorAll('.bglib-layer .bgcard').length;
  out.acts = [...document.querySelectorAll('.bglib-layer .bglib__act')].map((b) => b.textContent);
  return out;
})();
