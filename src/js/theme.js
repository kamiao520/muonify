/* ============================================================
   theme.js — cover-driven palette extraction
   Hue-bucket voting + perceptual easing so colors stay legible
   on a dark canvas.
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;

  const DEFAULT_PALETTE = { accent: '#7c6cff', accent2: '#ff6ba8', accent3: '#4fd6ff' };

  function rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
      else if (max === g) h = ((b - r) / d + 2) / 6;
      else h = ((r - g) / d + 4) / 6;
    }
    return { h: h * 360, s, l };
  }

  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    s = Math.min(1, Math.max(0, s));
    l = Math.min(1, Math.max(0, l));
    if (s === 0) {
      const v = Math.round(l * 255);
      return [v, v, v];
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue = (t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [Math.round(hue(h + 1 / 3) * 255), Math.round(hue(h) * 255), Math.round(hue(h - 1 / 3) * 255)];
  }

  const hex = (r, g, b) =>
    '#' + [r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');

  /** main entry: extract a palette from an HTMLImageElement or ImageBitmap */
  function extract(source, w, h) {
    const SIZE = 34;
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return DEFAULT_PALETTE;
    try {
      ctx.drawImage(source, 0, 0, SIZE, SIZE);
    } catch {
      return DEFAULT_PALETTE;
    }
    let data;
    try {
      data = ctx.getImageData(0, 0, SIZE, SIZE).data;
    } catch {
      return DEFAULT_PALETTE;
    }

    // hue buckets: 18 x 20 degrees
    const BUCKETS = 18;
    const buckets = Array.from({ length: BUCKETS }, () => ({ weight: 0, r: 0, g: 0, b: 0, s: 0, l: 0, n: 0 }));

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 200) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const { h, s, l } = rgbToHsl(r, g, b);
      // ignore near black / near white / washed out pixels
      if (l < 0.12 || l > 0.94) continue;
      if (s < 0.10) continue;
      // weight saturated mid-tones the most
      const weight = Math.pow(s, 1.35) * (1 - Math.abs(l - 0.52) * 1.25);
      if (weight <= 0) continue;
      const bi = Math.min(BUCKETS - 1, Math.floor(h / (360 / BUCKETS)));
      const bk = buckets[bi];
      bk.weight += weight;
      bk.r += r * weight;
      bk.g += g * weight;
      bk.b += b * weight;
      bk.s += s * weight;
      bk.l += l * weight;
      bk.n += weight;
    }

    const ranked = buckets
      .filter((b) => b.weight > 0.001)
      .sort((a, b) => b.weight - a.weight);

    if (!ranked.length) return DEFAULT_PALETTE;

    const picked = [];
    const usedHue = [];

    for (const bk of ranked) {
      const r = bk.r / bk.weight;
      const g = bk.g / bk.weight;
      const b = bk.b / bk.weight;
      let { h, s, l } = rgbToHsl(r, g, b);
      // keep hues apart so the three blobs don't blend into mud
      if (usedHue.some((u) => Math.abs(((u - h + 540) % 360) - 180) < 34)) continue;
      // lift into a usable range for dark surfaces
      l = Math.min(0.68, Math.max(0.42, l));
      s = Math.min(1, Math.max(0.38, s * 1.08));
      picked.push({ h, s, l });
      usedHue.push(h);
      if (picked.length >= 3) break;
    }

    while (picked.length < 3) {
      const base = picked[0] || rgbToHsl(124, 108, 255);
      picked.push({ h: (base.h + 48 * (picked.length + 1)) % 360, s: base.s * 0.9, l: base.l });
    }

    const out = picked.map((c) => hslToRgb(c.h, c.s, c.l));
    return {
      accent: hex(out[0][0], out[0][1], out[0][2]),
      accent2: hex(out[1][0], out[1][1], out[1][2]),
      accent3: hex(out[2][0], out[2][1], out[2][2]),
      raw: picked,
    };
  }

  /** relative luminance to decide text color on accent */
  function isLight(hexColor) {
    const v = hexColor.replace('#', '');
    const r = parseInt(v.slice(0, 2), 16) / 255;
    const g = parseInt(v.slice(2, 4), 16) / 255;
    const b = parseInt(v.slice(4, 6), 16) / 255;
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    const L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    return L > 0.55;
  }

  let currentKey = '';

  function paint(palette, key) {
    const root = document.documentElement;
    root.style.setProperty('--accent', palette.accent);
    root.style.setProperty('--accent-2', palette.accent2);
    root.style.setProperty('--accent-3', palette.accent3);
    root.style.setProperty('--accent-ink', isLight(palette.accent) ? '#0a0a12' : '#ffffff');
    currentKey = key || '';
  }

  function reset() {
    paint(DEFAULT_PALETTE, '');
  }

  /**
   * Load an image url and derive palette, then paint.
   * Falls back progressively: cover -> gradient by hash of title -> default.
   */
  function fromUrl(url, key) {
    if (!url) {
      reset();
      return Promise.resolve(DEFAULT_PALETTE);
    }
    if (key && key === currentKey) return Promise.resolve(null);
    return new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        const palette = extract(img, img.naturalWidth, img.naturalHeight);
        paint(palette, key);
        resolve(palette);
      };
      img.onerror = () => {
        reset();
        resolve(DEFAULT_PALETTE);
      };
      img.src = url;
    });
  }

  /** deterministic palette from a string — used when a track has no artwork */
  function fromSeed(seed) {
    let h = 0;
    const s = String(seed || 'muonium');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    const mk = (dh, ds, dl) => {
      const c = hslToRgb(h + dh, ds, dl);
      return hex(c[0], c[1], c[2]);
    };
    const palette = { accent: mk(0, 0.62, 0.58), accent2: mk(46, 0.66, 0.6), accent3: mk(-52, 0.6, 0.62) };
    paint(palette, 'seed:' + s);
    return palette;
  }

  MU.theme = { extract, fromUrl, fromSeed, reset, paint, isLight, rgbToHsl, hslToRgb };
})();
