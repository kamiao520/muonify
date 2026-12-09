/* 验证修复：走适配器自己的 getUrl，核对文件长度，并抽查《溯》的 ID3 标签 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(process.env.APPDATA || '', 'Muonium', 'sources');
const adapter = require(path.join(SRC, 'kugou.native.cjs'));

function id3Title(buf) {
  if (buf.length < 10 || buf.toString('latin1', 0, 3) !== 'ID3') return null;
  const ver = buf[3];
  const size = (buf[6] << 21) | (buf[7] << 14) | (buf[8] << 7) | buf[9];
  let p = 10;
  const end = Math.min(10 + size, buf.length);
  const out = {};
  while (p + 10 <= end) {
    const id = buf.toString('latin1', p, p + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const fsz = ver === 4
      ? (buf[p + 4] << 21) | (buf[p + 5] << 14) | (buf[p + 6] << 7) | buf[p + 7]
      : buf.readUInt32BE(p + 4);
    if (fsz <= 0 || p + 10 + fsz > end) break;
    const body = buf.subarray(p + 10, p + 10 + fsz);
    if (['TIT2', 'TPE1'].includes(id)) {
      const enc = body[0];
      let s = enc === 1 ? body.subarray(1).toString('utf16le') : body.subarray(1).toString('utf8');
      out[id] = s.replace(/^\uFEFF/, '').replace(/\u0000+$/g, '').trim();
    }
    p += 10 + fsz;
  }
  return out;
}

async function realSize(url) {
  const res = await fetch(url, { headers: { Range: 'bytes=0-1' } });
  const cr = res.headers.get('content-range') || '';
  const m = /bytes\s+\d+-\d+\/(\d+)/.exec(cr);
  return m ? Number(m[1]) : Number(res.headers.get('content-length') || 0);
}

(async () => {
  const pls = await adapter.getPlaylists();
  const fav = (pls.list || []).find((p) => p.id && /我喜欢/.test(p.name)) || pls.list[0];
  const page = await adapter.getPlaylistTracks(fav.id, 1);
  const list = page.list.slice(0, 10);
  console.log('[fix] playlist', fav.name, 'songs', page.list.length);

  let bad = 0;
  for (const t of list) {
    const r = await adapter.getUrl({
      hash: t.hash,
      audio_id: t.albumAudioId,
      album_id: t.albumId,
      duration: t.duration,
      timelen: Math.round(t.duration * 1000),
      payType: t.payType,
    });
    const real = await realSize(r.url);
    const expected = r.bitrate && t.duration ? (r.bitrate / 8) * t.duration : 0;
    const ratio = expected ? real / expected : 0;
    const off = ratio > 0 && (ratio > 1.45 || ratio < 0.55);
    if (off) bad++;
    console.log(
      `[fix] ${String(t.name).slice(0, 30).padEnd(30)} ${r.quality.padEnd(5)} 期望${(expected / 1048576).toFixed(2)}MB 实际${(real / 1048576).toFixed(2)}MB 比${ratio.toFixed(2)}${off ? '  <== 可疑' : ''}`
    );

    if (String(t.title).includes('溯')) {
      const head = await fetch(r.url, { headers: { Range: 'bytes=0-307199' } });
      const buf = Buffer.from(await head.arrayBuffer());
      console.log('      ID3:', JSON.stringify(id3Title(buf)));
    }
  }
  console.log(`[fix] 长度可疑 ${bad} / ${list.length}`);
})().catch((e) => console.error('[fix] FATAL', e && (e.stack || e.message)));
