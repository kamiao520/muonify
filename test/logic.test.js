/* logic tests for lyric-parser / tags, runnable with node */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'src', 'js');
global.window = { MU: {} };
for (const f of ['util.js', 'lyric-parser.js']) {
  const code = fs.readFileSync(path.join(root, f), 'utf8');
  new Function('window', 'document', 'performance', code)(
    global.window,
    { createElement: () => ({ style: {} }) },
    { now: () => Date.now() }
  );
}

const P = window.MU.lyricParser;
let pass = 0;
let fail = 0;

function ok(name, cond, extra) {
  if (cond) {
    pass++;
  } else {
    fail++;
    console.log('  FAIL:', name, extra === undefined ? '' : JSON.stringify(extra));
  }
}

/* ---------- 1. plain LRC ---------- */
const plain = `[ti:测试]
[ar:歌手]
[00:01.00]第一行
[00:05.50]第二行
[00:09.25]第三行`;
let doc = P.parse(plain);
ok('plain: synced', doc.synced === true);
ok('plain: line count', doc.lines.length === 3, doc.lines.length);
ok('plain: meta ti', doc.meta.ti === '测试');
ok('plain: first time', Math.abs(doc.lines[0].time - 1) < 0.001, doc.lines[0].time);
ok('plain: second time', Math.abs(doc.lines[1].time - 5.5) < 0.001, doc.lines[1].time);
ok('plain: word level false', doc.wordLevel === false);

/* ---------- 2. multi timestamp ---------- */
const multi = `[00:10.00][01:20.00]重复副歌`;
doc = P.parse(multi);
ok('multi: two entries', doc.lines.length === 2, doc.lines.length);
ok('multi: second time', Math.abs(doc.lines[1].time - 80) < 0.001, doc.lines[1].time);

/* ---------- 3. word-level ---------- */
const wordy = `[00:02.00]<00:02.00>逐<00:02.50>字<00:03.00>歌<00:03.50>词`;
doc = P.parse(wordy);
ok('word: synced', doc.synced);
ok('word: wordLevel true', doc.wordLevel === true);
ok('word: 4 words', doc.lines[0].words.length === 4, doc.lines[0].words.length);
ok('word: text joined', doc.lines[0].text === '逐字歌词', doc.lines[0].text);
ok('word: first t', Math.abs(doc.lines[0].words[0].t - 2) < 0.001);
ok('word: third t', Math.abs(doc.lines[0].words[2].t - 3) < 0.001, doc.lines[0].words[2].t);

/* ---------- 4. translation pairing ---------- */
const trans = `[00:01.00]主句
[00:01.00]Translation line
[00:04.00]第二句`;
doc = P.parse(trans);
ok('trans: 2 lines', doc.lines.length === 2, doc.lines.length);
ok('trans: paired', doc.lines[0].translation === 'Translation line', doc.lines[0].translation);
ok('trans: second empty', doc.lines[1].translation === '');

/* ---------- 5. activeIndex ---------- */
doc = P.parse(plain);
ok('idx: before first', P.activeIndex(doc.lines, 0.2) === -1, P.activeIndex(doc.lines, 0.2));
ok('idx: at first', P.activeIndex(doc.lines, 1.0) === 0);
ok('idx: between', P.activeIndex(doc.lines, 3.0) === 0);
ok('idx: at second', P.activeIndex(doc.lines, 5.5) === 1, P.activeIndex(doc.lines, 5.5));
ok('idx: last', P.activeIndex(doc.lines, 100) === 2);

/* ---------- 6. wordProgress ---------- */
doc = P.parse(wordy);
let wp = P.wordProgress(doc.lines[0], 2.25);
ok('wp: word 0 mid', wp.wordIndex === 0 && wp.ratio > 0.4 && wp.ratio < 0.6, wp);
wp = P.wordProgress(doc.lines[0], 1.5);
ok('wp: before start', wp.wordIndex === 0 && wp.ratio === 0, wp);
wp = P.wordProgress(doc.lines[0], 10);
ok('wp: after end', wp.ratio === 1, wp);

/* ---------- 7. offset ---------- */
const off = `[offset:-500]
[00:02.00]偏移行`;
doc = P.parse(off);
ok('offset: applied', Math.abs(doc.lines[0].time - 1.5) < 0.001, doc.lines[0].time);

