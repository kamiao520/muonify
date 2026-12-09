const plugin = require('./kugou.native.cjs');

(async () => {
  console.log('插件:', plugin.name, plugin.version);

  const res = await plugin.search('海阔天空 BEYOND');
  console.log('搜索结果数:', res.list.length);
  console.log('首条:', JSON.stringify(res.list[0], null, 1));

  const free = res.list.find((s) => s.payType === 0) || res.list[0];
  console.log('\n取流目标:', free.title, '-', free.artist, '| payType=', free.payType);
  try {
    const url = await plugin.getUrl(free);
    console.log('URL:', url.slice(0, 110) + '...');
    console.log('协议:', new URL(url).protocol, '| host:', new URL(url).hostname);
  } catch (e) {
    console.log('取流失败:', e.message);
  }

  console.log('\n歌词:');
  const lrc = await plugin.getLyric(free);
  if (!lrc) {
    console.log('  无');
  } else {
    const lines = lrc.split('\n');
    console.log('  行数:', lines.length, '| 总长:', lrc.length);
    console.log('  前 5 行:');
    lines.slice(0, 5).forEach((l) => console.log('   ', JSON.stringify(l.slice(0, 90))));
    // 校验是否符合 Muonium 的增强 LRC 语法
    const tagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/;
    const wordRe = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
    const withWords = lines.filter((l) => tagRe.test(l) && (l.match(wordRe) || []).length > 1);
    console.log('  逐字行数:', withWords.length);
    if (withWords.length) console.log('  逐字样例:', JSON.stringify(withWords[1].slice(0, 120)));
  }
})();
