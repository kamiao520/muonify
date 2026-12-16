/* ============================================================
   theme.js — cover-driven palette extraction
   Hue-bucket voting + perceptual easing so colors stay legible
   on a dark canvas.
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;

  /* 默认色对应的 H/S/L。保留 raw 是为了让同一组色相能按深/浅主题重新取 tone */
  const DEFAULT_RAW = [
    { h: 247, s: 1, l: 0.71 },
    { h: 331, s: 0.9, l: 0.68 },
    { h: 190, s: 0.85, l: 0.66 },
  ];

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

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const hexOf = (c) => {
    const rgb = hslToRgb(c.h, c.s, c.l);
    return hex(rgb[0], rgb[1], rgb[2]);
  };

  /** 相对亮度：取色、对比度、accent 上的文字色都走这一个口径 */
  function luminance(hexColor) {
    const v = String(hexColor).replace('#', '');
    const r = parseInt(v.slice(0, 2), 16) / 255;
    const g = parseInt(v.slice(2, 4), 16) / 255;
    const b = parseInt(v.slice(4, 6), 16) / 255;
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function contrast(a, b) {
    const l1 = luminance(a);
    const l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  /** sRGB → OKLab：只用来衡量「这次换色到底明不明显」 */
  function oklab(hexColor) {
    const v = String(hexColor).replace('#', '');
    const r = parseInt(v.slice(0, 2), 16) / 255;
    const g = parseInt(v.slice(2, 4), 16) / 255;
    const b = parseInt(v.slice(4, 6), 16) / 255;
    const lin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    const R = lin(r);
    const G = lin(g);
    const B = lin(b);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  }

  /** 感知色差 ×100：<3 基本看不出，>25 就是明显换了一种颜色 */
  function colorDistance(a, b) {
    if (!a || !b) return 0;
    const A = oklab(a);
    const B = oklab(b);
    return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]) * 100;
  }

  /** main entry: extract a palette from an HTMLImageElement or ImageBitmap */
  function extract(source, w, h) {
    const SIZE = 34;
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { raw: DEFAULT_RAW };
    try {
      ctx.drawImage(source, 0, 0, SIZE, SIZE);
    } catch {
      return { raw: DEFAULT_RAW };
    }
    let data;
    try {
      data = ctx.getImageData(0, 0, SIZE, SIZE).data;
    } catch {
      return { raw: DEFAULT_RAW };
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

    if (!ranked.length) return { raw: DEFAULT_RAW };

    const picked = [];
    const usedHue = [];

    for (const bk of ranked) {
      const r = bk.r / bk.weight;
      const g = bk.g / bk.weight;
      const b = bk.b / bk.weight;
      let { h, s, l } = rgbToHsl(r, g, b);
      // keep hues apart so the three blobs don't blend into mud
      if (usedHue.some((u) => Math.abs(((u - h + 540) % 360) - 180) < 34)) continue;
      /* 这里只收「色相 + 彩度」，明度留给 paint 按主题决定：
         同一张封面在深色下要亮，在浅色下必须压深才读得清 */
      picked.push({ h, s, l });
      usedHue.push(h);
      if (picked.length >= 3) break;
    }

    while (picked.length < 3) {
      const base = picked[0] || rgbToHsl(124, 108, 255);
      picked.push({ h: (base.h + 48 * (picked.length + 1)) % 360, s: base.s * 0.9, l: base.l });
    }

    return { raw: picked };
  }

  /** accent 当文字/图标用时，浅色压深、深色提亮，直到对比度够 */
  function textTone(c, theme) {
    let { h, s, l } = c;
    if (theme === 'light') {
      s = clamp(s * 1.02, 0.36, 0.96);
      l = clamp(l, 0.34, 0.44);
      let out = hexOf({ h, s, l });
      let guard = 0;
      while (contrast(out, '#ffffff') < 5 && l > 0.18 && guard++ < 40) {
        l -= 0.008;
        out = hexOf({ h, s, l });
      }
      return out;
    }
    s = clamp(s * 1.05, 0.36, 1);
    l = clamp(l, 0.66, 0.9);
    let out = hexOf({ h, s, l });
    let guard = 0;
    while (contrast(out, '#0b0b10') < 5 && l < 0.9 && guard++ < 40) {
      l += 0.008;
      out = hexOf({ h, s, l });
    }
    return out;
  }

  /** 主色块（按钮、选中态）按主题取明度 */
  function accentTone(c, theme) {
    let { h, s, l } = c;
    if (theme === 'light') {
      s = clamp(s * 1.02, 0.36, 0.96);
      l = clamp(l, 0.36, 0.46);
      let out = hexOf({ h, s, l });
      let guard = 0;
      while (contrast(out, '#ffffff') < 4.5 && l > 0.2 && guard++ < 40) {
        l -= 0.008;
        out = hexOf({ h, s, l });
      }
      return out;
    }
    s = clamp(s * 1.08, 0.38, 1);
    l = clamp(l, 0.42, 0.68);
    return hexOf({ h, s, l });
  }

  function themeNow() {
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  }

  /** 主色上的文字：谁对比高用谁，别只靠亮度阈值 */
  function inkFor(accentHex) {
    return contrast(accentHex, '#0a0a12') > contrast(accentHex, '#ffffff') ? '#0a0a12' : '#ffffff';
  }

  function isLight(hexColor) {
    return luminance(hexColor) > 0.55;
  }

  let currentKey = '';
  let lastRaw = null;
  let lastPaint = null;
  let snapTimer = 0;

  function paint(palette, key) {
    const raw = palette && palette.raw && palette.raw.length >= 3 ? palette.raw : DEFAULT_RAW;
    const theme = themeNow();
    const tones = raw.slice(0, 3).map((c) => accentTone(c, theme));
    const root = document.documentElement;

    /* 过渡时长按感知色差决定，而不是永远 520ms：
       - 切主题：由圆形揭示接手，主色别再自己慢慢爬（会像两层动画打架）
       - 换封面但颜色几乎一样：直接落位，避免肉眼看不到却一直在跑插值
       - 明显换色：给长一点的插值，中间色才不脏 */
    let dur = 520;
    if (lastPaint) {
      if (lastPaint.theme !== theme) dur = 0;
      else {
        const d = Math.max(
          colorDistance(lastPaint.accent, tones[0]),
          colorDistance(lastPaint.accent2, tones[1]) * 0.7
        );
        dur = d < 3 ? 0 : d < 10 ? 240 : d < 26 ? 440 : 640;
      }
    }
    if (dur === 0) {
      root.classList.add('accent-snap');
      clearTimeout(snapTimer);
      snapTimer = setTimeout(() => root.classList.remove('accent-snap'), 48);
    }
    root.style.setProperty('--accent-dur', dur + 'ms');

    root.style.setProperty('--accent', tones[0]);
    root.style.setProperty('--accent-2', tones[1]);
    root.style.setProperty('--accent-3', tones[2]);
    root.style.setProperty('--accent-text', textTone(raw[0], theme));
    root.style.setProperty('--accent-ink', inkFor(tones[0]));
    currentKey = key || '';
    lastRaw = raw;
    lastPaint = { accent: tones[0], accent2: tones[1], theme };
    return { accent: tones[0], accent2: tones[1], accent3: tones[2], raw };
  }

  /* 切主题时不用重新解码封面：拿上一次的 raw 直接按新主题重算 tone。
     同步落色，View Transition 的新快照里就是最终颜色，不会在揭示结束后再跳一下 */
  function repaint() {
    if (!lastRaw) return null;
    return paint({ raw: lastRaw }, currentKey);
  }

  function reset() {
    return paint({ raw: DEFAULT_RAW }, '');
  }

  /**
   * Load an image url and derive palette, then paint.
   * Falls back progressively: cover -> gradient by hash of title -> default.
   */
  function fromUrl(url, key) {
    if (!url) return Promise.resolve(reset());
    if (key && key === currentKey) return Promise.resolve(null);
    return new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        resolve(paint(extract(img, img.naturalWidth, img.naturalHeight), key));
      };
      img.onerror = () => {
        resolve(reset());
      };
      img.src = url;
    });
  }

  /** deterministic palette from a string — used when a track has no artwork */
  function fromSeed(seed) {
    let h = 0;
    const s = String(seed || 'muonium');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    const palette = {
      raw: [
        { h, s: 0.72, l: 0.6 },
        { h: (h + 46) % 360, s: 0.78, l: 0.62 },
        { h: (h + 308) % 360, s: 0.7, l: 0.64 },
      ],
    };
    return paint(palette, 'seed:' + s);
  }

  MU.theme = { extract, fromUrl, fromSeed, reset, repaint, paint, isLight, rgbToHsl, hslToRgb };
})();
