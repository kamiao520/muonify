/* E2E：音源插件 → 搜索 → 取流 → 播放 → 歌词
   由 `--run=` 注入到渲染进程执行，返回值会打到主进程控制台。 */
(async () => {
  const out = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    // 1. 重新扫描插件目录
    const list = await MU.sources.init(true);
    out.sources = list.map((s) => s.id + (s.native ? '(native)' : ''));
    if (!list.length) {
      out.fail = '没有加载到任何音源';
      return out;
    }

    // 2. 搜索
    const results = await MU.sources.search('海阔天空 BEYOND');
    out.count = results.length;
    if (!results.length) {
      out.fail = '搜索无结果';
      return out;
    }
    out.first = `${results[0].title} - ${results[0].artist}`;

    // 3. 优先挑免费曲目
    const target = results.find((r) => r.raw && r.raw.payType === 0) || results[0];
    out.target = `${target.title} - ${target.artist}`;

    // 4. 取流 + 播放
    await MU.sources.play(target, [target]);
    for (let i = 0; i < 40 && !(MU.player.current && MU.player.current.url); i++) await wait(250);

    // 等元数据就绪（duration 要等浏览器解析到流长度）
    const a = MU.player.audio;
    for (let i = 0; i < 30 && !(a.duration > 0); i++) await wait(200);

    out.urlSet = Boolean(MU.player.current && MU.player.current.url);
    out.url = MU.player.current ? String(MU.player.current.url || '').slice(0, 70) : null;
    out.readyState = a.readyState;
    out.playing = MU.player.playing;
    out.t = +a.currentTime.toFixed(2);
    out.dur = +(a.duration || 0).toFixed(2);
    out.errCode = a.error ? a.error.code : 0;
    out.cover = (MU.player.current && MU.player.current.coverUrl) || '';

    // 5. 歌词
    const raw = (MU.player.current && MU.player.current.lyricsRaw) || '';
    out.lyricLines = raw ? raw.split('\n').length : 0;
    out.lyricHasWords = /<\d{1,3}:\d{1,2}/.test(raw);
    if (raw) out.lyricSample = raw.split('\n').filter((l) => /<\d{1,3}:\d{1,2}/.test(l))[0] || '';

    // 6. 再等两秒确认时间在走
    await wait(2200);
    out.tAfter = +MU.player.audio.currentTime.toFixed(2);
    out.advanced = out.tAfter > out.t;
  } catch (e) {
    out.fail = (e && e.message) || String(e);
  }
  return out;
})()
