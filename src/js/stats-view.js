/* ============================================================
   stats-view.js — 听歌统计页
   只读 MU.listenStats 的内存数据；本模块出问题不影响播放链路。
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;

  const TREND_DAYS = 30;
  const TOP_LIMIT = 10;

  function fmtDur(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return h + ' 小时' + (m > 0 ? ' ' + m + ' 分' : '');
    if (m > 0) return m + ' 分' + (s > 0 ? ' ' + s + ' 秒' : '');
    return s + ' 秒';
  }

  function todayKey() {
    return MU.listenStats.dayKey(Date.now());
  }

  /* 本周从周一开始算，键是 YYYY-MM-DD，可以直接按字符串比较 */
  function mondayKey() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return MU.listenStats.dayKey(d.getTime());
  }

  function sumRange(daily, from, to) {
    let sum = 0;
    for (const k in daily) {
      if (k >= from && k <= to) sum += Number(daily[k]) || 0;
    }
    return sum;
  }

  /* 没有封面的小方块：沿用占位图的色相算法，同一首每次颜色一样 */
  function glyphArt(title) {
    const wrap = U.el('div', { class: 'stats-art' });
    const ph = U.el('div', { class: 'card__placeholder' });
    const text = String(title || '?');
    let hue = 0;
    for (let i = 0; i < text.length; i++) hue = (hue * 31 + text.charCodeAt(i)) % 360;
    ph.style.setProperty('--ph-h', String(hue));
    ph.appendChild(U.el('span', { class: 'ph-letter', text: (Array.from(text)[0] || '?').toUpperCase() }));
    wrap.appendChild(ph);
    return wrap;
  }

  function tile(label, value) {
    const box = U.el('div', { class: 'stats-tile' });
    box.appendChild(U.el('div', { class: 'stats-tile__label', text: label }));
    box.appendChild(U.el('div', { class: 'stats-tile__value', text: value }));
    return box;
  }

  function block(title, hint, body) {
    const sec = U.el('section', { class: 'stats-block' });
    const head = U.el('div', { class: 'stats-block__head' });
    head.appendChild(U.el('div', { class: 'stats-block__title', text: title }));
    if (hint) head.appendChild(U.el('div', { class: 'stats-block__hint', text: hint }));
    sec.appendChild(head);
    sec.appendChild(body);
    return sec;
  }

  function trendBars(daily) {
    const days = [];
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    for (let i = TREND_DAYS - 1; i >= 0; i--) {
      const d = new Date(base.getTime());
      d.setDate(d.getDate() - i);
      const key = MU.listenStats.dayKey(d.getTime());
      days.push({
        key,
        sec: Number(daily[key]) || 0,
        label: d.getMonth() + 1 + '/' + d.getDate(),
        full: d.getMonth() + 1 + ' 月 ' + d.getDate() + ' 日',
      });
    }
    const max = days.reduce((m, d) => Math.max(m, d.sec), 0);
    const chart = U.el('div', { class: 'stats-bars' });
    days.forEach((d, i) => {
      const col = U.el('div', { class: 'stats-bars__col', title: d.full + ' · ' + fmtDur(d.sec) });
      if (i === days.length - 1) col.classList.add('is-today');
      const track = U.el('div', { class: 'stats-bars__track' });
      const bar = U.el('div', { class: 'stats-bars__bar' });
      // 最高的一根占满，其余按比例；有数据但很短的也留 3% 保证看得见
      const pct = d.sec > 0 && max > 0 ? Math.max(3, (d.sec / max) * 100) : 0;
      if (pct > 0) bar.style.height = pct.toFixed(1) + '%';
      else bar.classList.add('is-zero');
      track.appendChild(bar);
      col.appendChild(track);
      // 30 根柱子都标日期太挤：只标首尾和每隔 5 天
      const showLabel = i === 0 || i === days.length - 1 || (days.length - 1 - i) % 5 === 0;
      col.appendChild(U.el('span', { class: 'stats-bars__day', text: showLabel ? d.label : '' }));
      chart.appendChild(col);
    });
    return chart;
  }

  function topTracks(tracks) {
    const list = Object.keys(tracks)
      .map((k) => tracks[k])
      .filter((r) => r && Number(r.s) > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, TOP_LIMIT);

    const wrap = U.el('div', { class: 'stats-list' });
    list.forEach((r, i) => {
      const row = U.el('div', { class: 'stats-row' });
      row.appendChild(U.el('span', { class: 'stats-row__idx', text: String(i + 1) }));
      row.appendChild(glyphArt(r.t || '?'));
      const main = U.el('div', { class: 'stats-row__main' });
      main.appendChild(U.el('div', { class: 'stats-row__title truncate', text: r.t || '未知歌曲' }));
      const artist = r.a || '未知歌手';
      const playText = Number(r.p) > 0 ? ' · 播放 ' + r.p + ' 次' : '';
      main.appendChild(U.el('div', { class: 'stats-row__sub truncate', text: artist + playText }));
      row.appendChild(main);
      row.appendChild(U.el('span', { class: 'stats-row__val', text: fmtDur(r.s) }));
      wrap.appendChild(row);
    });
    return wrap;
  }

  function topArtists(tracks) {
    const map = new Map();
    for (const k in tracks) {
      const r = tracks[k];
      if (!r || !(Number(r.s) > 0)) continue;
      const name = String(r.a || '').trim() || '未知歌手';
      const cur = map.get(name) || { name, sec: 0, plays: 0 };
      cur.sec += Number(r.s) || 0;
      cur.plays += Number(r.p) || 0;
      map.set(name, cur);
    }
    const list = Array.from(map.values())
      .sort((a, b) => b.sec - a.sec)
      .slice(0, TOP_LIMIT);

    const max = list.length ? list[0].sec : 0;
    const wrap = U.el('div', { class: 'stats-list' });
    list.forEach((a, i) => {
      const row = U.el('div', { class: 'stats-row stats-row--artist' });
      row.appendChild(U.el('span', { class: 'stats-row__idx', text: String(i + 1) }));
      const main = U.el('div', { class: 'stats-row__main' });
      main.appendChild(U.el('div', { class: 'stats-row__title truncate', text: a.name }));
      const bar = U.el('div', { class: 'stats-meter' });
      const fill = U.el('div', { class: 'stats-meter__fill' });
      fill.style.width = (max > 0 ? Math.max(2, (a.sec / max) * 100) : 0).toFixed(1) + '%';
      bar.appendChild(fill);
      main.appendChild(bar);
      row.appendChild(main);
      row.appendChild(U.el('span', { class: 'stats-row__val', text: fmtDur(a.sec) }));
      wrap.appendChild(row);
    });
    return wrap;
  }

  function render(root) {
    const stats = MU.listenStats && MU.listenStats.get ? MU.listenStats.get() : null;
    const total = stats ? Number(stats.total) || 0 : 0;
    const daily = (stats && stats.daily) || {};
    const tracks = (stats && stats.tracks) || {};
    const trackCount = Object.keys(tracks).length;

    const view = U.el('div', { class: 'view stats-page' });
    const head = U.el('div', { class: 'view__head' });
    const left = U.el('div');
    left.appendChild(U.el('div', { class: 'view__eyebrow', text: '收听报告' }));
    left.appendChild(U.el('div', { class: 'view__title', text: '听歌统计' }));
    left.appendChild(
      U.el('div', {
        class: 'view__sub',
        text: total > 0 ? '累计 ' + fmtDur(total) + ' · ' + trackCount + ' 首歌 · 只统计在 Muonify 内的播放' : '只统计在 Muonify 内的播放，不同步其他平台',
      })
    );
    head.appendChild(left);
    view.appendChild(head);

    if (total <= 0) {
      view.appendChild(
        MU.views.emptyBlock('还没有收听记录', '播放一首歌，时长会自动累计在这里。拖动进度条和静音不算收听。')
      );
      root.replaceChildren(view);
      return;
    }

    const today = todayKey();
    const tiles = U.el('div', { class: 'stats-tiles' });
    tiles.appendChild(tile('累计收听', fmtDur(total)));
    tiles.appendChild(tile('今天', fmtDur(daily[today])));
    tiles.appendChild(tile('本周', fmtDur(sumRange(daily, mondayKey(), today))));
    tiles.appendChild(tile('听过的歌', trackCount + ' 首'));
    view.appendChild(tiles);

    view.appendChild(block('近 ' + TREND_DAYS + ' 天收听', '悬停查看当天时长', trendBars(daily)));

    const recent = U.el('div', { class: 'stats-cols' });
    recent.appendChild(block('最常听的歌', 'Top ' + TOP_LIMIT, topTracks(tracks)));
    recent.appendChild(block('最常听的歌手', 'Top ' + TOP_LIMIT, topArtists(tracks)));
    view.appendChild(recent);

    root.replaceChildren(view);
  }

  MU.statsView = { render, fmtDur };
})();
