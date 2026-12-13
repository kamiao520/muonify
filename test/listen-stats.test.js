/* 听歌统计核心逻辑单元测试
   跑法：ELECTRON_RUN_AS_NODE=1 electron test/listen-stats.test.js */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadCore() {
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'listen-stats.js'), 'utf8');
  const sandbox = {
    console,
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    JSON,
    setTimeout: () => 0,
    setInterval: () => 0,
    window: {
      MU: { player: { audio: null, current: null } },
      addEventListener() {},
      muonium: null,
    },
    document: { readyState: 'loading', addEventListener() {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.window.MU.listenStats._core;
}

const C = loadCore();
let passed = 0;
let failed = 0;

function ok(name, cond, extra) {
  if (cond) {
    passed++;
    console.log('ok   ' + name);
  } else {
    failed++;
    console.log('FAIL ' + name + (extra ? ' :: ' + JSON.stringify(extra) : ''));
  }
}

function fresh() {
  return { version: 1, total: 0, daily: {}, tracks: {} };
}

/* 1. 键归一化：同歌不同音源、大小写与首尾空格合并 */
ok(
  'keyOf 合并同一首歌',
  C.keyOf({ id: 'kg:1', title: '  Qing Tian ', artist: 'Jay' }) ===
    C.keyOf({ id: 'ne:9', title: 'qing tian', artist: 'jay' })
);

ok(
  'keyOf 不同歌手区分',
  C.keyOf({ title: 'Hello', artist: 'A' }) !== C.keyOf({ title: 'Hello', artist: 'B' })
);

/* 2. 日期键格式 */
ok('dayKey 本地日期', C.dayKey(new Date(2026, 11, 13, 23, 59).getTime()) === '2026-12-13');

/* 3. 基本累加 */
{
  const s = fresh();
  const rec = C.applyDelta(s, { key: 'k1', title: 'T', artist: 'A' }, 60, { day: '2026-12-13', ts: 1 });
  ok('applyDelta 总量', s.total === 60, s.total);
  ok('applyDelta 每日', s.daily['2026-12-13'] === 60, s.daily);
  ok('applyDelta 单曲', rec && rec.s === 60 && s.tracks.k1, s.tracks);
  C.applyDelta(s, { key: 'k1', title: 'T', artist: 'A' }, 30, { day: '2026-12-14', ts: 2 });
  ok('同曲跨天累计', s.tracks.k1.s === 90 && s.daily['2026-12-14'] === 30, s.tracks.k1);
}

/* 4. 非法输入不写入 */
{
  const s = fresh();
  C.applyDelta(s, { key: 'k' }, 0, {});
  C.applyDelta(s, null, 10, {});
  ok('零与空元数据忽略', s.total === 0 && Object.keys(s.tracks).length === 0);
}

/* 5. 20000 首上限：到顶后不新增、不删旧 */
{
  const s = fresh();
  for (let i = 0; i < 20000; i++) {
    C.applyDelta(s, { key: 'k' + i, title: 'T' + i, artist: 'A' }, 1, { day: '2026-12-13' });
  }
  const before = Object.keys(s.tracks).length;
  const totalBefore = s.total;
  const r = C.applyDelta(s, { key: 'overflow', title: 'X', artist: 'Y' }, 5, { day: '2026-12-13' });
  ok('上限后返回空', r === null);
  ok('上限后不淘汰', Object.keys(s.tracks).length === before && before === 20000, before);
  ok('上限后总量仍累计', s.total === totalBefore + 5, s.total - totalBefore);
}

/* 6. merge 容错 */
{
  const s = fresh();
  C.merge(s, null);
  C.merge(s, { total: -1, daily: { '2026-12-13': -5, '2026-12-14': 20 }, tracks: { a: null, b: { t: 'B', a: 'X', s: 12 } } });
  ok('merge 忽略负数', s.total === 0 && !s.daily['2026-12-13'], s.daily);
  ok('merge 保留有效值', s.daily['2026-12-14'] === 20 && s.tracks.b && s.tracks.b.s === 12, s);
  ok('merge 跳过空条目', !s.tracks.a);
}

/* 7. merge 到已有数据是叠加而非覆盖对象 */
{
  const s = fresh();
  C.applyDelta(s, { key: 'k', title: 'T', artist: 'A' }, 10, { day: '2026-12-13' });
  C.merge(s, { total: 10, daily: { '2026-12-13': 10 }, tracks: { k: { t: 'T', a: 'A', s: 10, p: 1 } } });
  ok('merge 保留已有键', s.tracks.k.p === 1 && s.tracks.k.s === 10, s.tracks.k);
}

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
