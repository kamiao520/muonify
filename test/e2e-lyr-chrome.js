/* 歌词页顶部条：贴到上缘浮出、移开收走；全屏键能进能出 */
(async function () {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const api = window.muonium;
  const out = {};
  const q = (s) => document.querySelector(s);
  const chrome = () => q('.lyr').classList.contains('is-chrome');

  const lrc = [
    '[00:00.00]灰色的天 你在身边',
    '[00:04.00]把所有的遗憾都留在昨天',
    '[00:08.00]风把云吹散 又吹回来',
    '[00:12.00]我在原地等一个答案',
  ].join('\n');

  const track = {
    id: 'test-lyr-chrome', title: 'Say I Am You', artist: 'The Weepies',
    album: 'Say I Am You', duration: 214, lyricsRaw: lrc, lyricsSource: 'test',
  };
  MU.player.current = track;
  MU.bus.emit('player:track', track);
  await wait(200);
  MU.lyricsView.openStage();
  await wait(400);

  out.openShowsBar = chrome();          // 打开时先亮一会儿
  await wait(2000);
  out.autoHid = !chrome();              // 1.8s 后自己收

  // 鼠标贴到上缘
  q('.lyr').dispatchEvent(new MouseEvent('mousemove', { clientX: 600, clientY: 40, bubbles: true }));
  await wait(260);
  out.hoverTopShows = chrome();
  out.barOpacity = getComputedStyle(q('.lyr__top')).opacity;

  // 移到中间
  q('.lyr').dispatchEvent(new MouseEvent('mousemove', { clientX: 600, clientY: 700, bubbles: true }));
  await wait(300);
  out.hoverMidStill = chrome();          // 900ms 内还不收
  await wait(900);
  out.idleHides = !chrome();

  // 全屏键
  const st0 = await api.getWindowState();
  out.before = !!st0.fullscreen;
  q('#lyr-full').click();
  await wait(900);
  out.afterEnter = !!(await api.getWindowState()).fullscreen;
  out.iconEnter = q('#lyr-full use').getAttribute('href');
  q('#lyr-full').click();
  await wait(900);
  out.afterExit = !!(await api.getWindowState()).fullscreen;
  out.iconExit = q('#lyr-full use').getAttribute('href');

  MU.lyricsView.close();
  return out;
})();
