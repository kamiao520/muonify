/* ============================================================
   desktop-lyric.js — 桌面歌词窗口
   只负责画和转发指令；歌词、进度、主色都由主窗口推过来。
   ============================================================ */
(function () {
  'use strict';

  const api = window.muonium;
  const $ = (id) => document.getElementById(id);

  const el = {
    root: $('dl'),
    cur: $('cur'),
    fill: $('cur-fill'),
    fillText: $('cur-fill-text'),
    tr: $('tr'),
    next: $('next'),
    play: $('play'),
    lock: $('lock'),
  };

  let fontSize = 30;

  function setLine(text) {
    el.cur.textContent = text;
    el.fillText.textContent = text;
  }

  /** 已唱层宽度 = 底字宽度 × 进度。底字被省略号截断时也按它的可见宽度算 */
  function paintProgress(p) {
    const w = el.cur.clientWidth || 0;
    if (!w) {
      el.fill.style.width = '0px';
      return;
    }
    el.fillText.style.width = w + 'px';
    el.fill.style.width = Math.round(w * p) + 'px';
  }

  function render(state) {
    const d = state || {};
    if (d.accent) el.root.style.setProperty('--accent', d.accent);

    const hasTrack = !!d.track;
    el.root.classList.toggle('is-idle', !hasTrack);
    if (!hasTrack) {
      setLine('在 Muonify 里播放一首歌');
      el.tr.hidden = true;
      el.next.textContent = '';
      el.play.classList.remove('is-playing');
      paintProgress(0);
      return;
    }

    const pending = !!d.pending;
    setLine(pending ? '正在获取歌词…' : d.cur || (d.next ? d.next : '· · ·'));
    // 前奏还没到第一句：把下一句顶上来，别显示一串省略号
    const nextText = !pending && !d.cur && d.next ? '' : d.next || '';
    el.next.textContent = nextText;
    el.tr.textContent = pending ? '' : d.tr || '';
    el.tr.hidden = !el.tr.textContent;

    const p = pending ? 0 : Math.min(1, Math.max(0, Number(d.progress) || 0));
    paintProgress(p);
    el.play.classList.toggle('is-playing', !!d.playing);
  }

  function applyUi(ui) {
    if (!ui) return;
    if (ui.fontSize) {
      fontSize = ui.fontSize;
      document.documentElement.style.setProperty('--fs', fontSize + 'px');
    }
    el.root.classList.toggle('is-locked', !!ui.locked);
    el.lock.title = ui.locked ? '已锁定 · Ctrl+Alt+L 解锁' : '锁定（鼠标穿透）';
  }

  /* ---------------- 控制 ---------------- */
  el.play.addEventListener('click', () => api.lyricWindow.cmd('toggle'));
  $('prev').addEventListener('click', () => api.lyricWindow.cmd('prev'));
  $('next').addEventListener('click', () => api.lyricWindow.cmd('next'));
  $('close').addEventListener('click', () => api.lyricWindow.cmd('close'));
  $('font-up').addEventListener('click', () => api.lyricWindow.cmd({ type: 'font', delta: 2 }));
  $('font-down').addEventListener('click', () => api.lyricWindow.cmd({ type: 'font', delta: -2 }));
  el.lock.addEventListener('click', () => api.lyricWindow.cmd({ type: 'lock', on: true }));

  /* 拖动：和悬浮窗同一个做法。不用 -webkit-app-region，
     那个会把按钮的点击一起吞掉。 */
  let drag = null;

  el.root.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('button')) return;
    if (el.root.classList.contains('is-locked')) return;
    drag = { sx: e.screenX, sy: e.screenY, wx: 0, wy: 0, ready: false };
    api.lyricWindow
      .info()
      .then((info) => {
        if (!drag || !info || !info.open) return;
        drag.wx = info.x;
        drag.wy = info.y;
        drag.ready = true;
      })
      .catch(() => {});
  });

  window.addEventListener('mousemove', (e) => {
    if (!drag || !drag.ready) return;
    drag.moved = true;
    api.lyricWindow.move(drag.wx + (e.screenX - drag.sx), drag.wy + (e.screenY - drag.sy));
  });

  window.addEventListener('mouseup', () => {
    if (drag && drag.moved) api.lyricWindow.commit();
    drag = null;
  });

  /* 双击文字收起来：和悬浮窗一个习惯，但只在没锁定时生效 */
  el.root.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    if (el.root.classList.contains('is-locked')) return;
    api.lyricWindow.cmd('close');
  });

  if (api && api.lyricWindow) {
    api.lyricWindow.onState(render);
    api.lyricWindow.onUi(applyUi);
    api.lyricWindow.cmd({ type: 'hello' });
  }
})();
