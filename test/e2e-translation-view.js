/* 用内置双语示例曲验证翻译副行渲染 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    if (!MU.library.lib.tracks.length) MU.library.loadDemo();
    await wait(500);
    const list = MU.library.lib.tracks;
    out.demoCount = list.length;
    MU.views.playTrackIn(list[0], list);
    for (let i = 0; i < 40 && !(MU.player.current && MU.player.current.url); i++) await wait(250);
    await wait(1200);
    MU.lyricsView.openStage();
    await wait(1000);

    const subs = document.querySelectorAll('.lyr-line__sub');
    out.subLines = subs.length;
    out.subSample = Array.from(subs).slice(0, 3).map((e) => e.textContent);
    const doc = MU.lyricsView.doc;
    out.parsed = doc && doc.lines ? doc.lines.length : 0;
    out.withTranslation = doc && doc.lines ? doc.lines.filter((l) => l.translation).length : 0;
    out.linesSample = doc && doc.lines ? doc.lines.slice(0, 2).map((l) => ({ t: l.text, tr: l.translation })) : null;
  } catch (e) { out.fail = (e && e.message) || String(e); }
  return out;
})()
