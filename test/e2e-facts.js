/* 验证歌词页信息列表：标签与取值是否成对、顺序是否正确 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await MU.sources.init(true);
    const results = await MU.sources.search('Big Big World Emilia');
    const target = results.find((s) => /Big Big World/i.test(s.title)) || results[0];
    await MU.sources.play(target, [target]);
    for (let i = 0; i < 40 && !(MU.player.current && MU.player.current.credits); i++) await wait(250);
    await wait(500);

    const t = MU.player.current;
    out.credits = t && t.credits;
    out.language = t && t.language;
    out.rawLanguage = t && t.raw && t.raw.language;
    out.rawKeys = t && t.raw ? Object.keys(t.raw).slice(0, 14) : null;
    MU.lyricsView.openStage();
    await wait(900);

    const host = document.querySelector('#lyr-facts');
    out.rowCount = host ? host.children.length / 2 : 0;
    const rows = [];
    if (host) {
      for (let i = 0; i + 1 < host.children.length; i += 2) {
        rows.push(`${host.children[i].textContent}=${host.children[i + 1].textContent}`);
      }
    }
    out.rows = rows;
    out.gridCols = host ? getComputedStyle(host).gridTemplateColumns : null;
    out.subLines = document.querySelectorAll('.lyr-line__sub').length;
    out.lyricLines = document.querySelectorAll('.lyr-line').length;
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  }
  return out;
})()
