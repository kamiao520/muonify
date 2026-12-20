/* ============================================================
   mini.js — 桌面悬浮窗渲染 + 控制转发
   窗口只是显示器；真正的播放逻辑都在主窗口，这里只发指令。
   ============================================================ */
(function () {
  'use strict';

  const api = window.muonium;
  const $ = (id) => document.getElementById(id);

  const el = {
    root: $('mini'),
    art: $('art-img'),
    ph: $('art-ph'),
    title: $('title'),
    sub: $('sub'),
    lyric: $('lyric'),
    lyricCur: $('lyric-cur'),
    lyricTr: $('lyric-tr'),
    lyricNext: $('lyric-next'),
    lyr: $('lyr'),
    fill: $('fill'),
    time: $('time'),
    seek: $('seek'),
    play: $('play'),
    prev: $('prev'),
    next: $('next'),
    close: $('close'),
    lock: $('lock'),
  };

  /* 锁定后整窗鼠标穿透由主进程切换，这里只管图标状态和「别拖、别展开」 */
  let locked = false;

  function applyLock(ui) {
    locked = !!(ui && ui.locked);
    const accel = (ui && ui.hotkey) || '';
    el.root.classList.toggle('is-locked', locked);
    el.lock.classList.toggle('is-on', locked);
    el.lock.setAttribute('aria-pressed', locked ? 'true' : 'false');
    el.lock.title = locked ? '已锁定 · ' + (accel ? accel + ' 解锁' : '快捷键解锁') : '锁定（鼠标穿透）';
  }

  function fmt(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function clamp01(v) {
    return Math.min(1, Math.max(0, v));
  }

  /** 宽度决定排版档位：小窗省掉时间，大窗字号更大 */
  function applySize() {
    const w = window.innerWidth;
    document.documentElement.dataset.size = w < 300 ? 's' : w > 420 ? 'l' : 'm';
  }

  function render(state) {
    const d = state || {};
    const t = d.track;

    // 主色：悬浮窗是独立文档，拿不到主窗口那套 :root 变量，只能跟着状态一起送过来
    if (d.accent) el.root.style.setProperty('--accent', d.accent);

    // 背景透明度：0 就是纯浮字，卡片底板整层消失
    const bg = typeof d.bg === 'number' ? d.bg : 1;
    el.root.style.setProperty('--bg', String(bg));
    el.root.classList.toggle('is-bare', bg <= 0.25);

    // 歌词开关
    const lyrOn = !!d.lyrics;
    el.root.classList.toggle('has-lyric', lyrOn);
    el.lyric.hidden = !lyrOn;
    el.lyr.classList.toggle('is-on', lyrOn);
    el.lyr.setAttribute('aria-pressed', lyrOn ? 'true' : 'false');

    el.root.classList.toggle('is-idle', !t);

    if (!t) {
      el.title.textContent = '未在播放';
      el.sub.textContent = '在 Muonify 里选一首歌';
      el.art.hidden = true;
      el.ph.hidden = false;
      el.fill.style.width = '0%';
      el.time.textContent = '0:00';
      el.play.classList.remove('is-playing');
      if (lyrOn) {
        el.lyricCur.textContent = '';
        el.lyricTr.textContent = '';
        el.lyricTr.hidden = true;
        el.lyricNext.textContent = '';
      }
      return;
    }

    el.title.textContent = t.title || t.name || '未知歌曲';
    el.sub.textContent = [t.artist, t.album].filter(Boolean).join(' · ') || '未知歌手';

    if (lyrOn) {
      const L = d.line || null;
      // 翻译只跟着「当前行」走：没有译文就整行收掉，不留空白
      const setTr = (text) => {
        const tr = text || '';
        el.lyricTr.textContent = tr;
        el.lyricTr.hidden = !tr;
      };
      if (!L || L.pending) {
        el.lyricCur.textContent = '正在获取歌词…';
        el.lyricNext.textContent = '';
        setTr('');
      } else if (!L.cur && L.next) {
        // 前奏还没到第一句：把下一句顶上来，别显示一串省略号
        el.lyricCur.textContent = L.next;
        el.lyricNext.textContent = '';
        setTr('');
      } else {
        el.lyricCur.textContent = L.cur || '· · ·';
        el.lyricNext.textContent = L.next || '';
        setTr(L.tr);
      }
    }

    if (d.cover) {
      if (el.art.getAttribute('src') !== d.cover) el.art.src = d.cover;
      el.art.hidden = false;
      el.ph.hidden = true;
    } else {
      el.art.removeAttribute('src');
      el.art.hidden = true;
      el.ph.hidden = false;
    }

    const dur = d.duration || t.duration || 0;
    const pos = d.position || 0;
    el.fill.style.width = (dur > 0 ? clamp01(pos / dur) * 100 : 0) + '%';
    el.time.textContent = dur > 0 ? fmt(pos) + ' / ' + fmt(dur) : fmt(pos);
    el.play.classList.toggle('is-playing', !!d.playing);
  }

  // 点进度条跳转。拖拽不做：两个窗口各拖一条会互相抢状态。
  el.seek.addEventListener('click', (e) => {
    const bar = el.seek.querySelector('.mini__bar');
    const r = bar.getBoundingClientRect();
    if (!r.width) return;
    api.mini.cmd({ type: 'seek', ratio: clamp01((e.clientX - r.left) / r.width) });
  });

  el.prev.addEventListener('click', () => api.mini.cmd('prev'));
  el.play.addEventListener('click', () => api.mini.cmd('toggle'));
  el.next.addEventListener('click', () => api.mini.cmd('next'));
  el.lyr.addEventListener('click', (e) => {
    e.stopPropagation();
    api.mini.cmd({ type: 'toggleLyrics' });
  });
  el.close.addEventListener('click', () => api.mini.close());
  el.lock.addEventListener('click', () => {
    if (api.mini && api.mini.setLocked) api.mini.setLocked(!locked);
  });

  /* 拖拽：不用 -webkit-app-region，那个会把鼠标事件整片吞掉，
     导致 hover 出不来控制条、双击也收不起来。这里自己算位移。 */
  let drag = null;

  el.root.addEventListener('mousedown', (e) => {
    if (locked) return;
    if (e.button !== 0) return;
    if (e.target.closest('button') || e.target.closest('.mini__seek')) return;
    drag = { sx: e.screenX, sy: e.screenY, wx: 0, wy: 0, ready: false };
    api.mini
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
    // 只发坐标，宽高由主进程锁死（Windows 高 DPI 下移动会连带改尺寸）
    api.mini.move(drag.wx + (e.screenX - drag.sx), drag.wy + (e.screenY - drag.sy));
  });

  window.addEventListener('mouseup', () => {
    if (drag && drag.moved && api.mini.commit) api.mini.commit(); // 让主窗口把新位置存下来
    drag = null;
  });

  // 双击空白处也能收起，跟大多数小窗一个习惯
  el.root.addEventListener('dblclick', (e) => {
    if (locked) return;
    if (e.target.closest('button') || e.target.closest('.mini__seek')) return;
    api.mini.close();
  });

  /* 悬停展开详情、移开歇一会再收起。
     延迟这一下是给「鼠标路过」留余地，不然会闪；
     拖动过程中也不收，否则抓出去一点窗口就缩了 */
  const HOVER_IDLE_MS = 900;
  let idleTimer = 0;

  /* 展开/收起不再切布局：两种状态共用同一套网格，多出来的东西靠
     高度/宽度过渡显形，窗口那边按同样的时长补间，两边同步就不会跳帧 */
  function setExpanded(on) {
    if (el.root.classList.contains('is-expanded') === on) return;
    el.root.classList.toggle('is-expanded', on);
    if (api.mini.expand) api.mini.expand(on);
  }

  el.root.addEventListener('mouseenter', () => {
    clearTimeout(idleTimer);
    // 锁定时鼠标随手划过不该把窗口撑开
    if (locked) return;
    setExpanded(true);
  });

  el.root.addEventListener('mouseleave', () => {
    clearTimeout(idleTimer);
    if (drag) return;
    idleTimer = setTimeout(() => setExpanded(false), HOVER_IDLE_MS);
  });

  window.addEventListener('resize', applySize);
  applySize();

  if (api && api.mini) {
    if (api.mini.onUi) api.mini.onUi((ui) => applyLock(ui));
    api.mini.onState(render);
    // 打开时先要一次当前状态，别等到下次切歌才有内容。
    // 注意要用 cmd 通道：mini:push 是主窗口->悬浮窗的单向广播，
    // 从这里发出去会被原样广播回来，把界面刷成「未在播放」。
    api.mini.cmd({ type: 'hello' });
  }
})();