/* ---------- 8. unsynced ---------- */
doc = P.parse('只有文字\n没有时间戳');
ok('unsync: not synced', doc.synced === false);
ok('unsync: has lines', doc.lines.length === 2, doc.lines.length);

/* ---------- 9. empty / junk ---------- */
doc = P.parse('');
ok('empty: safe', doc.lines.length === 0 && doc.synced === false);
doc = P.parse(null);
ok('null: safe', doc.lines.length === 0);

/* ---------- 10. guessFromName ---------- */
ok('guess: artist-title', (() => {
  const g = P.guessFromName('01. 周杰伦 - 稻香');
  return g.artist === '周杰伦' && g.title === '稻香';
})(), P.guessFromName('01. 周杰伦 - 稻香'));
ok('guess: plain', P.guessFromName('晴天').title === '晴天');

/* ---------- 11. ID3v2 parsing (constructed) ---------- */
global.window.document = {
  createElement: () => ({ style: {}, getContext: () => null }),
};
const tagsCode = fs.readFileSync(path.join(root, 'tags.js'), 'utf8');
new Function('window', 'TextDecoder', 'TextEncoder', 'URL', 'Blob', 'console', tagsCode)(
  global.window,
  TextDecoder,
  TextEncoder,
  global.URL || { createObjectURL: () => 'blob:' },
  global.Blob || class {},
  console
);
const T = window.MU.tags;

function syncSafe(n) {
  return Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
}
function frame(id, payload, ver) {
  const head = Buffer.alloc(10);
  head.write(id, 0, 'latin1');
  if (ver === 4) syncSafe(payload.length).copy(head, 4);
  else head.writeUInt32BE(payload.length, 4);
  return Buffer.concat([head, payload]);
}
function textFrame(id, text, ver) {
  return frame(id, Buffer.concat([Buffer.from([3]), Buffer.from(text, 'utf8')]), ver);
}

const frames3 = Buffer.concat([
  textFrame('TIT2', '测试标题', 3),
  textFrame('TPE1', '测试歌手', 3),
  textFrame('TALB', '测试专辑', 3),
  textFrame('TRCK', '03/12', 3),
  textFrame('TYER', '2024', 3),
]);
const tag3 = Buffer.concat([
  Buffer.from('ID3', 'latin1'),
  Buffer.from([3, 0, 0]),
  syncSafe(frames3.length),
  frames3,
]);
const parsed3 = T.parse(tag3.buffer.slice(tag3.byteOffset, tag3.byteOffset + tag3.byteLength), '.mp3', null);
ok('id3v2.3: title', parsed3.title === '测试标题', parsed3.title);
ok('id3v2.3: artist', parsed3.artist === '测试歌手', parsed3.artist);
ok('id3v2.3: album', parsed3.album === '测试专辑', parsed3.album);
ok('id3v2.3: track split', parsed3.track === '03', parsed3.track);
ok('id3v2.3: year', parsed3.year === '2024', parsed3.year);

/* ID3v2.4 (syncsafe frame sizes) */
const frames4 = Buffer.concat([textFrame('TIT2', 'V4 标题', 4), textFrame('TPE1', 'V4 歌手', 4)]);
const tag4 = Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([4, 0, 0]), syncSafe(frames4.length), frames4]);
const parsed4 = T.parse(tag4.buffer.slice(tag4.byteOffset, tag4.byteOffset + tag4.byteLength), '.mp3', null);
ok('id3v2.4: title', parsed4.title === 'V4 标题', parsed4.title);
ok('id3v2.4: artist', parsed4.artist === 'V4 歌手', parsed4.artist);

/* APIC cover */
const imgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(64).fill(0x11)]);
const apic = frame(
  'APIC',
  Buffer.concat([Buffer.from([3]), Buffer.from('image/jpeg\0', 'latin1'), Buffer.from([3]), Buffer.from('\0', 'latin1'), imgBytes]),
  3
);
const tagWithArt = Buffer.concat([
  Buffer.from('ID3', 'latin1'),
  Buffer.from([3, 0, 0]),
  syncSafe(apic.length),
  apic,
]);
const parsedArt = T.parse(tagWithArt.buffer.slice(tagWithArt.byteOffset, tagWithArt.byteOffset + tagWithArt.byteLength), '.mp3', null);
ok('apic: cover found', !!parsedArt.cover);
ok('apic: mime', parsedArt.cover && parsedArt.cover.mime === 'image/jpeg', parsedArt.cover && parsedArt.cover.mime);
ok('apic: bytes', parsedArt.cover && parsedArt.cover.data.length === imgBytes.length, parsedArt.cover && parsedArt.cover.data.length);

