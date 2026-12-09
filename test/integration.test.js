/* integration tests for the party room server and the source plugin host */
'use strict';

const { PartyServer } = require('../electron/party-server');
const { SourceHost } = require('../electron/source-host');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) pass++;
  else {
    fail++;
    console.log('  FAIL:', name, extra === undefined ? '' : JSON.stringify(extra));
  }
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function testParty() {
  const server = new PartyServer();
  const info = await server.start(0);
  ok('party: listening', info.port > 0, info);

  const received = [];
  const ws1 = new WebSocket('ws://127.0.0.1:' + info.port);
  await new Promise((res, rej) => {
    ws1.addEventListener('open', res);
    ws1.addEventListener('error', rej);
    setTimeout(rej, 3000);
  });
  ok('party: socket open', ws1.readyState === 1);

  ws1.addEventListener('message', (e) => received.push(JSON.parse(e.data)));
  await wait(120);
  ok('party: hello received', received.some((m) => m.type === 'hello'), received.map((m) => m.type));

  // second client should trigger a members broadcast
  const ws2 = new WebSocket('ws://127.0.0.1:' + info.port);
  await new Promise((res) => ws2.addEventListener('open', res));
  await wait(150);

  const got = [];
  ws2.addEventListener('message', (e) => got.push(JSON.parse(e.data)));
  ws1.send(JSON.stringify({ type: 'state', data: { title: '测试曲目', position: 12.5, playing: true }, from: 'host' }));
  await wait(200);

  const stateMsg = got.find((m) => m.type === 'state');
  ok('party: state relayed to peer', !!stateMsg, got.map((m) => m.type));
  ok('party: payload intact', stateMsg && stateMsg.data && stateMsg.data.title === '测试曲目', stateMsg && stateMsg.data);
  ok('party: sender excluded', !received.filter((m) => m.type === 'state').length, 'sender should not echo');

  ws1.close();
  ws2.close();
  await wait(150);
  server.stop();
  ok('party: stopped', server.port === 0);
}

async function testSources() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muonium-src-'));
  const script = `
    module.exports = {
      name: '测试源',
      version: '0.1',
      async search(keyword) {
        return { list: [
          { id: 'a1', title: keyword + ' 结果一', artist: '歌手A', album: '专辑X', duration: 180 },
          { id: 'a2', title: keyword + ' 结果二', artist: '歌手B', duration: 200 }
        ] };
      },
      async getUrl(song) { return 'https://example.com/' + song.id + '.mp3'; },
      async getLyric() { return '[00:01.00]<00:01.00>逐<00:01.40>字'; }
    };
  `;
  fs.writeFileSync(path.join(dir, 'demo-source.js'), script, 'utf8');

  // a hostile/broken script must not take the host down
  fs.writeFileSync(path.join(dir, 'broken.js'), 'module.exports = ;', 'utf8');

  const host = new SourceHost(dir);
  const list = await host.loadAll();
  ok('source: one valid loaded', list.length === 1, list);
  ok('source: name parsed', list[0] && list[0].name === '测试源', list[0]);

  const results = await host.search('晴天');
  ok('source: search count', results.length === 2, results.length);
  ok('source: normalized title', results[0] && results[0].title === '晴天 结果一', results[0]);
  ok('source: artist kept', results[0] && results[0].artist === '歌手A');
  ok('source: duration numeric', results[0] && results[0].duration === 180);

  const url = await host.getUrl('demo-source', results[0]);
  ok('source: url resolved', url && typeof url.url === 'string' && url.url.startsWith('https://'), JSON.stringify(url));

  const lyric = await host.getLyric('demo-source', results[0]);
  ok('source: lyric returned', Boolean(lyric) && typeof lyric.lyric === 'string' && lyric.lyric.includes('<00:01.00>'), JSON.stringify(lyric));
  ok('source: credits default empty', Array.isArray(lyric.credits) && lyric.credits.length === 0, JSON.stringify(lyric.credits));

  // invalid source id
  let threw = false;
  try {
    await host.getUrl('nope', results[0]);
  } catch {
    threw = true;
  }
  ok('source: unknown id rejects', threw);

  fs.rmSync(dir, { recursive: true, force: true });

  // 音质透传 + 双语歌词合并
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'muonium-meta-'));
  fs.writeFileSync(
    path.join(dir2, 'meta-source.js'),
    `module.exports = {
      name: '音质源',
      async search() { return { list: [{ id: 'q1', title: '无损曲' }] }; },
      async getUrl() {
        return { url: 'https://example.com/q1.flac', quality: '无损', bitrate: 1061000, format: 'flac', size: 48083401 };
      },
      async getLyric() {
        return {
          lyric: '[00:01.00]hello\\n[00:04.00]world',
          tlyric: '[00:01.00]你好\\n[00:04.06]世界',
          credits: [{ role: '作词', name: '黄家驹' }, { role: '作曲', name: '黄家驹' }]
        };
      }
    };`,
    'utf8'
  );
  const host2 = new SourceHost(dir2);
  await host2.loadAll();
  const meta = await host2.getUrl('meta-source', { id: 'q1' });
  ok('meta: url kept', meta.url === 'https://example.com/q1.flac', JSON.stringify(meta));
  ok('meta: quality label', meta.quality === '无损', meta.quality);
  ok('meta: bitrate number', meta.bitrate === 1061000, meta.bitrate);
  ok('meta: format kept', meta.format === 'flac', meta.format);

  const bilingual = await host2.getLyric('meta-source', { id: 'q1' });
  const bl = String(bilingual.lyric).split('\n');
  ok('meta: 译文已合并为副行', bl.length === 4, bl.length);
  ok('meta: 原文保留', bl[0] === '[00:01.00]hello', bl[0]);
  ok('meta: 译文内容', bl[1] === '[00:01.00]你好', bl[1]);
  ok('meta: 容差内也能配对', bl[3] === '[00:04.00]世界', bl[3]);
  ok('meta: credits 原样透传', bilingual.credits.length === 2 && bilingual.credits[0].role === '作词', JSON.stringify(bilingual.credits));

  fs.rmSync(dir2, { recursive: true, force: true });
}

