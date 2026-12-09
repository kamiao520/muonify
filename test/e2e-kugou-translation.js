/* 验证酷狗官方双语歌词在界面上的渲染 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);
    MU.bus.emit('ui:navigate', 'search');
    const results = await MU.sources.search('Big Big World Emilia');
    out.found = results.length;
    const target = results.find((s) => /Big Big World/i.test(s.title)) || results[0];
    out.target = target && `${target.title} - ${target.artist}`;

    await MU.sources.play(target, [target]);
    for (let i = 0; i < 40 && !(MU.player.current && MU.player.current.lyricsRaw); i++) await wait(250);
    await wait(600);

    const doc = MU.lyricsView.doc;
    out.parsedLines = doc && doc.lines ? doc.lines.length : 0;
    out.withTranslation = doc && doc.lines ? doc.lines.filter((l) => l.translation).length : 0;
    out.sample = doc && doc.lines ? doc.lines.slice(9, 12).map((l) => ({ t: l.text.slice(0, 40), tr: l.translation })) : null;

    MU.lyricsView.openStage();
    await wait(1000);
    out.subEls = document.querySelectorAll('.lyr-line__sub').length;
    out.subSample = Array.from(document.querySelectorAll('.lyr-line__sub')).slice(0, 3).map((e) => e.textContent);
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  }
  return out;
})()
