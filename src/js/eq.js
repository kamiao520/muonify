/* ============================================================
   eq.js — 10 段均衡器
   预设只是几组固定的增益；拉杆一动就进「自定义」。
   关闭时把全部增益归零，等于完全旁路。
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;

  const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const FLAT = BANDS.map(() => 0);

  const PRESETS = {
    flat: { name: '平坦', gains: FLAT.slice() },
    pop: { name: '流行', gains: [-1, 0, 1, 2, 3, 2, 1, 0, -1, -1] },
    rock: { name: '摇滚', gains: [4, 3, 1, -1, -1, 1, 2, 3, 3, 2] },
    jazz: { name: '爵士', gains: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3] },
    classical: { name: '古典', gains: [2, 1, 0, 0, 0, 0, -1, -1, 1, 2] },
    electronic: { name: '电子', gains: [5, 4, 1, 0, -1, 1, 0, 2, 4, 3] },
    vocal: { name: '人声', gains: [-2, -2, 0, 2, 4, 4, 3, 1, 0, -1] },
    bass: { name: '低音', gains: [7, 6, 4, 2, 0, 0, 0, 0, 0, 0] },
  };

  const DEFAULT = { on: false, preset: 'flat', gains: FLAT.slice() };

  function cfg() {
    if (!MU.state.eq || typeof MU.state.eq !== 'object') MU.state.eq = JSON.parse(JSON.stringify(DEFAULT));
    const e = MU.state.eq;
    if (!Array.isArray(e.gains) || e.gains.length !== BANDS.length) e.gains = FLAT.slice();
    if (!PRESETS[e.preset]) e.preset = 'flat';
    if (typeof e.on !== 'boolean') e.on = false;
    return e;
  }

  function apply() {
    const e = cfg();
    if (MU.player && MU.player.applyEq) MU.player.applyEq(e.gains, e.on);
    MU.store.save();
    MU.bus.emit('eq:changed');
  }

  function setOn(on) {
    cfg().on = !!on;
    apply();
  }

  function setPreset(key) {
    const p = PRESETS[key];
    if (!p) return;
    const e = cfg();
    e.preset = key;
    e.gains = p.gains.slice();
    apply();
  }

  function setGain(i, value) {
    const e = cfg();
    const v = Math.max(-12, Math.min(12, Math.round(Number(value) || 0)));
    e.gains[i] = v;
    e.preset = 'custom';
    apply();
  }

  function presetName() {
    const e = cfg();
    return e.preset === 'custom' ? '自定义' : (PRESETS[e.preset] || PRESETS.flat).name;
  }

  function fmtHz(hz) {
    return hz >= 1000 ? hz / 1000 + 'k' : String(hz);
  }

  function fmtDb(v) {
    return (v > 0 ? '+' : '') + v;
  }

  /* ---------------- 面板 ---------------- */
  function open(opts) {
    if (document.querySelector('.eq-layer')) return null;
    const notify = opts && typeof opts.onChange === 'function' ? opts.onChange : null;

    const layer = U.el('div', { class: 'bglib-layer eq-layer' });
    const panel = U.el('div', { class: 'bglib-panel eq-panel' });
    const head = U.el('div', { class: 'bglib-panel__head' });
    head.appendChild(U.el('div', { class: 'modal__title', text: '均衡器' }));
    head.appendChild(U.el('small', { text: '10 段增益，调整会立即生效；关闭时完全旁路' }));
    const done = U.el('button', { class: 'bglib-panel__done', text: '完成' });
    head.appendChild(done);
    const body = U.el('div', { class: 'bglib-panel__body eq-body' });

    // 启用开关
    const top = U.el('div', { class: 'eq-top' });
    const topLeft = U.el('div');
    topLeft.appendChild(U.el('div', { text: '启用均衡器' }));
    topLeft.appendChild(U.el('small', { text: '关掉后声音完全不经过这些滤波器' }));
    top.appendChild(topLeft);
    const sw = U.el('button', { class: 'switch', type: 'button' });
    sw.setAttribute('role', 'switch');
    top.appendChild(sw);
    body.appendChild(top);

    // 预设
    const chips = U.el('div', { class: 'eq-chips' });
    body.appendChild(chips);

    // 拉杆
    const rows = U.el('div', { class: 'eq-rows' });
    const inputs = [];
    const dbs = [];
    BANDS.forEach((hz, i) => {
      const row = U.el('div', { class: 'eq-row' });
      row.appendChild(U.el('span', { class: 'eq-hz', text: fmtHz(hz) }));
      const input = U.el('input', { type: 'range', class: 'slider eq-slider', min: '-12', max: '12', step: '1', value: '0' });
      input.addEventListener('input', () => {
        setGain(i, input.value);
        dbs[i].textContent = fmtDb(Number(input.value));
        paint();
      });
      row.appendChild(input);
      const db = U.el('span', { class: 'eq-db', text: '0' });
      row.appendChild(db);
      inputs.push(input);
      dbs.push(db);
      rows.appendChild(row);
    });
    body.appendChild(rows);

    const foot = U.el('div', { class: 'eq-foot' });
    const reset = U.el('button', { class: 'btn', text: '重置为平坦' });
    reset.addEventListener('click', () => {
      setPreset('flat');
      paint();
    });
    foot.appendChild(reset);
    foot.appendChild(U.el('div', { class: 'set-hint', text: '低频过多会糊，高频过多会刺；±3 dB 以内通常最自然。' }));
    body.appendChild(foot);

    panel.append(head, body);
    layer.appendChild(panel);
    document.body.appendChild(layer);

    const paint = () => {
      const e = cfg();
      sw.classList.toggle('is-on', e.on);
      sw.setAttribute('aria-checked', e.on ? 'true' : 'false');
      panel.classList.toggle('is-off', !e.on);
      for (const b of chips.children) b.classList.toggle('is-active', b.dataset.key === e.preset);
      inputs.forEach((input, i) => {
        input.value = String(e.gains[i]);
        input.style.setProperty('--fill', (((e.gains[i] + 12) / 24) * 100).toFixed(1) + '%');
        dbs[i].textContent = fmtDb(e.gains[i]);
      });
      if (notify) notify();
    };

    for (const key of Object.keys(PRESETS)) {
      const b = U.el('button', { class: 'eq-chip', type: 'button', text: PRESETS[key].name });
      b.dataset.key = key;
      b.addEventListener('click', () => {
        setPreset(key);
        paint();
      });
      chips.appendChild(b);
    }

    const custom = U.el('button', { class: 'eq-chip', type: 'button', text: '自定义' });
    custom.dataset.key = 'custom';
    custom.addEventListener('click', () => {
      // 自定义只是把当前拉杆固定下来，不重置
      cfg().preset = 'custom';
      MU.store.save();
      paint();
    });
    chips.appendChild(custom);

    sw.addEventListener('click', () => {
      setOn(!cfg().on);
      paint();
    });

    const close = () => {
      layer.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    done.addEventListener('click', close);
    layer.addEventListener('click', (e) => {
      if (e.target === layer) close();
    });
    document.addEventListener('keydown', onKey);

    paint();
    return { close };
  }

  MU.EQ = {
    BANDS,
    PRESETS,
    get: cfg,
    presetName,
    setOn,
    setPreset,
    setGain,
    open,
  };
})();