async function testLxCompat() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muonium-lx-'));
  // a script shaped like lx-music-desktop plugins
  const lxScript = `
    const { EVENT_NAMES, request, utils } = lx;
    module.exports = {
      name: 'LX 兼容源',
      version: '2.0.0',
      async search(keyword, page) {
        return { list: [
          { songmid: 'x1', name: keyword + ' · 一号', singer: 'LX歌手', albumName: 'LX专辑', interval: '03:20', img: 'https://example.com/c.jpg' },
          { songmid: 'x2', name: keyword + ' · 二号', singer: 'LX歌手2', albumName: '', interval: '04:05' }
        ] };
      },
      async musicUrl({ musicInfo, quality }) {
        return { type: quality, url: 'https://example.com/' + musicInfo.songmid + '.mp3' };
      },
      async lyric({ musicInfo }) {
        return { lyric: '[00:01.00]整行歌词', lxlyric: '[00:01.00]<00:01.00>逐<00:01.50>字' };
      }
    };
  `;
  fs.writeFileSync(path.join(dir, 'lx-source.js'), lxScript, 'utf8');

  const host = new SourceHost(dir);
  const list = await host.loadAll();
  ok('lx: loaded', list.length === 1, list);
  ok('lx: name', list[0] && list[0].name === 'LX 兼容源', list[0]);

  const results = await host.search('稻香');
  ok('lx: search count', results.length === 2, results.length);
  ok('lx: songmid -> id', results[0] && results[0].id === 'x1', results[0]);
  ok('lx: singer -> artist', results[0] && results[0].artist === 'LX歌手', results[0]);
  ok('lx: albumName -> album', results[0] && results[0].album === 'LX专辑', results[0]);
  ok('lx: interval "03:20" -> 200s', results[0] && results[0].duration === 200, results[0] && results[0].duration);
  ok('lx: img -> cover', results[0] && results[0].cover.includes('c.jpg'), results[0]);
  ok('lx: second duration', results[1] && results[1].duration === 245, results[1] && results[1].duration);

  const url = await host.getUrl('lx-source', results[0]);
  ok('lx: musicUrl adapted', url && url.url === 'https://example.com/x1.mp3', JSON.stringify(url));

  const lyric = await host.getLyric('lx-source', results[0]);
  ok('lx: lxlyric preferred (word level)', Boolean(lyric) && typeof lyric.lyric === 'string' && lyric.lyric.includes('<00:01.00>'), JSON.stringify(lyric));

  // the resulting lyric must parse as word-level
  fs.rmSync(dir, { recursive: true, force: true });
}

(async () => {
  await testParty();
  await testSources();
  await testLxCompat();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error('test crashed:', err);
  process.exit(1);
});
