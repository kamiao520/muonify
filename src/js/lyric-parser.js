/* ============================================================
   lyric-parser.js
   Standard LRC · multi-timestamp LRC · enhanced word-level LRC
   (A2 <mm:ss.xx> per word) · translation pairing · offset
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;

  // [mm:ss.xx] / [mm:ss.xxx] / [mm:ss] / [hh:mm:ss.xx]
  const TAG_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const META_RE = /^\[(ti|ar|al|by|offset|length|re|ve|au|tool|encoding):(.*)\]$/i;
  // <mm:ss.xx> inline word tag
  const WORD_RE = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

  function toSeconds(m, s, frac) {
    let f = 0;
    if (frac != null && frac !== '') {
      f = parseInt(frac, 10) / Math.pow(10, String(frac).length);
      if (String(frac).length === 2) f = parseInt(frac, 10) / 100;
    }
    return parseInt(m, 10) * 60 + parseInt(s, 10) + f;
  }

  function cleanLine(s) {
    return s.replace(/\u200b/g, '').replace(/\r/g, '').replace(/\s+$/g, '');
  }

  /** split a line's payload into word tokens using inline <..> tags */
  function parseWords(payload, lineTime) {
    WORD_RE.lastIndex = 0;
    const marks = [];
    let m;
    while ((m = WORD_RE.exec(payload))) {
      marks.push({ index: m.index, end: m.index + m[0].length, time: toSeconds(m[1], m[2], m[3]) });
    }
    if (!marks.length) return null;

    const words = [];
    // text before the first inline tag belongs to the line start
    if (marks[0].index > 0) {
      const head = payload.slice(0, marks[0].index);
      if (head.trim()) words.push({ t: lineTime, text: head });
    }
    for (let i = 0; i < marks.length; i++) {
      const start = marks[i].end;
      const stop = i + 1 < marks.length ? marks[i + 1].index : payload.length;
      const text = payload.slice(start, stop);
      words.push({ t: marks[i].time, text: text });
    }
    // drop alignment artifacts where text is empty after a mark
    const cleaned = words.filter((w) => w.text.length > 0);
    if (!cleaned.length) return null;

    // derive per-word durations
    for (let i = 0; i < cleaned.length; i++) {
      const next = cleaned[i + 1];
      cleaned[i].d = next ? Math.max(0.05, next.t - cleaned[i].t) : 0.32;
    }
    return cleaned;
  }

  /**
   * @param {string} raw lyric text
   * @returns {{meta:Object, lines:Array, synced:boolean, wordLevel:boolean}}
   */
  function parse(raw) {
    const doc = { meta: {}, lines: [], synced: false, wordLevel: false };
    if (!raw || typeof raw !== 'string') return doc;

    const text = raw.replace(/^\ufeff/, '');
    const rows = text.split(/\r?\n/);
    const bag = [];

    for (let rawLine of rows) {
      if (!rawLine) continue;
      const line = cleanLine(rawLine);
      if (!line) continue;

      const metaMatch = META_RE.exec(line.trim());
      if (metaMatch) {
        const key = metaMatch[1].toLowerCase();
        const val = metaMatch[2].trim();
        if (key === 'offset') doc.meta.offset = parseInt(val, 10) || 0;
        else doc.meta[key] = val;
        continue;
      }

      TAG_RE.lastIndex = 0;
      const stamps = [];
      let tm;
      let lastEnd = 0;
      while ((tm = TAG_RE.exec(line))) {
        // tags must be contiguous from position 0
        if (tm.index !== lastEnd) break;
        stamps.push(toSeconds(tm[1], tm[2], tm[3]));
        lastEnd = tm.index + tm[0].length;
      }

      if (!stamps.length) {
        // unsynced text row
        const t = line.trim();
        if (t) bag.push({ time: null, payload: t });
        continue;
      }

      const payload = line.slice(lastEnd);
      for (const time of stamps) {
        bag.push({ time, payload });
      }
    }

    if (!bag.some((b) => b.time != null)) {
      // pure text lyric
      doc.lines = bag
        .filter((b) => b.payload.trim())
        .map((b, i) => ({ time: null, text: b.payload.trim(), words: null, translation: '', index: i }));
      doc.synced = false;
      return doc;
    }

    // group by timestamp: first occurrence is the main line, a second one is translation
    const byTime = new Map();
    for (const item of bag) {
      if (item.time == null) continue;
      const t = Math.round(item.time * 1000) / 1000;
      if (!byTime.has(t)) byTime.set(t, []);
      byTime.get(t).push(item.payload);
    }

    const offset = (doc.meta.offset || 0) / 1000;
    const times = Array.from(byTime.keys()).sort((a, b) => a - b);

    const lines = [];
    let sawWords = false;

    times.forEach((t, i) => {
      const payloads = byTime.get(t);
      const mainRaw = payloads[0] || '';
      let translation = '';

      // detect translation: extra payloads that differ from main
      if (payloads.length > 1) {
        for (let k = 1; k < payloads.length; k++) {
          const cand = payloads[k];
          if (cand && cand !== mainRaw) {
            // a different line at the same timestamp is usually the translation
            translation = stripWordTags(cand);
            break;
          }
        }
      }

      const words = parseWords(mainRaw, t);
      if (words) sawWords = true;

      const mainText = stripWordTags(mainRaw);
      if (!mainText.trim() && !translation) return;

      lines.push({
        time: Math.max(0, t + offset),
        text: mainText.trim(),
        words,
        translation: translation.trim(),
        index: lines.length,
      });
    });

    // fill end times
    for (let i = 0; i < lines.length; i++) {
      const next = lines[i + 1];
      lines[i].end = next ? next.time : lines[i].time + Math.max(4, estimateDuration(lines[i]));
    }

    doc.lines = lines;
    doc.synced = lines.length > 0;
    doc.wordLevel = sawWords;
    return doc;
  }

  function stripWordTags(s) {
    return s.replace(WORD_RE, '');
  }

  function estimateDuration(line) {
    if (line.words && line.words.length) {
      const last = line.words[line.words.length - 1];
      return last.t + (last.d || 0.3) - line.time;
    }
    return Math.min(9, Math.max(2, line.text.length * 0.28));
  }

  /** find the active line index for a playback position (binary search) */
  function activeIndex(lines, t) {
    if (!lines || !lines.length) return -1;
    let lo = 0;
    let hi = lines.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].time <= t + 0.001) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  /** word-level progress inside a line: returns {wordIndex, ratio} */
  function wordProgress(line, t) {
    if (!line || !line.words || !line.words.length) return { wordIndex: -1, ratio: 0 };
    const words = line.words;
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const next = words[i + 1];
      const end = next ? next.t : w.t + (w.d || 0.3);
      if (t < w.t) return { wordIndex: i, ratio: 0 };
      if (t < end) return { wordIndex: i, ratio: Math.min(1, (t - w.t) / Math.max(0.02, end - w.t)) };
    }
    return { wordIndex: words.length - 1, ratio: 1 };
  }

  /** guess metadata from filename: "Artist - Title" */
  function guessFromName(stem) {
    const cleaned = stem.replace(/^\d{1,3}[\s.\-_]+/, '').trim();
    const m = /^(.{1,80}?)\s+[-–—]\s+(.{1,120})$/.exec(cleaned);
    if (m) return { artist: m[1].trim(), title: m[2].trim() };
    return { artist: '', title: cleaned };
  }

  MU.lyricParser = { parse, activeIndex, wordProgress, guessFromName, stripWordTags };
})();