/* FLAC vorbis comment */
function flacBlock(type, data, last) {
  const head = Buffer.alloc(4);
  head[0] = (last ? 0x80 : 0) | type;
  head.writeUIntBE(data.length, 1, 3);
  return Buffer.concat([head, data]);
}
const vendor = Buffer.from('test', 'utf8');
const comments = ['TITLE=FLAC 标题', 'ARTIST=FLAC 歌手', 'ALBUM=FLAC 专辑'].map((c) => Buffer.from(c, 'utf8'));
const vcParts = [
  Buffer.alloc(4),
  vendor,
  Buffer.alloc(4),
  ...comments.flatMap((c) => {
    const len = Buffer.alloc(4);
    len.writeUInt32LE(c.length, 0);
    return [len, c];
  }),
];
vcParts[0].writeUInt32LE(vendor.length, 0);
vcParts[2].writeUInt32LE(comments.length, 0);
const vc = Buffer.concat(vcParts);
const flac = Buffer.concat([Buffer.from('fLaC', 'latin1'), flacBlock(4, vc, true)]);
const parsedFlac = T.parse(flac.buffer.slice(flac.byteOffset, flac.byteOffset + flac.byteLength), '.flac', null);
ok('flac: title', parsedFlac.title === 'FLAC 标题', parsedFlac.title);
ok('flac: artist', parsedFlac.artist === 'FLAC 歌手', parsedFlac.artist);
ok('flac: album', parsedFlac.album === 'FLAC 专辑', parsedFlac.album);

/* ID3v1 fallback */
const v1 = Buffer.alloc(128);
v1.write('TAG', 0, 'latin1');
v1.write('V1 Title', 3, 'latin1');
v1.write('V1 Artist', 33, 'latin1');
v1.write('V1 Album', 63, 'latin1');
v1.write('1999', 93, 'latin1');
v1[126] = 7;
const parsedV1 = T.parse(Buffer.alloc(0).buffer, '.mp3', v1.buffer.slice(v1.byteOffset, v1.byteOffset + v1.byteLength));
ok('id3v1: title', parsedV1.title === 'V1 Title', parsedV1.title);
ok('id3v1: track', parsedV1.track === 7 || parsedV1.track === '7', parsedV1.track);

/* ---------- 12. 节日皮肤：auto 档按月解析 ---------- */
const festCode = fs.readFileSync(path.join(root, 'fest.js'), 'utf8');
new Function('window', 'document', festCode)(global.window, {});
const F = global.window.MU.fest;
ok('fest: manual winter', F.resolve('winter') === 'winter');
ok('fest: manual xmas', F.resolve('xmas') === 'xmas');
ok('fest: auto dec = xmas', F.resolve('auto', new Date(2026, 11, 1)) === 'xmas');
ok('fest: auto nov = winter', F.resolve('auto', new Date(2026, 10, 20)) === 'winter');
ok('fest: auto jan = winter', F.resolve('auto', new Date(2027, 0, 9)) === 'winter');
ok('fest: auto jul = none', F.resolve('auto', new Date(2026, 6, 1)) === 'none');
ok('fest: junk mode = none', F.resolve('santa') === 'none');
ok('fest: season dec = xmas', F.seasonOf(new Date(2026, 11, 24)) === 'xmas');
ok('fest: season nov = winter', F.seasonOf(new Date(2026, 10, 10)) === 'winter');
ok('fest: season feb = winter', F.seasonOf(new Date(2027, 1, 10)) === 'winter');
ok('fest: season jul = blank', F.seasonOf(new Date(2026, 6, 10)) === '');
ok('fest: winter season shares key', F.seasonKey(new Date(2026, 11, 24)) === F.seasonKey(new Date(2027, 0, 10)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
