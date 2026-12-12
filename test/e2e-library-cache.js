/* P1 本地库缓存回归：
   第一次启动逐首解析并落缓存；第二次启动应全部命中；改 mtime 后只重解析那一首。
   跑法同 test/e2e-opt-audit.js。 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openApp, wait, out } = require('./rhythm-common');

const PORT = 9244;
const UD = path.join(os.tmpdir(), 'muonium-e2e-' + PORT);
const LIB = path.join(os.tmpdir(), 'muonium-e2e-library-' + PORT);
const CACHE = path.join(UD, 'library-cache.json');

/* 造一个带内嵌封面的最小 ID3v2.3 文件：只用来解析标签，不用于播放 */
function id3Fixture() {
  const frame = (id, body) => {
    const h = Buffer.alloc(10);
    h.write(id, 0, 'latin1');
    h.writeUInt32BE(body.length, 4);
    return Buffer.concat([h, body]);
  };
  const text = (s) => Buffer.concat([Buffer.from([0]), Buffer.from(s, 'utf8')]);
  // 1x1 透明 PNG
  const png = Buffer.from(
    '89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8CFC0F01F00050001FF89993D1D0000000049454E44AE426082',
    'hex'
  );
  const apic = Buffer.concat([
    Buffer.from([0]),
    Buffer.from('image/png', 'latin1'),
    Buffer.from([0]),
    Buffer.from([3, 0]),
    png,
  ]);
  const body = Buffer.concat([frame('TIT2', text('缓存测试曲')), frame('TPE1', text('测试歌手')), frame('APIC', apic)]);
  const size = body.length;
  const sync = Buffer.from([(size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127]);
  return Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([3, 0, 0]), sync, body, Buffer.alloc(1024)]);
}

(async () => {
  fs.rmSync(LIB, { recursive: true, force: true });
  fs.mkdirSync(LIB, { recursive: true });
  const wavName = '晨雾 - 钢琴稿.wav';
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'demo', wavName), path.join(LIB, wavName));
  fs.writeFileSync(path.join(LIB, '封面测试.mp3'), id3Fixture());
  fs.writeFileSync(path.join(LIB, '晨雾 - 钢琴稿.lrc'), '[00:00.00]测试歌词\n');

  const app = await openApp(PORT);
  await app.ev(`(() => {
    MU.state.folders = [{ id: 'fd-test', path: ${JSON.stringify(LIB)}, name: '测试库', count: 2 }];
    MU.store.saveNowSync();
  })()`);

  await app.send('Page.reload', {});
  await wait(9000);
  const first = await app.ev(`(() => {
    const s = MU.library.cacheStats();
    const t = MU.library.lib.tracks.find((x) => x.path.endsWith('.mp3'));
    return { s, coverPath: t && t.coverPath, title: t && t.title, count: MU.library.lib.tracks.length };
  })()`);

  let cacheEntries = 0;
  try {
    cacheEntries = Object.keys(JSON.parse(fs.readFileSync(CACHE, 'utf8')).entries || {}).length;
  } catch {}

  await app.send('Page.reload', {});
  await wait(9000);
  const second = await app.ev(`(() => {
    const s = MU.library.cacheStats();
    const t = MU.library.lib.tracks.find((x) => x.path.endsWith('.mp3'));
    const w = MU.library.lib.tracks.find((x) => x.path.endsWith('.wav'));
    return {
      s,
      coverPath: t && t.coverPath,
      coverUrl: t ? MU.tags.coverUrl(t) : '',
      lyrics: w ? w.lyricsRaw : '',
    };
  })()`);

  // 改 mtime：下一轮只应重解析这一首
  const wav = path.join(LIB, wavName);
  const now = new Date();
  fs.utimesSync(wav, now, now);

  await app.send('Page.reload', {});
  await wait(9000);
  const third = await app.ev('MU.library.cacheStats()');

  await app.close();
  fs.rmSync(LIB, { recursive: true, force: true });

  out(JSON.stringify({ first, cacheEntries, second, third }));
  const pass =
    first.count === 2 &&
    first.s.misses === 2 &&
    first.s.entries === 2 &&
    !!first.coverPath &&
    cacheEntries === 2 &&
    second.s.hits === 2 &&
    second.s.misses === 0 &&
    !!second.coverPath &&
    /^media:/.test(second.coverUrl) &&
    /测试歌词/.test(second.lyrics) &&
    third.hits === 1 &&
    third.misses === 1;
  out(pass ? 'PASS' : 'FAIL');
  process.exit(pass ? 0 : 1);
})().catch((e) => {
  out('FAILED', e && e.message);
  try {
    fs.rmSync(LIB, { recursive: true, force: true });
  } catch {}
  process.exit(1);
});
