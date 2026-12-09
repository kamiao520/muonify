/* 瀑布 / 词云 / 提词 / 影院：底部播放条默认藏起来，贴底才浮出，移开一会儿收 */
(async function () {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (s) => document.querySelector(s);
  const lrc = ['[00:00.00]灰色的天 你在身边','[00:04.00]把所有的遗憾都留在昨天','[00:08.00]风把云吹散 又吹回来'].join('\n');
  const track = { id: 'e2e-transport', title: 'Say I Am You', artist: 'The Weepies', album: 'x', duration: 214, lyricsRaw: lrc, lyricsSource: 'test' };
  MU.player.current = track;
  MU.bus.emit('player:track', track);
  await wait(200);
  MU.lyricsView.openStage();
  await wait(300);

  const show = async (y) => q('.lyr').dispatchEvent(new MouseEvent('mousemove', { clientX: 600, clientY: y, bubbles: true }));
  const out = {};

  for (const st of ['cascade', 'cloud', 'tele', 'cinema']) {
    MU.lyricsView.setStyle(st);
    await wait(200);
    // 打开时会亮一会儿，这里先等它自己收掉
    await wait(1900);
    const hidden = getComputedStyle(q('.lyr__transport')).opacity;

    await show(window.innerHeight - 20);
    await wait(260);
    const shown = getComputedStyle(q('.lyr__transport')).opacity;

    await show(Math.round(window.innerHeight / 2));
    await wait(250);
    const stillVisible = getComputedStyle(q('.lyr__transport')).opacity;
    await wait(900);
    const afterIdle = getComputedStyle(q('.lyr__transport')).opacity;

    out[st] = { hidden, shown, stillVisible, afterIdle };
  }
  MU.lyricsView.setStyle('classic');
  MU.lyricsView.close();
  return out;
})();
