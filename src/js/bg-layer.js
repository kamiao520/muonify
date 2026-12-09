/* ============================================================
   bg-layer.js — 歌词页 / 首页共用的背景层
   两种来源：本地图片·视频文件、Wallpaper Engine 的视频壁纸。
   scene.pkg 是 WE 的私有场景包，外部读不了，这里给统一的说明文案。
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;

  const VIDEO_EXT = ['mp4', 'm4v', 'webm', 'mov', 'ogv'];

  /** 只有 lib / file / we 三种模式才有路径，cover 走各页原本的封面糊图 */
  function pathOf(cfg) {
    if (!cfg) return null;
    if (cfg.mode === 'cover') return null;
    return cfg.path || null;
  }

  /**
   * 把背景挂到宿主元素上。cfg 变化时重建，没变就跳过（避免每次重渲染都重载视频）
   * @returns {HTMLElement|null} 图片或 video 元素
   */
  function apply(host, cfg, opts) {
    if (!host) return null;
    const path = pathOf(cfg);
    const key = (cfg && cfg.mode ? cfg.mode : 'cover') + '|' + (path || '');
    if (host.dataset.bgKey === key) return host.firstElementChild;
    host.dataset.bgKey = key;

    const old = host.querySelector('video');
    if (old) old.pause();
    host.replaceChildren();
    if (!path) return null;

    const api = window.muonium;
    const ext = (String(path).split('.').pop() || '').toLowerCase();
    let el;
    if (VIDEO_EXT.indexOf(ext) >= 0) {
      el = U.el('video', { class: 'bg-el' });
      el.muted = true;
      el.loop = true;
      el.autoplay = true;
      el.playsInline = true;
      // 不写 muted 属性，某些版本会被自动播放策略拦下来
      el.setAttribute('muted', '');
      el.src = api && api.videoUrl ? api.videoUrl(path) : '';
      el.addEventListener('error', () => {
        if (opts && opts.onError) opts.onError('video');
      });
    } else {
      el = U.el('img', { class: 'bg-el', alt: '' });
      el.src = api && api.mediaUrl ? api.mediaUrl(path) : '';
      el.addEventListener('error', () => {
        if (opts && opts.onError) opts.onError('image');
      });
    }
    host.appendChild(el);
    if (opts && opts.autoplay) el.play && el.play().catch(() => {});
    return el;
  }

  /** 只播/停，不重建（页面收起时别让视频还在后台解码） */
  function play(host, on) {
    const v = host && host.querySelector('video');
    if (!v) return;
    if (on) v.play().catch(() => {});
    else v.pause();
  }

  function shortPath(p) {
    if (!p) return '';
    const parts = String(p).split(/[\\/]/);
    return parts.slice(-2).join('\\');
  }

  /** 壁纸引擎读不到时的说法：每种失败原因都配一句能照着做的 */
  function weNote(r) {
    if (!r) return '没拿到壁纸引擎的信息';
    if (r.reason === 'no-api') return '这个版本还不支持读壁纸引擎';
    if (r.reason === 'no-we') return '没找到 Wallpaper Engine 的安装目录';
    if (r.reason === 'bad-config') return '壁纸引擎的配置文件读不了';
    if (r.reason === 'no-wallpaper') return '壁纸引擎里没有正在使用的壁纸';
    if (r.kind === 'scene') return '当前是 3D 场景壁纸（scene.pkg），只有壁纸引擎自己能画；换一张视频壁纸，或用本地文件';
    if (r.kind === 'web') return '当前是网页壁纸，没法当视频播；换一张视频壁纸，或用本地文件';
    if (r.exists === false) return '壁纸文件不在原路径了（订阅可能被移动）';
    return '这张壁纸读不了，换一张视频壁纸试试';
  }

  MU.BgLayer = { apply, play, pathOf, shortPath, weNote, VIDEO_EXT };
})();
