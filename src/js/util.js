/* ============================================================
   util.js — DOM helpers, formatting, tiny event bus
   ============================================================ */
(function () {
  'use strict';

  const MU = (window.MU = window.MU || {});

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'html') node.innerHTML = v;
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else node.setAttribute(k, v);
      }
    }
    if (children) {
      (Array.isArray(children) ? children : [children]).forEach((c) => {
        if (c == null) return;
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      });
    }
    return node;
  }

  function icon(name, cls) {
    const tpl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    tpl.setAttribute('class', 'ic ' + (cls || ''));
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + name);
    tpl.appendChild(use);
    return tpl;
  }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return m + ':' + String(s).padStart(2, '0');
  }

  function clamp(v, a, b) {
    return Math.min(b, Math.max(a, v));
  }

  function debounce(fn, ms) {
    let t = 0;
    return function () {
      const args = arguments;
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  function throttle(fn, ms) {
    let last = 0;
    let timer = 0;
    return function () {
      const now = performance.now();
      const args = arguments;
      const self = this;
      const wait = ms - (now - last);
      if (wait <= 0) {
        last = now;
        fn.apply(self, args);
      } else if (!timer) {
        timer = setTimeout(() => {
          timer = 0;
          last = performance.now();
          fn.apply(self, args);
        }, wait);
      }
    };
  }

  function uid(prefix) {
    return (prefix || 'id') + '_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  // simple bus
  class Bus {
    constructor() {
      this.map = new Map();
    }
    on(evt, fn) {
      if (!this.map.has(evt)) this.map.set(evt, new Set());
      this.map.get(evt).add(fn);
      return () => this.off(evt, fn);
    }
    off(evt, fn) {
      const set = this.map.get(evt);
      if (set) set.delete(fn);
    }
    emit(evt, payload) {
      const set = this.map.get(evt);
      if (set) for (const fn of Array.from(set)) {
        try {
          fn(payload);
        } catch (err) {
          console.error('[bus]', evt, err);
        }
      }
    }
  }

  function bytesToText(buf, offset, length, enc) {
    const view = new Uint8Array(buf, offset, length);
    if (enc === 'utf16le') {
      let s = '';
      for (let i = 0; i + 1 < view.length; i += 2) s += String.fromCharCode(view[i] | (view[i + 1] << 8));
      return s;
    }
    if (enc === 'utf16be') {
      let s = '';
      for (let i = 0; i + 1 < view.length; i += 2) s += String.fromCharCode((view[i] << 8) | view[i + 1]);
      return s;
    }
    try {
      return new TextDecoder(enc || 'utf-8').decode(view).replace(/\u0000/g, '');
    } catch {
      return '';
    }
  }

  function stripNull(s) {
    return (s || '').replace(/\u0000+$/g, '').trim();
  }

  function getExt(name) {
    const i = name.lastIndexOf('.');
    return i < 0 ? '' : name.slice(i).toLowerCase();
  }

  function baseName(p) {
    const s = p.replace(/\\/g, '/');
    return s.slice(s.lastIndexOf('/') + 1);
  }

  function dirName(p) {
    const s = p.replace(/\\/g, '/');
    const i = s.lastIndexOf('/');
    return i < 0 ? '' : p.slice(0, p.replace(/\\/g, '/').lastIndexOf('/'));
  }

  function stemOf(p) {
    const b = baseName(p);
    const i = b.lastIndexOf('.');
    return i < 0 ? b : b.slice(0, i);
  }

  // escape for use in HTML strings only when necessary; we prefer textContent
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function highlight(text, q) {
    // returns a DocumentFragment with <mark>-like spans, safe by construction
    const frag = document.createDocumentFragment();
    if (!q) {
      frag.appendChild(document.createTextNode(text));
      return frag;
    }
    const lower = text.toLowerCase();
    const needle = q.toLowerCase();
    let i = 0;
    let idx;
    while ((idx = lower.indexOf(needle, i)) >= 0) {
      if (idx > i) frag.appendChild(document.createTextNode(text.slice(i, idx)));
      const mark = document.createElement('em');
      mark.className = 'hl';
      mark.textContent = text.slice(idx, idx + needle.length);
      frag.appendChild(mark);
      i = idx + needle.length;
    }
    if (i < text.length) frag.appendChild(document.createTextNode(text.slice(i)));
    return frag;
  }

  function artUrl(track) {
    const url = MU.tags && MU.tags.coverUrl ? MU.tags.coverUrl(track) : '';
    return url || 'assets/logo.png';
  }

  /**
   * 音质标签。远程曲目用音源返回的实测码率，本地曲目按容器判断。
   * @returns {{text: string, kind: 'lossless'|'lossy'}|null}
   */
  const LOSSLESS_EXT = new Set(['.flac', '.wav', '.ape', '.aiff', '.aif', '.alac']);
  function qualityOf(track) {
    if (!track) return null;
    if (track.audio && track.audio.label) {
      return { text: track.audio.label, kind: track.audio.label === '无损' ? 'lossless' : 'lossy' };
    }
    if (track.isRemote) return null;
    const ext = (track.ext || '').toLowerCase();
    if (LOSSLESS_EXT.has(ext)) return { text: '无损', kind: 'lossless' };
    return null;
  }

  MU.util = {
    $,
    $$,
    el,
    icon,
    fmtTime,
    clamp,
    debounce,
    throttle,
    uid,
    Bus,
    bytesToText,
    stripNull,
    getExt,
    baseName,
    dirName,
    stemOf,
    esc,
    highlight,
    artUrl,
    qualityOf,
  };
  MU.bus = new Bus();
})();
