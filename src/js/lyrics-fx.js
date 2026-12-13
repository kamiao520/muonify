/* ============================================================
   lyrics-fx.js — 瀑布版式的「打击轨道」
   拍点先对齐音频时钟，粒子落点 = 拍点；命中当前行左侧竖条时
   触发震动 / 冲击环 / 溅射。只读歌词 DOM 与 beatGrid，不改播放链路。
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;

  const FALL = 0.42;          // 粒子从顶部落到当前行的时间（秒）
  const MAX_PARTICLES = 28;
  const MAX_IMPACTS = 12;
  const MAX_SPARKS = 80;
  const HIT_PAD = 8;          // 命中窗口（px）
  const BEAT_TOL = 0.16;      // 拍点与句首的接近判定（秒）

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function hexA(hex, alpha) {
    const h = String(hex || '').replace('#', '').trim();
    if (h.length !== 6) return 'rgba(124,108,255,' + alpha + ')';
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }

  class LyricsFx {
    constructor() {
      this.stage = null;
      this.canvas = null;
      this.g = null;
      this.flashEl = null;
      this.enabled = false;
      this.open = false;
      this.track = null;
      this.doc = null;
      this.lineEl = null;

      this._raf = 0;
      this._lastFrameAt = 0;
      this._lastT = 0;
      this._w = 0;
      this._h = 0;
      this._dpr = 1;
      this._reduce = false;
      this._colors = { a: '#7c6cff', b: '#ff6ba8' };

      this._particles = [];
      this._impacts = [];
      this._sparks = [];
      this._grid = null;
      this._gridToken = 0;
      this._cursor = 0;
      this._hitTimer = 0;

      // 诊断用
      this.hits = 0;
      this.spawned = 0;
    }

    /* ---------------- 生命周期 ---------------- */

    attach(stage) {
      if (!stage || this.stage === stage) return;
      this.stage = stage;

      const layer = U.el('div', { id: 'lyr-fx' });
      const flash = U.el('div', { id: 'lyr-fx-flash' });
      const canvas = U.el('canvas');
      layer.appendChild(flash);
      layer.appendChild(canvas);
      stage.appendChild(layer);

      this.canvas = canvas;
      this.flashEl = flash;
      this.g = canvas.getContext('2d');
      this._refreshTheme();
      this._resize();

      if (window.ResizeObserver) {
        this._ro = new ResizeObserver(() => this._resize());
        this._ro.observe(stage);
      }
      window.addEventListener('resize', () => this._resize());
      MU.bus.on('player:playstate', () => this._syncLoop());
      document.addEventListener('visibilitychange', () => this._syncLoop());
    }

    setStyle(style) {
      this.enabled = style === 'cascade';
      if (this.enabled) this._refreshTheme();
      else this._clear();
      this._syncLoop();
    }

    onOpen() {
      this.open = true;
      this._refreshTheme();
      this._syncLoop();
    }

    onClose() {
      this.open = false;
      this._syncLoop();
      this._clear();
    }

    onTrack(track) {
      this.track = track || null;
      this.doc = null;
      this.lineEl = null;
      this._grid = null;
      this._gridToken++;
      this._clear();
      this._syncLoop();
    }

    setLyrics(doc, track) {
      this.doc = doc || null;
      if (track) this.track = track;
      this._refreshTheme();
      this._grid = null;
      this._resetCursor(this._now());
      this._loadGrid();
    }

    setActiveLine(el) {
      // 切句瞬间把上一行的命中状态清掉，避免竖条停在被砸宽的样子
      if (this.lineEl && this.lineEl !== el && this.lineEl.style) {
        this.lineEl.style.setProperty('--cascade-hit', '0');
      }
      this.lineEl = el || null;
    }

    /* ---------------- 节拍 ---------------- */

    _loadGrid() {
      const track = this.track;
      if (!track || !MU.beatGrid) return;
      const token = ++this._gridToken;
      MU.beatGrid
        .get(track)
        .then((cached) => {
          if (token !== this._gridToken) return;
          if (cached) {
            this._grid = cached;
            this._resetCursor(this._now());
            return;
          }
          MU.beatGrid.analyze(track).then((grid) => {
            if (token !== this._gridToken || !grid) return;
            this._grid = grid;
            this._resetCursor(this._now());
          });
        })
        .catch(() => {});
    }

    _beats() {
      if (this._grid && Array.isArray(this._grid.beats) && this._grid.beats.length) {
        return this._grid.beats;
      }
      // 没网格时退回句首锚点：每句第一字的时间当拍点，宁少不滥
      const lines = (this.doc && this.doc.lines) || [];
      const out = [];
      for (const l of lines) {
        if (l && Number(l.time) > 0) out.push(Number(l.time));
      }
      return out;
    }

    _resetCursor(t) {
      const beats = this._beats();
      let lo = 0;
      let hi = beats.length;
      const from = t - FALL;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (beats[mid] < from) lo = mid + 1;
        else hi = mid;
      }
      this._cursor = lo;
    }

    _levelFor(beatTime, idx) {
      if (!(this._grid && this._grid.beats)) return 2; // 句首锚点只给中档
      const lines = (this.doc && this.doc.lines) || [];
      for (const l of lines) {
        if (l && Math.abs(Number(l.time) - beatTime) <= BEAT_TOL) return 3;
      }
      return idx % 4 === 0 ? 2 : 1;
    }

    /* ---------------- 循环 ---------------- */

    _now() {
      const a = MU.player && MU.player.audio;
      return a ? a.currentTime || 0 : 0;
    }

    _syncLoop() {
      const audio = MU.player && MU.player.audio;
      const should = this.enabled && this.open && this.g && audio && !audio.paused && !document.hidden;
      if (should) this._startLoop();
      else this._stopLoop();
    }

    _startLoop() {
      if (this._raf) return;
      const tick = (ts) => {
        if (!this._raf) return;
        this._frame(ts);
        this._raf = requestAnimationFrame(tick);
      };
      this._lastFrameAt = 0;
      this._lastT = this._now();
      this._raf = requestAnimationFrame(tick);
    }

    _stopLoop() {
      if (this._raf) cancelAnimationFrame(this._raf);
      this._raf = 0;
    }

    _frame(ts) {
      if (!this.g) {
        this._raf = 0;
        return;
      }
      // 60fps 足够，高刷屏不跑满
      if (ts && this._lastFrameAt && ts - this._lastFrameAt < 15) return;
      this._lastFrameAt = ts || 0;

      const audio = MU.player && MU.player.audio;
      if (!audio || audio.paused) return;
      // 节奏模式接管画面时让位，避免两套震动叠在一起
      if (this.stage && this.stage.classList.contains('is-rhythm')) return;
      const t = audio.currentTime || 0;

      if (this._lastT && Math.abs(t - this._lastT) > 0.5) {
        // 拖动进度：清掉在飞的粒子，避免它们落在新位置的行上
        this._resetCursor(t);
        this._particles = [];
        this._impacts = [];
        this._sparks = [];
      }
      this._lastT = t;
      this._reduce = !!(MU.state && MU.state.reduceMotion);

      this._schedule(t);
      this._update(t);
      this._draw(t);
    }

    _schedule(t) {
      const beats = this._beats();
      if (!beats.length) return;
      if (this._cursor >= beats.length) return;

      while (this._cursor < beats.length) {
        const bt = beats[this._cursor];
        if (bt - FALL > t) break;
        const idx = this._cursor;
        this._cursor++;
        if (bt < t - 0.08) continue;
        this._spawn(bt, t, this._levelFor(bt, idx));
      }
    }

    _spawn(landAt, t, level) {
      if (this._particles.length >= MAX_PARTICLES) return;
      this._particles.push({ born: t, landAt, level, off: 0, main: true, p: 0 });
      this.spawned++;
      const extra = level >= 3 ? 3 : level === 2 ? 2 : 0;
      for (let i = 0; i < extra; i++) {
        if (this._particles.length >= MAX_PARTICLES) break;
        const dir = i % 2 === 0 ? 1 : -1;
        this._particles.push({
          born: t + i * 0.02,
          landAt,
          level,
          off: dir * (8 + i * 4),
          main: false,
          p: 0,
        });
      }
    }

    _lineEl() {
      if (this.lineEl && this.lineEl.isConnected && this.lineEl.dataset.state === 'current') {
        return this.lineEl;
      }
      return this.stage ? this.stage.querySelector('.lyr-line[data-state="current"]') : null;
    }

    _target() {
      const el = this._lineEl();
      if (!el || !this.stage) return null;
      const r = el.getBoundingClientRect();
      const s = this.stage.getBoundingClientRect();
      if (!r.height) return null;
      return { x: r.left - s.left + 66, y: r.top - s.top + r.height / 2, el };
    }

    _update(t) {
      const target = this._target();
      const keep = [];
      for (const p of this._particles) {
        const span = Math.max(0.05, p.landAt - p.born);
        p.p = clamp((t - p.born) / span, 0, 1);
        if (p.p >= 1) {
          if (target) this._impact(p, target, t);
          continue;
        }
        keep.push(p);
      }
      this._particles = keep;
    }

    _impact(p, target, t) {
      const x = target.x + (p.off || 0);
      const y = target.y;
      if (p.main) {
        this.hits++;
        this._impacts.push({ x, y, t0: t, level: p.level });
        if (this._impacts.length > MAX_IMPACTS) this._impacts.shift();
        this._feedback(p.level, target.el);
      }
      const count = p.main ? (p.level >= 3 ? 9 : p.level === 2 ? 5 : 2) : 1;
      for (let i = 0; i < count; i++) this._spawnSpark(x, y, p.level, t);
      if (this._sparks.length > MAX_SPARKS) {
        this._sparks.splice(0, this._sparks.length - MAX_SPARKS);
      }
    }

    _spawnSpark(x, y, level, t) {
      const a = Math.random() * Math.PI * 2;
      const sp = 60 + Math.random() * 140;
      this._sparks.push({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 50,
        t0: t,
        r: 1.4 + Math.random() * 1.8,
        color: level >= 3 ? this._colors.b : this._colors.a,
      });
    }

    _feedback(level, el) {
      if (!el) return;
      const v = level >= 3 ? 1 : level === 2 ? 0.62 : 0.32;
      el.style.setProperty('--cascade-hit', String(v));
      clearTimeout(this._hitTimer);
      this._hitTimer = setTimeout(() => {
        if (el.isConnected) el.style.setProperty('--cascade-hit', '0');
      }, 170);

      if (this._reduce || typeof el.animate !== 'function') return;
      const amp = level >= 3 ? 1.8 : level === 2 ? 1.1 : 0.4;
      const dur = level >= 3 ? 200 : 140;
      el.animate(
        [
          { transform: 'translateX(0)' },
          { transform: 'translateX(-' + amp + 'px)' },
          { transform: 'translateX(' + amp + 'px)' },
          { transform: 'translateX(0)' },
        ],
        { duration: dur, easing: 'ease-out' }
      );

      if (level >= 2 && this.flashEl) {
        this.flashEl.animate(
          [{ opacity: level >= 3 ? 0.16 : 0.07 }, { opacity: 0 }],
          { duration: 240, easing: 'ease-out' }
        );
      }
    }

    _releaseHit() {
      const el = this.lineEl;
      if (el && el.style) el.style.setProperty('--cascade-hit', '0');
    }

    _clear() {
      this._particles = [];
      this._impacts = [];
      this._sparks = [];
      if (this.g) this.g.clearRect(0, 0, this._w, this._h);
      this._releaseHit();
    }

    /* ---------------- 绘制 ---------------- */

    _refreshTheme() {
      const cs = getComputedStyle(document.documentElement);
      this._colors.a = (cs.getPropertyValue('--accent') || '').trim() || '#7c6cff';
      this._colors.b = (cs.getPropertyValue('--accent-2') || '').trim() || '#ff6ba8';
    }

    _resize() {
      if (!this.stage || !this.canvas) return;
      const r = this.stage.getBoundingClientRect();
      this._w = Math.max(1, Math.round(r.width));
      this._h = Math.max(1, Math.round(r.height));
      this._dpr = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = Math.round(this._w * this._dpr);
      this.canvas.height = Math.round(this._h * this._dpr);
      this.canvas.style.width = this._w + 'px';
      this.canvas.style.height = this._h + 'px';
      if (this.g) this.g.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
      this._draw(this._now());
    }

    _draw(t) {
      const g = this.g;
      if (!g) return;
      g.clearRect(0, 0, this._w, this._h);
      if (this._reduce) return;

      const target = this._target();
      const c1 = this._colors.a;
      const c2 = this._colors.b;
      const top = -18;

      if (target) {
        for (const p of this._particles) {
          const y = top + (target.y - top) * p.p * p.p;
          const x = target.x + (p.off || 0);
          const grad = g.createLinearGradient(0, y - 30, 0, y + 3);
          grad.addColorStop(0, hexA(c1, 0));
          grad.addColorStop(1, hexA(c1, p.main ? 0.6 : 0.3));
          g.strokeStyle = grad;
          g.lineWidth = p.main ? 2 : 1;
          g.beginPath();
          g.moveTo(x, y - (p.main ? 30 : 16));
          g.lineTo(x, y);
          g.stroke();

          g.save();
          g.shadowColor = hexA(c1, 0.9);
          g.shadowBlur = p.main ? 16 : 8;
          g.fillStyle = hexA(p.level >= 2 ? c2 : c1, 0.95);
          g.beginPath();
          g.arc(x, y, p.main ? 4 : 2.2, 0, Math.PI * 2);
          g.fill();
          g.restore();

          // 落点准星：命中前 18% 的行程里浮出一圈
          if (p.main && p.p > 0.82) {
            const k = (p.p - 0.82) / 0.18;
            g.strokeStyle = hexA(c1, 0.4 * (1 - k * 0.35));
            g.lineWidth = 1;
            g.beginPath();
            g.arc(target.x, target.y, 8 + 7 * k, 0, Math.PI * 2);
            g.stroke();
          }
        }
      }

      for (const it of this._impacts) {
        const age = t - it.t0;
        if (age < 0 || age > 0.5) continue;
        const k = age / 0.5;
        const c = it.level >= 3 ? c2 : c1;
        // 命中点的一团爆闪，静态帧里也能看出“砸到了”
        const burst = g.createRadialGradient(it.x, it.y, 0, it.x, it.y, 28 + 20 * k);
        burst.addColorStop(0, hexA(c, 0.5 * (1 - k)));
        burst.addColorStop(1, hexA(c, 0));
        g.fillStyle = burst;
        g.beginPath();
        g.arc(it.x, it.y, 28 + 20 * k, 0, Math.PI * 2);
        g.fill();

        g.strokeStyle = hexA(c, 0.85 * (1 - k));
        g.lineWidth = it.level >= 3 ? 2.2 : 1.5;
        g.beginPath();
        g.arc(it.x, it.y, 7 + 32 * k, 0, Math.PI * 2);
        g.stroke();
        // 第二圈慢半拍，制造“砸下去又弹开”的层次
        g.strokeStyle = hexA(c1, 0.4 * (1 - k));
        g.lineWidth = 1;
        g.beginPath();
        g.arc(it.x, it.y, 3 + 16 * k, 0, Math.PI * 2);
        g.stroke();
      }

      for (const s of this._sparks) {
        const age = t - s.t0;
        if (age < 0 || age > 0.5) continue;
        const x = s.x + s.vx * age;
        const y = s.y + s.vy * age + 60 * age * age;
        g.globalAlpha = 1 - age / 0.5;
        g.fillStyle = hexA(s.color, 0.9);
        g.beginPath();
        g.arc(x, y, s.r * (1 - age / 0.6), 0, Math.PI * 2);
        g.fill();
      }
      g.globalAlpha = 1;

      this._impacts = this._impacts.filter((it) => t - it.t0 <= 0.5);
      this._sparks = this._sparks.filter((s) => t - s.t0 <= 0.5);
    }
  }

  window.MU.lyricsFx = new LyricsFx();
})();
