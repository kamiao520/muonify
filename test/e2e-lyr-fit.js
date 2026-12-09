/* 提词：长句必须一行放下；词云：切句时行高不变（不引发重排） */
(async function () {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (s) => document.querySelector(s);
  const lrc = [
    '[00:00.00]短句',
    '[00:04.00]这一句特别特别长用来测试提词版式的字号自适应到底能不能把它压进一行里面去',
    '[00:08.00]中等长度的一句歌词在这里',
  ].join('\n');
  const track = { id: 'e2e-fit', title: 'Say I Am You', artist: 'The Weepies', album: 'x', duration: 214, lyricsRaw: lrc, lyricsSource: 'test' };
  MU.player.current = track;
  MU.bus.emit('player:track', track);
  await wait(200);
  MU.lyricsView.openStage();
  await wait(300);
  const out = {};

  // ---- 提词 ----
  MU.lyricsView.setStyle('tele');
  await wait(400);
  MU.lyricsView.updateLineStates(1);
  await wait(200);
  const row = document.querySelectorAll('.lyr-line')[1];
  const main = row.querySelector('.lyr-line__main');
  out.tele = {
    fontSize: getComputedStyle(main).fontSize,
    need: main.scrollWidth,
    avail: row.clientWidth,
    fitsOneLine: main.scrollWidth <= row.clientWidth + 1,
    rowH: Math.round(row.getBoundingClientRect().height),
    lines: Math.round(main.getBoundingClientRect().height / parseFloat(getComputedStyle(main).lineHeight)),
  };

  // ---- 词云：切句前后行高是否一致 ----
  MU.lyricsView.setStyle('cloud');
  await wait(500);
  const rows = [...document.querySelectorAll('.lyr-line')];
  const h0 = rows.map((r) => Math.round(r.getBoundingClientRect().height));
  MU.lyricsView.updateLineStates(0);
  await wait(120);
  const h1 = rows.map((r) => Math.round(r.getBoundingClientRect().height));
  MU.lyricsView.updateLineStates(1);
  await wait(120);
  const h2 = rows.map((r) => Math.round(r.getBoundingClientRect().height));
  out.cloud = { sameAfterSwitch: JSON.stringify(h0) === JSON.stringify(h2), h0, h2 };

  MU.lyricsView.setStyle('classic');
  MU.lyricsView.close();
  return out;
})();
