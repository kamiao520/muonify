/* 纯音乐判定：只认「纯音乐/请欣赏」或 language 标记，不误伤普通无歌词歌 */
'use strict';
const { openApp, out } = require('./rhythm-common');

const CASES = JSON.stringify([
  { name: '纯音乐-一行', track: { id: 'a', title: 'A', language: '' }, doc: { synced: true, lines: [{ text: '纯音乐，请欣赏', time: 0 }] }, want: true },
  { name: '纯音乐-language', track: { id: 'b', title: 'B', language: '纯音乐' }, doc: { synced: false, lines: [] }, want: true },
  { name: '普通无歌词', track: { id: 'c', title: 'C', language: '' }, doc: { synced: false, lines: [] }, want: false },
  { name: '两行普通歌词', track: { id: 'd', title: 'D', language: '' }, doc: { synced: true, lines: [{ text: '第一行', time: 0 }, { text: '第二行', time: 3 }] }, want: false },
  { name: 'instrumental 关键字', track: { id: 'e', title: 'E', language: '' }, doc: { synced: true, lines: [{ text: 'Instrumental', time: 0 }] }, want: true },
]);

(async () => {
  const app = await openApp(9371);
  const r = await app.ev(`(() => {
    if (!MU.rhythm) return { err: 'MU.rhythm missing' };
    const cases = ${CASES};
    return cases.map((c) => ({ name: c.name, got: MU.rhythm.isInstrumental(c.track, c.doc), want: c.want }));
  })()`);
  out('判定', JSON.stringify(r));
  let failed = false;
  if (!r || r.err) { out('FAIL', 'MU.rhythm missing'); failed = true; }
  else for (const c of r) {
    const ok = c.got === c.want;
    if (!ok) failed = true;
    out(ok ? 'PASS' : 'FAIL', c.name, JSON.stringify(c));
  }
  await app.close();
  process.exit(failed ? 1 : 0);
})();
