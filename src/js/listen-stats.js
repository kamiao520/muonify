/* ============================================================
   listen-stats.js — 听歌时长统计
   口径：只在真正播放时按 currentTime 差值累加；拖动进度条（>2s 跳变）
   不计；倍速按媒体时间算；跨零点按本地日期拆分。
   数据独立存 userData/listen-stats.json，不放进设置状态文件。
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const api = window.muonium;

  const FLUSH_MS = 30000;   // 防抖：30 秒写一次，暂停/切歌/关窗立即写
  const SEEK_JUMP = 2;      // currentTime 跳变超过 2 秒视为拖动，不计入
  const MAX_TRACKS = 20000; // 到达上限后不再新增，不淘汰已有记录
  const MIN_PLAY = 30;      // 单曲计次：累计满 30 秒

  const data = { version: 1, total: 0, daily: {}, tracks: {} };

  let ready = false;
  let bound = false;
  let dirty = false;
  let lastT = 0;
  let lastWall = 0;
  let curKey = '';
  let sessionSec = 0;
  let counted = false;
  let timer = 0;

  function norm(s) {
    return String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
  }

  /* 同一首歌在不同音源 id 不同，所以用「标题 + 歌手」作为统计键 */
  function keyOf(track) {
    if (!track) return '';
    const t = norm(track.title || track.name);
    const a = norm(track.artist || (Array.isArray(track.artists) ? track.artists.join('/') : ''));
    if (t) return t + '\u0001' + a;
    return 'id:' + norm(track.id || track.path || '');
  }

  function dayKey(ts) {
    const d = new Date(ts);
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + dd;
  }

  /* 纯函数：把一段时长计入总量、当天、单曲。测试直接调这个。 */
  function applyDelta(stats, meta, sec, opts) {
    if (!(sec > 0) || !meta || !meta.key) return null;
    const o = opts || {};
    const day = o.day || dayKey(o.ts || Date.now());
    const ts = o.ts || Date.now();

    stats.total += sec;
    stats.daily[day] = (stats.daily[day] || 0) + sec;

    let rec = stats.tracks[meta.key];
    if (!rec) {
      if (Object.keys(stats.tracks).length >= MAX_TRACKS) return null;
      rec = stats.tracks[meta.key] = {
        t: meta.title || '',
        a: meta.artist || '',
        s: 0,
        p: 0,
        l: 0,
      };
    }
    rec.s += sec;
    rec.l = ts;
    return rec;
  }

  function merge(target, raw) {
    if (!target || !raw || typeof raw !== 'object') return;
    target.total = Number(raw.total) > 0 ? Number(raw.total) : 0;
    if (raw.daily && typeof raw.daily === 'object') {
      for (const k in raw.daily) {
        const v = Number(raw.daily[k]);
        if (v > 0) target.daily[k] = v;
      }
    }
    if (raw.tracks && typeof raw.tracks === 'object') {
      for (const k in raw.tracks) {
        const r = raw.tracks[k];
        if (!r || typeof r !== 'object') continue;
        target.tracks[k] = {
          t: String(r.t || ''),
          a: String(r.a || ''),
          s: Number(r.s) > 0 ? Number(r.s) : 0,
          p: Number(r.p) > 0 ? Number(r.p) : 0,
          l: Number(r.l) > 0 ? Number(r.l) : 0,
        };
      }
    }
  }

  function saveNow() {
    if (!ready || !dirty) return;
    dirty = false;
    if (api && api.saveStats) {
      api.saveStats(data).then((ok) => {
        if (!ok) dirty = true;
      }).catch(() => { dirty = true; });
    }
  }

  function saveNowSync() {
    if (!ready || !dirty) return;
    dirty = false;
    if (api && api.saveStatsSync) {
      try {
        api.saveStatsSync(data);
      } catch {}
    }
  }

  /* 把一段时长记到当前曲目；跨零点时按墙钟比例拆到两天 */
  function addSec(sec) {
    const track = MU.player && MU.player.current;
    if (!track) return;
    const meta = { key: keyOf(track), title: track.title || '', artist: track.artist || '' };
    if (meta.key !== curKey) {
      curKey = meta.key;
      sessionSec = 0;
      counted = false;
    }

    const now = Date.now();
    const prev = lastWall || now;
    lastWall = now;
    const d0 = dayKey(prev);
    const d1 = dayKey(now);

    let rec = null;
    if (d0 === d1) {
      rec = applyDelta(data, meta, sec, { day: d1, ts: now });
    } else {
      const start = new Date(prev);
      const midnight = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
      const span = Math.max(1, now - prev);
      const f1 = Math.min(1, Math.max(0, (now - midnight) / span));
      applyDelta(data, meta, sec * (1 - f1), { day: d0, ts: midnight });
      rec = applyDelta(data, meta, sec * f1, { day: d1, ts: now });
    }

    sessionSec += sec;
    const dur = Number(track.duration) || 0;
    if (rec && !counted && (sessionSec >= MIN_PLAY || (dur > 0 && sessionSec >= dur * 0.5))) {
      rec.p += 1;
      counted = true;
    }
    dirty = true;
  }

  function tick() {
    const a = MU.player && MU.player.audio;
    if (!a || a.paused || a.seeking) {
      lastT = a ? a.currentTime || 0 : 0;
      return;
    }
    const t = a.currentTime || 0;
    const delta = t - lastT;
    lastT = t;
    if (!(delta > 0) || delta > SEEK_JUMP) return;
    addSec(delta);
  }

  function bind() {
    const a = MU.player && MU.player.audio;
    if (!a) return false;
    bound = true;
    lastT = a.currentTime || 0;
    lastWall = Date.now();
    a.addEventListener('timeupdate', tick);
    a.addEventListener('seeking', () => { lastT = a.currentTime || 0; lastWall = Date.now(); });
    a.addEventListener('play', () => { lastT = a.currentTime || 0; lastWall = Date.now(); });
    a.addEventListener('pause', saveNow);
    a.addEventListener('ended', saveNow);
    window.addEventListener('beforeunload', saveNowSync);
    timer = setInterval(() => { if (dirty) saveNow(); }, FLUSH_MS);
    return true;
  }

  async function init() {
    if (bound) return;
    try {
      if (api && api.loadStats) merge(data, await api.loadStats());
    } catch {}
    ready = true;
    if (!bind()) {
      // 播放器还没就绪时等一小会儿再试
      setTimeout(() => { if (!bound) bind(); }, 300);
    }
  }

  function boot() {
    if (MU && MU.player && MU.player.audio) init();
    else setTimeout(boot, 200);
  }

  window.MU.listenStats = {
    init,
    get: () => data,
    flush: saveNow,
    dayKey,
    _core: { keyOf, dayKey, applyDelta, merge, data },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
