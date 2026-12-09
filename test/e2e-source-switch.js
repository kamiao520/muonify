/* 音源面板：切换当前音源 → 存盘 → 搜索只走选中的源 → 切回全部 */
(async function () {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (s) => document.querySelector(s);
  const out = {};

  if (!MU.sources || !MU.sources.state.list.length) await MU.sources.init(true);
  out.installed = MU.sources.state.list.map((s) => s.id);

  const panel = MU.SourcePanel.open();
  await wait(3800);

  // 点「设为当前音源」
  const btns = [...document.querySelectorAll('.srcpanel__actions .srcpanel__btn')];
  const setCur = btns.find((b) => b.textContent === '设为当前音源');
  out.hasSetCurrentButton = !!setCur;
  if (setCur) setCur.click();
  await wait(300);
  out.stateAfterSet = MU.state.sourceActive;
  out.labelNow = [...document.querySelectorAll('.srcpanel__actions .srcpanel__btn')].map((b) => b.textContent);
  out.rowCurrent = [...document.querySelectorAll('.srcpanel__item.is-current')].map((b) => b.dataset.id);

  // 搜索应该只走这个源
  const kw = '晴天';
  const t0 = Date.now();
  const list = await MU.sources.search(kw);
  out.searchCount = list.length;
  out.searchMs = Date.now() - t0;
  out.searchSourceIds = [...new Set(list.map((x) => x.sourceId))];

  // 左列「切回全部音源」
  const back = [...document.querySelectorAll('.srcpanel__sidefoot .srcpanel__install')].find((b) => b.textContent === '切回全部音源');
  out.hasBackButton = !!back;
  if (back) back.click();
  await wait(300);
  out.stateAfterBack = MU.state.sourceActive;

  // 存盘检查
  const persisted = await window.muonium.loadState().catch(() => null);
  out.persistedActive = persisted ? persisted.sourceActive : '(读不到)';

  panel && panel.close();
  await wait(200);
  out.panelClosed = !q('.srcpanel-layer');
  return out;
})();
