/* 在音源目录里直接跑适配器，验证换 hash 后真实拿到的音质 */
const path = require('node:path');
const SRC = require('node:path').join(process.env.APPDATA || '', 'Muonify', 'sources');
const src = require(path.join(SRC, 'kugou.native.cjs'));

const SONGS = [
  { name: 'Be alone（之前只有 128）', hash: '7E3A823F558A04DC68C8D1777F25E9A1', album_id: 155259699, audio_id: 477794081 },
  { name: 'Gotta Have You（之前只有 128）', hash: '', album_id: 0, audio_id: 0 },
];

(async () => {
  for (const s of SONGS.slice(0, 1)) {
    const t0 = Date.now();
    try {
      const out = await src.getUrl({ hash: s.hash, album_id: s.album_id, audio_id: s.audio_id });
      console.log(
        '[verify]',
        s.name,
        JSON.stringify({
          quality: out.quality,
          bitrate: out.bitrate,
          format: out.format,
          sizeMB: out.size ? +(out.size / 1048576).toFixed(1) : 0,
          ms: Date.now() - t0,
        })
      );
    } catch (e) {
      console.log('[verify]', s.name, 'FAIL', e.message);
    }
  }
})();
