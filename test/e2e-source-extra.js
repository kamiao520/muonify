/* 五家之外装的插件，也要出现在音源条里（插件通道是开放的） */
(async function () {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  if (!MU.sources || !MU.sources.state.list.length) await MU.sources.init(true);
  // 假装装了一个不在五家里的源
  MU.sources.state.list.push({ id: 'ytmusic', name: 'YT Music', version: '1', native: false, hasLogin: false, brand: null });
  MU.SourcePanel.open();
  await wait(1200);
  const tabs = [...document.querySelectorAll('.srctab')].map((b) => ({
    id: b.dataset.id,
    w: Math.round(b.getBoundingClientRect().width),
  }));
  // 点它，看卡片标题
  const t = [...document.querySelectorAll('.srctab')].find((b) => b.dataset.id === 'ytmusic');
  if (t) t.click();
  await wait(500);
  const out = {
    tabIds: tabs.map((x) => x.id),
    count: tabs.length,
    cardName: (document.querySelector('.srccard__name') || {}).textContent,
    cardSub: (document.querySelector('.srccard__sub') || {}).textContent,
    bodyLead: (document.querySelector('.srccard__howlead') || {}).textContent,
  };
  document.querySelector('.srcpanel-layer') && document.querySelector('.srcpanel-layer').remove();
  MU.sources.state.list.pop();
  return out;
})();
