/* ============================================================
   fest.js — 节日皮肤（冬季 / 圣诞）
   ------------------------------------------------------------
   data-fest 与 data-theme 正交：
     none | winter | xmas | auto(12 月圣诞，11–2 月冬季)
   装饰层只在 data-fest 存在时渲染，关闭时连 canvas 带计时器一起清掉。
   雪花用 canvas，暂停条件：减少动态、窗口隐藏/最小化、视频背景降档。
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;

  const DEFAULTS = { mode: 'none', motion: true, chosen: '', declined: '' };
  const MODES = ['none', 'winter', 'xmas', 'auto'];

  /* 雪花参数取自 v8 设计稿：周期 18–32s，横向漂移 ±10–22px，负延迟错相 */
  const FLAKES = [
    { x: 0.086, s: 12, o: 0.65, dur: 18, dx: 18, del: -2, sy: 0.18 },
    { x: 0.148, s: 8, o: 0.5, dur: 22, dx: -14, del: -9, sy: 0.1 },
    { x: 0.211, s: 5, o: 0.38, dur: 26, dx: 22, del: -15, sy: 0.79 },
    { x: 0.273, s: 12, o: 0.55, dur: 30, dx: -10, del: -6, sy: 0.18 },
    { x: 0.336, s: 8, o: 0.45, dur: 32, dx: 14, del: -20, sy: 0.18 },
    { x: 0.375, s: 5, o: 0.34, dur: 24, dx: -16, del: -12, sy: 0.15 },
    { x: 0.977, s: 8, o: 0.42, dur: 28, dx: -12, del: -3, sy: 0.84 },
    { x: 0.991, s: 5, o: 0.36, dur: 20, dx: 10, del: -17, sy: 0.8 },
  ];
  const FLAKES_LOW = [FLAKES[0], FLAKES[2], FLAKES[5], FLAKES[7]];
  const GIFTS = [
    { cls: 'fest-gift--1' },
    { cls: 'fest-gift--2' },
    { cls: 'fest-gift--3' },
  ];
  const BAUBLES = [
    [38, 38],
    [60, 52],
    [30, 66],
    [55, 78],
    [44, 90],
  ];

  let deco = null;
  let snow = null;
  let resizeObs = null;
  let themeObs = null;
  let lightsW = 0;
  let mq = null;

  function cfg() {
    const raw = (MU.state && MU.state.fest) || {};
    const out = Object.assign({}, DEFAULTS, raw);
    if (MODES.indexOf(out.mode) < 0) out.mode = 'none';
    return out;
  }

  /** auto：12 月圣诞，11 月到次年 2 月冬季，其余关闭 */
  function resolve(mode, date) {
    if (mode === 'winter' || mode === 'xmas') return mode;
    if (mode !== 'auto') return 'none';
    return seasonOf(date) || 'none';
  }

  /** 当前该推哪套皮肤：12 月圣诞，11 月与 1–2 月冬季，其余没有 */
  function seasonOf(date) {
    const m = (date || new Date()).getMonth() + 1;
    if (m === 12) return 'xmas';
    if (m === 11 || m === 1 || m === 2) return 'winter';
    return '';
  }

  /** 同一个冬天算一季：12 月和次年 1–2 月共用一个 key，拒绝一次整季不再问 */
  function seasonKey(date) {
    const d = date || new Date();
    const m = d.getMonth() + 1;
    const y = d.getFullYear();
    return 's' + (m <= 2 ? y - 1 : y);
  }

  function active() {
    return resolve(cfg().mode);
  }

  function set(patch) {
    const next = Object.assign({}, cfg(), patch);
    MU.state.fest = next;
    MU.store.set('fest', next, true);
    apply();
    MU.bus.emit('ui:fest', next);
  }

  /* ==================== DOM ==================== */
  function apply() {
    if (!deco) deco = document.getElementById('fest-deco');
    if (!deco) return;

    const fest = active();
    stopSnow();

    if (fest === 'none') {
      delete document.documentElement.dataset.fest;
      deco.replaceChildren();
      delete deco.dataset.fest;
      lightsW = 0;
      return;
    }

    document.documentElement.dataset.fest = fest;
    if (deco.dataset.fest !== fest) {
      deco.dataset.fest = fest;
      deco.replaceChildren();
      lightsW = 0;
      if (fest === 'winter') buildWinter();
      else buildXmas();
    }
    if (fest === 'winter') startSnow();
    else ensureLights();
  }

  function buildWinter() {
    deco.append(U.el('div', { class: 'fest-deco__scrim' }));
    deco.append(U.el('div', { class: 'fest-fog' }));
    deco.append(U.el('div', { class: 'fest-aurora' }));
    for (const c of ['tl', 'tr', 'bl', 'br']) {
      deco.append(U.el('span', { class: 'fest-frost fest-frost--' + c }));
    }
    deco.append(U.el('canvas', { class: 'fest-snow' }));
  }

  function buildXmas() {
    deco.append(U.el('div', { class: 'fest-deco__scrim' }));
    deco.append(U.el('div', { class: 'fest-warm' }));
    deco.append(U.el('div', { class: 'fest-hearth' }));

    for (const g of GIFTS) {
      const box = U.el('span', { class: 'fest-gift ' + g.cls });
      box.append(U.el('img', { src: 'assets/fest/gift.svg', alt: '', draggable: 'false' }));
      box.append(U.el('span', { class: 'fest-gift__rib-v' }));
      box.append(U.el('span', { class: 'fest-gift__rib-h' }));
      deco.append(box);
    }

    const tree = U.el('span', { class: 'fest-tree' });
    tree.append(U.el('img', { src: 'assets/fest/tree.svg', alt: '', draggable: 'false' }));
    tree.append(U.el('span', { class: 'fest-tree__star' }));
    for (const p of BAUBLES) {
      const b = U.el('span', { class: 'fest-bauble' });
      b.style.left = p[0] + '%';
      b.style.top = p[1] + '%';
      tree.append(b);
    }
    deco.append(tree);

    lightsW = 0;
    ensureLights();
  }

  /** 灯串按容器宽度实时生成，避免拉伸 viewBox 把灯泡压成椭圆 */
  function ensureLights() {
    if (!deco) return;
    const w = Math.round(deco.clientWidth);
    if (!w || (lightsW && Math.abs(w - lightsW) < 24)) return;
    const old = deco.querySelector('.fest-lights');
    if (old) old.remove();
    deco.append(buildLights(w));
    lightsW = w;
  }

  function buildLights(w) {
    const NS = 'http://www.w3.org/2000/svg';
    const width = Math.max(360, w);
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'fest-lights');
    svg.setAttribute('viewBox', '0 0 ' + width + ' 124');
    svg.setAttribute('aria-hidden', 'true');

    const wire = document.createElementNS(NS, 'path');
    wire.setAttribute('d', 'M 60 88 Q ' + width / 2 + ' 98 ' + (width - 60) + ' 88');
    wire.setAttribute('fill', 'none');
    wire.setAttribute('stroke-width', '2');
    wire.setAttribute('style', 'stroke:var(--dec-pine)');
    svg.appendChild(wire);

    const n = Math.max(4, Math.round(width / 129));
    const left = 60;
    const span = width - 120;
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0.5 : i / (n - 1);
      const x = left + span * t;
      const y = 88 + 2 * t * (1 - t) * 10;
      const color = i % 4 === 3 ? 'var(--dec-red)' : 'var(--dec-gold)';

      const drop = document.createElementNS(NS, 'line');
      drop.setAttribute('x1', x);
      drop.setAttribute('y1', y);
      drop.setAttribute('x2', x);
      drop.setAttribute('y2', y + 5);
      drop.setAttribute('stroke-width', '1.5');
      drop.setAttribute('style', 'stroke:var(--dec-pine)');
      svg.appendChild(drop);

      const glow = document.createElementNS(NS, 'circle');
      glow.setAttribute('cx', x);
      glow.setAttribute('cy', y + 9);
      glow.setAttribute('r', '13');
      glow.setAttribute('opacity', '0.2');
      glow.setAttribute('style', 'fill:' + color);
      svg.appendChild(glow);

      const core = document.createElementNS(NS, 'circle');
      core.setAttribute('cx', x);
      core.setAttribute('cy', y + 9);
      core.setAttribute('r', '4.5');
      core.setAttribute('style', 'fill:' + color);
      svg.appendChild(core);
    }
    return svg;
  }

  /* ==================== 雪 ==================== */
  function reduceMotion() {
    return !!MU.state.reduceMotion || (mq && mq.matches);
  }

  function staticMotion() {
    return !cfg().motion || reduceMotion();
  }

  function hasVideoBg() {
    return !!document.querySelector('#stage-bg video');
  }

  function startSnow() {
    stopSnow();
    const canvas = deco && deco.querySelector('.fest-snow');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    snow = {
      canvas,
      ctx,
      w: 0,
      h: 0,
      dpr: 1,
      t: 0,
      last: 0,
      raf: 0,
      low: false,
      videoBg: hasVideoBg(),
      fpsN: 0,
      fpsT: 0,
      color: snowColor(),
    };
    sizeSnow();
    if (staticMotion()) {
      drawStatic();
      return;
    }
    snow.raf = requestAnimationFrame(tick);
  }

  function stopSnow() {
    if (!snow) return;
    if (snow.raf) cancelAnimationFrame(snow.raf);
    snow = null;
  }

  function snowColor() {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--fest-deco-1').trim();
    return v || '#9cc3e8';
  }

  function sizeSnow() {
    if (!snow) return;
    const w = snow.canvas.clientWidth || (deco ? deco.clientWidth : 0);
    const h = snow.canvas.clientHeight || (deco ? deco.clientHeight : 0);
    if (!w || !h) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    snow.w = w;
    snow.h = h;
    snow.dpr = dpr;
    snow.canvas.width = Math.max(1, Math.round(w * dpr));
    snow.canvas.height = Math.max(1, Math.round(h * dpr));
    snow.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    snow.ctx.lineCap = 'round';
    snow.color = snowColor();
  }

  function tick(ts) {
    if (!snow) return;
    const st = snow;
    if (!st.last) st.last = ts;
    const dt = Math.min(0.05, Math.max(0, (ts - st.last) / 1000));
    st.last = ts;

    // 隐藏/最小化时不推进时间，回到前台不会瞬移
    const paused = document.hidden || document.body.classList.contains('is-background');
    if (!paused) {
      st.t += dt;
      st.fpsN++;
      st.fpsT += dt;
      if (st.fpsT >= 2) {
        const fps = st.fpsN / st.fpsT;
        if (!st.low && fps < 45) st.low = true;
        st.videoBg = hasVideoBg();
        st.fpsN = 0;
        st.fpsT = 0;
      }
      drawFrame(st);
    }
    st.raf = requestAnimationFrame(tick);
  }

  function fade(p) {
    if (p < 0.06) return p / 0.06;
    if (p > 0.88) return (1 - p) / 0.12;
    return 1;
  }

  function drawFrame(st) {
    const ctx = st.ctx;
    ctx.clearRect(0, 0, st.w, st.h);
    const shadow = !st.low && document.body.classList.contains('has-app-bg');
    const list = st.low || st.videoBg ? FLAKES_LOW : FLAKES;
    for (const f of list) {
      const p = (st.t / f.dur + -f.del / f.dur) % 1;
      const a = fade(p) * f.o;
      if (a <= 0.01) continue;
      const x = f.x * st.w + f.dx * p;
      const y = -70 + p * (st.h + 140);
      if (shadow) {
        ctx.shadowColor = 'rgba(36, 62, 96, 0.45)';
        ctx.shadowBlur = 2;
        ctx.shadowOffsetY = 1;
      } else {
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
      }
      drawFlake(ctx, x, y, f.s / 2, a, st.color);
    }
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  }

  function drawStatic() {
    if (!snow) return;
    const st = snow;
    const ctx = st.ctx;
    ctx.clearRect(0, 0, st.w, st.h);
    for (const f of FLAKES) {
      drawFlake(ctx, f.x * st.w, f.sy * st.h, f.s / 2, f.o * 0.9, st.color);
    }
  }

  /** 六臂雪花：三条长轴 + 每端两段小枝，尺寸小的时候省掉小枝 */
  function drawFlake(ctx, x, y, r, alpha, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(0.8, r * 0.1);
    const branch = r >= 4;
    for (let i = 0; i < 3; i++) {
      const a = (i * Math.PI) / 3;
      const dx = Math.cos(a) * r;
      const dy = Math.sin(a) * r;
      ctx.beginPath();
      ctx.moveTo(-dx, -dy);
      ctx.lineTo(dx, dy);
      ctx.stroke();
      if (!branch) continue;
      for (const s of [-1, 1]) {
        const bx = s * dx * 0.55;
        const by = s * dy * 0.55;
        for (const off of [0.75, -0.75]) {
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + Math.cos(a + off) * r * 0.32, by + Math.sin(a + off) * r * 0.32);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  /* ==================== 生命周期 ==================== */
  function init() {
    deco = document.getElementById('fest-deco');
    if (!deco) return;

    mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    if (mq) {
      const onMq = () => apply();
      if (mq.addEventListener) mq.addEventListener('change', onMq);
      else if (mq.addListener) mq.addListener(onMq);
    }

    if (window.ResizeObserver) {
      resizeObs = new ResizeObserver(() => {
        if (!snow) {
          if (active() === 'xmas') ensureLights();
          return;
        }
        sizeSnow();
        if (staticMotion()) drawStatic();
        if (active() === 'xmas') ensureLights();
      });
      resizeObs.observe(deco);
    }

    if (window.MutationObserver) {
      themeObs = new MutationObserver(() => {
        if (!snow) return;
        snow.color = snowColor();
        if (staticMotion()) drawStatic();
      });
      themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-fest'] });
    }

    apply();
    setTimeout(maybePrompt, 1600);
  }

  /** 进入应用时按季节问一次：12 月圣诞，11 月与 1–2 月冬季。
      - 明确选过「关闭」就永不再问；
      - 已经选了圣诞时，冬天不再反向劝回冬季；
      - 11 月选了冬季、到 12 月仍会问一次要不要换圣诞（圣诞优先）；
      - 点「先不用」本季不再问。 */
  function maybePrompt() {
    const c = cfg();
    if (c.mode === 'auto') return;
    if (c.chosen === 'none' || c.chosen === 'xmas') return;
    const modal = document.getElementById('modal');
    if (modal && !modal.hidden) return;
    if (document.body.classList.contains('lyr-open')) return;

    const now = new Date();
    const season = seasonOf(now);
    if (!season || c.mode === season) return;
    const key = seasonKey(now);
    if (c.declined === key) return;
    showPrompt(season, key);
  }

  function showPrompt(season, key) {
    const xmas = season === 'xmas';
    const body = U.el('div', { class: 'fest-prompt' });
    body.appendChild(U.el('div', { class: 'modal__title', text: xmas ? '冰冰冰今天是圣诞节' : '冰冰冰今天是冬天' }));
    body.appendChild(
      U.el('div', {
        class: 'modal__desc',
        text: xmas
          ? '要更换成圣诞主题吗？不想更换的话，也可以在设置里自己随时更换。'
          : '要更换成冬季主题吗？不想更换的话，也可以在设置里自己随时更换。',
      })
    );

    const foot = U.el('div', { class: 'modal__foot' });
    const later = U.el('button', { class: 'btn', type: 'button', text: '先不用' });
    const go = U.el('button', { class: 'btn btn--primary', type: 'button', text: xmas ? '换成圣诞主题' : '换成冬季主题' });
    foot.append(later, go);
    body.appendChild(foot);

    let done = false;
    const off = MU.bus.on('ui:modalClose', () => {
      off();
      if (done) return;
      done = true;
      decline(key);
    });

    later.addEventListener('click', () => {
      if (done) return;
      done = true;
      decline(key);
      MU.bus.emit('ui:modalClose');
    });
    go.addEventListener('click', () => {
      if (done) return;
      done = true;
      set({ mode: season, chosen: season });
      MU.bus.emit('ui:modalClose');
    });

    MU.bus.emit('ui:modal', { content: body });
  }

  function decline(key) {
    const next = Object.assign({}, cfg(), { declined: key });
    MU.state.fest = next;
    MU.store.set('fest', next, true);
  }

  MU.fest = { init, apply, set, cfg, active, resolve, seasonOf, seasonKey, DEFAULTS };
})();
