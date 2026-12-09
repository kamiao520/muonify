/* 中文歌：制作信息应齐全，且不误删歌词 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);
    const results = await MU.sources.search('海阔天空 BEYOND');
    const target = results.find((s) => /海阔天空/i.test(s.title)) || results[0];
    await MU.sources.play(target, [target]);
    for (let i = 0; i < 40 && !(MU.player.current && MU.player.current.credits); i++) await wait(250);
    await wait(500);
    const t = MU.player.current;
    out.credits = t && t.credits;
    MU.lyricsView.openStage();
    await wait(900);
    const host = document.querySelector('#lyr-facts');
    const rows = [];
    if (host) for (let i = 0; i + 1 < host.children.length; i += 2) rows.push(`${host.children[i].textContent}=${host.children[i + 1].textContent}`);
    out.rows = rows;
    out.lyricLines = document.querySelectorAll('.lyr-line').length;
    out.firstLine = (document.querySelector('.lyr-line__main') || {}).textContent;
  } catch (e) { out.fail = (e && e.message) || String(e); }
  return out;
})()
