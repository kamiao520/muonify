/* ============================================================
   lyrics-view.js — word-by-word renderer + fullscreen stage
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;

  // 五种版式，各自换的是「排版机制」而不是字号：
  // 经典=左对齐堆叠 / 影院=衬线小写居中 / 提词=只留当前+下一句 /
  // 瀑布=带时间码的左侧轨道 / 词云=散点
  const STYLES = [
    { id: 'classic', label: '经典' },
    { id: 'cinema', label: '影院' },
    { id: 'tele', label: '提词' },
    { id: 'cascade', label: '瀑布' },
    { id: 'cloud', label: '词云' },
  ];

  const hasStyle = (id) => STYLES.some((s) => s.id === id);
  const labelOf = (id) => (STYLES.find((s) => s.id === id) || STYLES[0]).label;

  class LyricsView {
    constructor() {
      this.root = U.$('#lyr');
      this.stage = U.$('#lyr-stage');
      this.bg = U.$('#lyr-bg');
      this.cover = U.$('#lyr-cover');
      this.titleEl = U.$('#lyr-title');
      this.artistEl = U.$('#lyr-artist');
      this.factsEl = U.$('#lyr-facts');
      this.curEl = U.$('#lyr-cur');
      this.durEl = U.$('#lyr-dur');
      this.rail = U.$('#lyr-rail');
      this.railFill = U.$('#lyr-rail-fill');
      this.tCurEl = U.$('#lyr-t-cur');
      this.tDurEl = U.$('#lyr-t-dur');
      this.stylesBar = U.$('#lyr-styles');
      this.scroller = null;

      this.doc = null;
      this.track = null;
      this.lineEls = [];
      this.wordEls = [];      // per line: array of {el, t, d}
      this.active = -2;
      this.open = false;
      this.style = hasStyle(MU.state.lyricStyle) ? MU.state.lyricStyle : 'classic';
      this._lastPaint = 0;
      this._curLine = -1;
      this._scrollSeq = 0;
      this._settleTimer = null;

      // 波形进度条：拖动、点击、方向键都在组件里，这里只接一次 seek
      this.wave = MU.WaveSeek
        ? new MU.WaveSeek(U.$('#lyr-wave'), { onSeek: (r) => MU.player.seekRatio(r) })
        : null;

      this.buildStyleBar();
      this.buildBgPicker();
      this.buildShareMenu();
      this.applyBg();
      this.bind();
      this.stage.dataset.style = this.style;
      this.root.dataset.style = this.style;
      // 瀑布版式的打击轨道：只挂一次，版式 / 开合由它自己判断
      if (MU.lyricsFx && this.stage) {
        MU.lyricsFx.attach(this.stage);
        MU.lyricsFx.setStyle(this.style);
      }
    }

    /** 收成一个按钮，只显示当前选中的样式，点开才是列表 */
    buildStyleBar() {
      const bar = this.stylesBar;
      bar.replaceChildren();

      const trigger = U.el('button', { class: 'lyr__style-cur', title: '歌词样式' });
      trigger.setAttribute('aria-haspopup', 'true');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.appendChild(U.el('span', { class: 'lyr__style-label', text: labelOf(this.style) }));
      trigger.appendChild(U.icon('chevron-down'));
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleStyleMenu();
      });

      const menu = U.el('div', { class: 'lyr__style-menu' });
      for (const s of STYLES) {
        const b = U.el('button', { class: 'lyr__style-item', text: s.label });
        b.dataset.style = s.id;
        if (s.id === this.style) b.classList.add('is-active');
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          this.setStyle(s.id);
          this.closeStyleMenu();
        });
        menu.appendChild(b);
      }

      bar.appendChild(trigger);
      bar.appendChild(menu);
      this.styleTrigger = trigger;
      this.styleMenu = menu;
      // 点空白处收起
      document.addEventListener('click', () => this.closeStyleMenu());
    }

    toggleStyleMenu() {
      const open = this.stylesBar.classList.toggle('is-open');
      this.styleTrigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    closeStyleMenu() {
      if (!this.stylesBar.classList.contains('is-open')) return;
      this.stylesBar.classList.remove('is-open');
      this.styleTrigger.setAttribute('aria-expanded', 'false');
    }

    setStyle(id) {
      const next = hasStyle(id) ? id : 'classic';
      this.style = next;
      this.stage.dataset.style = next;
      // 背景层不在 stage 里，用根节点上的同一个标记去调各版式的底子
      this.root.dataset.style = next;
      MU.store.set('lyricStyle', next, true);
      if (this.styleMenu) {
        for (const b of this.styleMenu.children) b.classList.toggle('is-active', b.dataset.style === next);
      }
      const label = this.styleTrigger && this.styleTrigger.querySelector('.lyr__style-label');
      if (label) label.textContent = labelOf(next);
      if (MU.lyricsFx) MU.lyricsFx.setStyle(next);
      // 从隐藏面板的版式切回经典时，波形可能还停在合成态
      if (this.wave && next === 'classic') this.wave.retryPeaks();
      // re-center after layout shift
      requestAnimationFrame(() => {
        this.scrollToActive(true);
        if (next === 'tele') this.fitTeleLine(this._curLine >= 0 ? this._curLine : 0);
      });
    }

    /* ---------------- 背景：跟随封面 / 本地文件 / 壁纸引擎 ---------------- */

    buildBgPicker() {
      const host = U.$('#lyr-bgpick');
      if (!host) return;
      const api = window.muonium;

      const trigger = U.el('button', { class: 'icon-btn', title: '歌词背景' });
      trigger.setAttribute('aria-haspopup', 'true');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.appendChild(U.icon('image'));
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = host.classList.toggle('is-open');
        trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (this.bgNote) this.bgNote.textContent = '';
      });

      const menu = U.el('div', { class: 'lyr__bgpick-menu' });
      const note = U.el('div', { class: 'lyr__bgpick-note' });
      const item = (key, label, hint) => {
        const b = U.el('button', { class: 'lyr__bgpick-item' });
        b.dataset.mode = key;
        b.appendChild(U.el('span', { class: 'lyr__bgpick-item-label', text: label }));
        b.appendChild(U.el('small', { text: hint }));
        return b;
      };

      const coverItem = item('cover', '跟随封面', '把封面糊成一层底图');
      coverItem.addEventListener('click', () => {
        this.setBg({ mode: 'cover', path: null });
        this.closeBgPicker();
      });

      const fileItem = item('file', '本地图片 / 视频…', 'jpg · png · gif · mp4 · webm');
      fileItem.addEventListener('click', async () => {
        const r = api && api.lyricsPickBg ? await api.lyricsPickBg() : { ok: false };
        if (!r || !r.ok) {
          if (!r || !r.canceled) note.textContent = '没读到这个文件';
          return;
        }
        this.setBg({ mode: 'file', path: r.path });
        this.closeBgPicker();
      });

      const libItem = item('lib', '背景库…', '从壁纸引擎或本机导入，导入后归 Muonify 管');
      libItem.addEventListener('click', () => {
        this.closeBgPicker();
        if (MU.BgLibUI) {
          MU.BgLibUI.open({
            current: () => MU.state.lyricBg,
            onPick: (cfg) => this.setBg(cfg),
          });
        }
      });

      menu.append(coverItem, fileItem, libItem, note);
      host.append(trigger, menu);
      this.bgTrigger = trigger;
      this.bgPick = host;
      this.bgMenu = menu;
      this.bgNote = note;
      document.addEventListener('click', () => this.closeBgPicker());
      this.updateBgMenu();
    }

    updateBgMenu() {
      if (!this.bgMenu) return;
      const mode = (MU.state.lyricBg && MU.state.lyricBg.mode) || 'cover';
      for (const b of this.bgMenu.children) {
        if (b.dataset && b.dataset.mode) b.classList.toggle('is-active', b.dataset.mode === mode);
      }
    }

    closeBgPicker() {
      const host = U.$('#lyr-bgpick');
      if (!host || !host.classList.contains('is-open')) return;
      host.classList.remove('is-open');
      if (this.bgTrigger) this.bgTrigger.setAttribute('aria-expanded', 'false');
    }

    /* ---------------- 歌词分享 ---------------- */
    buildShareMenu() {
      const host = U.$('#lyr-share');
      if (!host) return;
      const api = window.muonium;

      const trigger = U.el('button', { class: 'icon-btn', title: '分享歌词' });
      trigger.setAttribute('aria-haspopup', 'true');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.appendChild(U.icon('share'));
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = host.classList.toggle('is-open');
        trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (this.shareNote) this.shareNote.textContent = '';
      });

      const menu = U.el('div', { class: 'lyr__bgpick-menu' });
      const note = U.el('div', { class: 'lyr__bgpick-note' });
      const item = (label, hint) => {
        const b = U.el('button', { class: 'lyr__bgpick-item' });
        b.appendChild(U.el('span', { class: 'lyr__bgpick-item-label', text: label }));
        b.appendChild(U.el('small', { text: hint }));
        return b;
      };

      const copyCur = item('复制当前歌词', '当前一句和下一句，带歌曲信息');
      copyCur.addEventListener('click', () => this.copyLyrics(false));

      const copyAll = item('复制全部歌词', '整首歌词，带歌曲信息');
      copyAll.addEventListener('click', () => this.copyLyrics(true));

      const exportLrc = item('导出 LRC 文件…', '保留时间轴与翻译，可导入其他播放器');
      exportLrc.addEventListener('click', () => this.exportLrc());

      const card = item('保存分享卡片…', '生成 900×1200 的 PNG 图片');
      card.addEventListener('click', () => this.shareCard());

      menu.append(copyCur, copyAll, exportLrc, card, note);
      host.append(trigger, menu);
      this.shareTrigger = trigger;
      this.shareMenu = menu;
      this.shareNote = note;
      document.addEventListener('click', () => this.closeShareMenu());
    }

    closeShareMenu() {
      const host = U.$('#lyr-share');
      if (!host || !host.classList.contains('is-open')) return;
      host.classList.remove('is-open');
      if (this.shareTrigger) this.shareTrigger.setAttribute('aria-expanded', 'false');
    }

    shareTrack() {
      return this.track || (MU.player && MU.player.current) || null;
    }

    lyricLineText(line) {
      if (!line) return '';
      return line.translation ? line.text + '\n' + line.translation : line.text;
    }

    lyricHeader(track) {
      const title = (track && (track.title || track.name)) || '未知歌曲';
      const artist = (track && track.artist) || '未知歌手';
      return `《${title}》 - ${artist}`;
    }

    lyricAll() {
      const lines = this.doc && this.doc.synced ? this.doc.lines : [];
      return lines.filter((l) => l && l.text).map((l) => this.lyricLineText(l)).join('\n');
    }

    async copyLyrics(all) {
      const api = window.muonium;
      if (!api || !api.share) return;
      const track = this.shareTrack();
      if (!track) {
        if (this.shareNote) this.shareNote.textContent = '还没有正在播放的歌曲';
        return;
      }
      const lines = this.doc && this.doc.synced ? this.doc.lines : [];
      let body = '';
      if (lines.length) {
        if (all) body = this.lyricAll();
        else {
          const idx = Math.min(Math.max(0, this._curLine), lines.length - 1);
          body = lines.slice(idx, idx + 2).map((l) => this.lyricLineText(l)).join('\n');
        }
      }
      const text = this.lyricHeader(track) + (body ? '\n\n' + body : '\n\n（暂无歌词）');
      const r = await api.share.copyText(text).catch(() => null);
      if (this.shareNote) this.shareNote.textContent = r && r.ok ? '已复制到剪贴板' : '复制失败';
      if (r && r.ok) MU.island.notify('歌词已复制', 'done');
    }

    async exportLrc() {
      const api = window.muonium;
      if (!api || !api.share) return;
      const track = this.shareTrack();
      if (!track) {
        if (this.shareNote) this.shareNote.textContent = '还没有正在播放的歌曲';
        return;
      }
      const lines = this.doc && this.doc.synced ? this.doc.lines : [];
      const pad = (n, w = 2) => String(n).padStart(w, '0');
      const stamp = (t) => {
        const sec = Math.max(0, Number(t) || 0);
        const m = Math.floor(sec / 60);
        const s = Math.floor(sec % 60);
        const cs = Math.round((sec - Math.floor(sec)) * 100);
        return `[${pad(m)}:${pad(s)}.${pad(cs)}]`;
      };
      const title = (track.title || track.name || '').replace(/[\r\n]+/g, ' ');
      const head = [`[ti:${title}]`, `[ar:${track.artist || ''}]`, `[al:${track.album || ''}]`, '[by:Muonify]', ''].join('\n');
      const body = lines.length
        ? lines
            .filter((l) => l && l.text)
            .map((l) => {
              const one = stamp(l.time) + l.text;
              return l.translation ? one + '\n' + stamp(l.time) + l.translation : one;
            })
            .join('\n')
        : '[00:00.00]（暂无歌词）';
      const name = [track.artist, track.title || track.name].filter(Boolean).join(' - ') || 'lyrics';
      if (this.shareNote) this.shareNote.textContent = '正在导出…';
      const r = await api.share.saveText({ name, text: head + body + '\n' }).catch(() => null);
      if (r && r.ok) {
        MU.island.notify('LRC 已导出', 'done');
        this.closeShareMenu();
      } else if (r && !r.canceled) {
        if (this.shareNote) this.shareNote.textContent = '导出失败：' + ((r && r.error) || '未知错误');
      } else if (this.shareNote) {
        this.shareNote.textContent = '';
      }
    }

    async shareCard() {
      const api = window.muonium;
      if (!api || !api.share) return;
      const track = this.shareTrack();
      if (!track) {
        if (this.shareNote) this.shareNote.textContent = '还没有正在播放的歌曲';
        return;
      }
      if (this.shareNote) this.shareNote.textContent = '正在生成卡片…';
      try {
        const dataUrl = await this.renderShareCard(track);
        const name = [track.artist, track.title || track.name].filter(Boolean).join(' - ') || 'muonify-share';
        const r = await api.share.saveImage({ name, dataUrl }).catch(() => null);
        if (r && r.ok) {
          MU.island.notify('分享卡片已保存', 'done');
          this.closeShareMenu();
        } else if (r && !r.canceled) {
          if (this.shareNote) this.shareNote.textContent = '保存失败：' + ((r && r.error) || '未知错误');
        } else if (this.shareNote) {
          this.shareNote.textContent = '';
        }
      } catch (err) {
        if (this.shareNote) this.shareNote.textContent = '生成失败：' + ((err && err.message) || err);
      }
    }

    /** 主进程取封面（避免 canvas 跨域污染），失败就画占位 */
    async coverForShare(track) {
      const url = (MU.sources && MU.sources.coverFor ? MU.sources.coverFor(track) : '') || MU.tags.coverUrl(track);
      if (!url) return null;
      const api = window.muonium;
      if (/^https?:/i.test(url) && api && api.share) {
        const r = await api.share.fetchImage(url).catch(() => null);
        if (r && r.ok) return r.dataUrl;
      }
      return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
      });
    }

    /** 900×1200 分享卡：封面 + 歌名 + 当前段歌词 */
    async renderShareCard(track) {
      const W = 900;
      const H = 1200;
      const cv = document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      const ctx = cv.getContext('2d');
      const accent = (getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#7c6cff').trim();

      // 底色 + 主色光晕
      const bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#0e0e15');
      bg.addColorStop(1, '#171720');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
      const glow = ctx.createRadialGradient(W * 0.82, H * 0.1, 10, W * 0.82, H * 0.1, 720);
      glow.addColorStop(0, accent);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.32;
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;

      const cover = await this.coverForShare(track);
      const cx = 76;
      const cy = 92;
      const cs = 248;
      if (cover) {
        ctx.save();
        if (ctx.roundRect) {
          ctx.beginPath();
          ctx.roundRect(cx, cy, cs, cs, 26);
          ctx.clip();
        }
        ctx.drawImage(cover, cx, cy, cs, cs);
        ctx.restore();
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,.16)';
        ctx.lineWidth = 2;
        if (ctx.roundRect) {
          ctx.beginPath();
          ctx.roundRect(cx, cy, cs, cs, 26);
          ctx.stroke();
        }
        ctx.restore();
      } else {
        ctx.fillStyle = 'rgba(255,255,255,.08)';
        ctx.fillRect(cx, cy, cs, cs);
        ctx.fillStyle = 'rgba(255,255,255,.35)';
        ctx.font = '600 64px "Segoe UI", "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText((track.title || track.name || '♪').slice(0, 1), cx + cs / 2, cy + cs / 2);
      }

      // 歌名 / 歌手
      const tx = cx + cs + 42;
      const maxW = W - tx - 76;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = 'rgba(255,255,255,.96)';
      ctx.font = '600 42px "Segoe UI", "Microsoft YaHei", sans-serif';
      let title = String(track.title || track.name || '未知歌曲');
      while (ctx.measureText(title).width > maxW && title.length > 1) title = title.slice(0, -1);
      if (title !== String(track.title || track.name || '')) title = title.slice(0, -1) + '…';
      ctx.fillText(title, tx, cy + 78);
      ctx.fillStyle = 'rgba(255,255,255,.6)';
      ctx.font = '400 27px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillText(String(track.artist || '未知歌手').slice(0, 24), tx, cy + 124);
      ctx.fillStyle = 'rgba(255,255,255,.34)';
      ctx.font = '400 22px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillText(String(track.album || '').slice(0, 26), tx, cy + 162);

      // 品牌
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(255,255,255,.42)';
      ctx.font = '600 22px "Segoe UI", sans-serif';
      ctx.fillText('MUONIFY', W - 76, cy + 30);
      ctx.textAlign = 'left';

      // 歌词
      const lines = this.doc && this.doc.synced ? this.doc.lines : [];
      const idx = Math.min(Math.max(0, this._curLine), Math.max(0, lines.length - 1));
      const start = Math.max(0, idx - 1);
      const around = lines.length ? lines.slice(start, Math.min(lines.length, idx + 4)) : [];
      let y = 500;
      if (!around.length) {
        ctx.fillStyle = 'rgba(255,255,255,.5)';
        ctx.font = '400 30px "Segoe UI", "Microsoft YaHei", sans-serif';
        ctx.fillText('纯音乐，请欣赏', 76, y);
      } else {
        for (let i = 0; i < around.length; i++) {
          const line = around[i];
          const active = start + i === idx;
          ctx.fillStyle = active ? accent : 'rgba(255,255,255,.52)';
          ctx.font = active
            ? '600 40px "Segoe UI", "Microsoft YaHei", sans-serif'
            : '400 29px "Segoe UI", "Microsoft YaHei", sans-serif';
          let text = line.text || '';
          while (ctx.measureText(text).width > W - 152 && text.length > 1) text = text.slice(0, -1);
          ctx.fillText(text, 76, y);
          y += active ? 58 : 46;
          if (line.translation) {
            ctx.fillStyle = 'rgba(255,255,255,.4)';
            ctx.font = '400 22px "Segoe UI", "Microsoft YaHei", sans-serif';
            let tr = line.translation;
            while (ctx.measureText(tr).width > W - 152 && tr.length > 1) tr = tr.slice(0, -1);
            ctx.fillText(tr, 76, y);
            y += 34;
          }
        }
      }

      // 底部
      ctx.fillStyle = 'rgba(255,255,255,.3)';
      ctx.font = '400 21px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillText('Muonify · 和你一起听', 76, H - 54);
      ctx.textAlign = 'right';
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.9;
      ctx.fillText('♪', W - 76, H - 54);
      ctx.globalAlpha = 1;
      return cv.toDataURL('image/png');
    }

    setBg(next) {
      const cfg = Object.assign({ mode: 'cover', path: null }, next || {});
      MU.state.lyricBg = cfg;
      MU.store.set('lyricBg', cfg, true);
      this._bgKey = '';
      this.applyBg();
      this.updateBgMenu();
    }

    applyBg() {
      const host = U.$('#lyr-media');
      if (!host) return;
      const cfg = MU.state.lyricBg || {};
      const path = MU.BgLayer.pathOf(cfg);
      this.root.classList.toggle('has-media', !!path);
      if (!path) {
        MU.BgLayer.apply(host, cfg);
        this.root.classList.remove('has-video-bg');
        return;
      }
      // 视频背景只在音乐播放时才放；暂停时连 autoplay 也不留，避免它自己转起来
      const playing = !!(this.open && MU.player && MU.player.playing);
      const el = MU.BgLayer.apply(host, cfg, {
        autoplay: playing,
        onError: () => {
          if (this.bgNote) this.bgNote.textContent = '这段视频解不了码，换 mp4(H.264) 或 webm 试试';
          this.root.classList.remove('has-media');
        },
      });
      const isVideo = !!(el && el.tagName === 'VIDEO');
      if (isVideo) el.autoplay = false;
      this.root.classList.toggle('has-video-bg', isVideo);
    }

    setBgVideo(playing) {
      MU.BgLayer.play(U.$('#lyr-media'), playing);
    }

    bind() {
      U.$('#lyr-close').addEventListener('click', () => this.close());
      U.$('#lyr-play').addEventListener('click', () => MU.player.toggle());
      U.$('#lyr-prev').addEventListener('click', () => MU.player.prev());
      U.$('#lyr-next').addEventListener('click', () => MU.player.next());
      U.$('#lyr-theme').addEventListener('click', (ev) => {
        const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
        const r = ev.currentTarget.getBoundingClientRect();
        MU.bus.emit('ui:theme', next, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
      });

      /* 顶部条上那枚全屏键：全屏进/出都走同一个入口（和标题栏那枚是同一套逻辑）。
         主界面全屏时右下角有个「退出全屏」浮标，但它在歌词层下面被盖住了，
         所以歌词页必须自带一个。 */
      const fullBtn = U.$('#lyr-full');
      if (fullBtn) {
        const paintFull = (on) => {
          fullBtn.replaceChildren(U.icon(on ? 'collapse' : 'expand'));
          fullBtn.title = on ? '退出全屏（Esc）' : '全屏（F11）';
        };
        fullBtn.addEventListener('click', () => {
          if (MU.fullscreen) MU.fullscreen.toggle();
        });
        paintFull(!!(MU.fullscreen && MU.fullscreen.isOn()));
        MU.bus.on('ui:fullscreen', paintFull);
      }

      /* 顶部条平时藏起来（Folia 那样）：鼠标贴到上缘才浮出，移开歇一会再收。
         只做淡入淡出、不改布局，所以歌词不会跟着上下跳。 */
      this.bindTopChrome();
      // 底部迷你控件：除了经典，其余版式都靠这一组
      const tPlay = U.$('#lyr-t-play');
      const tPrev = U.$('#lyr-t-prev');
      const tNext = U.$('#lyr-t-next');
      if (tPrev) tPrev.addEventListener('click', () => MU.player.prev());
      if (tPlay) tPlay.addEventListener('click', () => MU.player.toggle());
      if (tNext) tNext.addEventListener('click', () => MU.player.next());

      // 底部细进度：点一下、按住拖都能跳
      if (this.rail) {
        const seekAt = (e) => {
          const r = this.rail.getBoundingClientRect();
          if (!r.width) return;
          MU.player.seekRatio(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
        };
        this.rail.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          this._railDrag = true;
          try {
            this.rail.setPointerCapture(e.pointerId);
          } catch {}
          seekAt(e);
        });
        this.rail.addEventListener('pointermove', (e) => {
          if (this._railDrag) seekAt(e);
        });
        this.rail.addEventListener('pointerup', () => {
          this._railDrag = false;
        });
      }

      window.addEventListener('resize', () => {
        if (this.open && this.style === 'tele') this.fitTeleLine(this._curLine >= 0 ? this._curLine : 0);
      });

      MU.bus.on('player:track', (t) => this.onTrack(t));
      // 在线歌词是异步取的，比 player:track 晚到；到了要补渲染一次
      MU.bus.on('player:lyric', (t) => this.onLyric(t));
      MU.bus.on('player:time', ({ current, duration }) => this.onTime(current, duration));
      // 暂停音乐时背景视频也停下；恢复播放再继续，别让视频自己空转
      MU.bus.on('player:playstate', (playing) => {
        if (this.open) this.setBgVideo(!!playing);
      });
      MU.bus.on('ui:openLyrics', () => this.openStage());
    }

    /* 悬浮控件统一一套规则（顶部工具条 / 底部播放条）：
       鼠标贴到上缘或下缘 96px 才浮出，移开 900ms 后收；
       顶部菜单还开着、或者指针还在那条热区里，就不收。
       只切 class、靠 CSS 淡入淡出，布局不动，歌词不会跟着跳。 */
    bindTopChrome() {
      const ZONE = 96;
      const IDLE_MS = 900;
      const parts = [
        { cls: 'is-chrome', timer: 0, near: (y) => y <= ZONE },
        { cls: 'is-hover-foot', timer: 0, near: (y) => y >= window.innerHeight - ZONE },
      ];

      const menuOpen = () =>
        !!(
          (this.stylesBar && this.stylesBar.classList.contains('is-open')) ||
          (this.bgPick && this.bgPick.classList.contains('is-open')) ||
          document.querySelector('.bglib-layer') ||
          document.querySelector('.modal.is-open')
        );

      const show = (part) => {
        clearTimeout(part.timer);
        part.timer = 0;
        this.root.classList.add(part.cls);
      };

      const hideSoon = (part, ms) => {
        clearTimeout(part.timer);
        part.timer = setTimeout(() => {
          part.timer = 0;
          if (menuOpen()) return;
          if (typeof this._ptrY === 'number' && part.near(this._ptrY)) return;
          this.root.classList.remove(part.cls);
        }, ms || IDLE_MS);
      };

      const hideNow = () => {
        for (const p of parts) {
          clearTimeout(p.timer);
          p.timer = 0;
          this.root.classList.remove(p.cls);
        }
      };

      const top = parts[0];
      const foot = parts[1];
      this._showTop = () => show(top);
      this._hideTopSoon = (ms) => hideSoon(top, ms);
      this._showFoot = () => show(foot);
      this._hideFootSoon = (ms) => hideSoon(foot, ms);

      this.root.addEventListener('mousemove', (e) => {
        if (!this.open) return;
        this._ptrY = e.clientY;
        for (const p of parts) {
          if (p.near(e.clientY)) show(p);
          else if (this.root.classList.contains(p.cls)) hideSoon(p);
        }
      });

      this.root.addEventListener('mouseleave', () => {
        this._ptrY = null;
        hideNow();
      });
    }

    /** 歌词取回来了（或者确认没有）：只认当前这首 */
    onLyric(track) {
      if (!track || !this.track || this.track.id !== track.id) return;
      this.renderFacts(track);
      this.setDoc(track.lyricsRaw || '');
    }

    openStage() {
      if (!this.track) {
        MU.island.notify('先播放一首歌吧', 'info');
        return;
      }
      this.open = true;
      this.root.classList.add('is-open');
      document.body.classList.add('lyr-open');
      /* 重新打开时不要停在退出前的等待态：
         歌词已经在手上就直接重画；还没拿到就顺手补一次请求 */
      if (this.track) {
        const sameDoc = this.doc && this.doc.synced && this._docTrackId === this.track.id;
        if (this.track.lyricsRaw && !sameDoc) {
          this.setDoc(this.track.lyricsRaw);
        } else if (
          this.track.isRemote &&
          !this.track.lyricsRaw &&
          !this.track.lyricFailed &&
          MU.sources &&
          MU.sources.fetchLyric
        ) {
          MU.sources.fetchLyric(this.track);
        }
      }
      MU.bus.emit('ui:lyricsOpened');
      // 打开时先把上下两条悬浮控件亮一会儿，让人知道入口在哪，随后自己收起来
      this._ptrY = null;
      if (this._showTop) this._showTop();
      if (this._showFoot) this._showFoot();
      if (this._hideTopSoon) {
        this._hideTopSoon(1800);
        this._hideFootSoon(1800);
      }
      // 视频背景在隐藏状态会被浏览器挂起，打开时补一次播放
      this.applyBg();
      this.setBgVideo(!!(MU.player && MU.player.playing));
      // 首次拿到歌曲时这一层还是隐藏的，解码波形要等真正打开再补
      if (this.wave) this.wave.retryPeaks();
      requestAnimationFrame(() => this.scrollToActive(true));
      if (MU.lyricsFx) MU.lyricsFx.onOpen();
      if (MU.rhythm) MU.rhythm.onOpen();
    }

    close() {
      this.open = false;
      this.root.classList.remove('is-open');
      this.root.classList.remove('is-chrome');
      this.root.classList.remove('is-hover-foot');
      document.body.classList.remove('lyr-open');
      MU.bus.emit('ui:lyricsClosed');
      // 收起后别让视频还在后台解码
      this.setBgVideo(false);
      if (MU.lyricsFx) MU.lyricsFx.onClose();
      if (MU.rhythm) MU.rhythm.onClose();
    }

    toggle() {
      if (this.open) this.close();
      else this.openStage();
    }

    async onTrack(track) {
      if (MU.rhythm) MU.rhythm.onTrack(track);
      if (MU.lyricsFx) MU.lyricsFx.onTrack(track);
      this.track = track;
      this.active = -2;
      this._curLine = -2;
      if (this.wave) this.wave.setTrack(track);

      if (!track) {
        this.renderEmpty('没有正在播放的歌曲', '从音乐库里挑一首开始');
        if (this.factsEl) this.factsEl.replaceChildren();
        return;
      }

      this.titleEl.textContent = track.title || '未知歌曲';
      this.artistEl.textContent = track.artist || '未知歌手';
      this.renderFacts(track);
      const art = MU.tags.coverUrl(track);
      if (art) {
        this.cover.src = art;
        this.bg.style.backgroundImage = `url("${art}")`;
      } else {
        this.cover.removeAttribute('src');
        this.bg.style.backgroundImage = 'none';
      }

      // lyrics: embedded / sidecar already collected by library
      let raw = track.lyricsRaw || '';
      if (!raw && track.lyricsPath) raw = track.lyricsPath;
      // 在线歌的歌词要等取流之后才有，先给等待态，别急着说「没有歌词」
      if (!raw && track.isRemote && !track.lyricFailed) {
        this.renderEmpty('正在获取歌词…', '歌词会随音频一起到达', 'loading');
        return;
      }
      const doc = MU.lyricParser.parse(raw);
      if (!doc.synced) {
        // try to lazily fetch a sidecar file (electron)
        if (!raw && window.muonium && window.muonium.readText) {
          await this.trySidecar(track);
          if (this.track !== track) return;
        }
      }
      this.setDoc(track.lyricsRaw || '');
    }

    /** 专辑 / 作词 / 作曲 / 音质 / 音源 / 语言 —— 带标签，缺的项自动省略 */
    renderFacts(track) {
      const host = this.factsEl;
      if (!host) return;
      if (!track) {
        host.replaceChildren();
        return;
      }

      const rows = [];
      if (track.album) rows.push(['专辑', track.album]);

      // 制作信息来自音源解析（酷狗 KRC 里的「作词：X」这类行）
      const credits = Array.isArray(track.credits) ? track.credits.slice(0, 4) : [];
      for (const c of credits) rows.push([c.role, c.name]);

      const q = MU.util.qualityOf(track);
      if (q) rows.push(['音质', q.text, q.kind === 'lossless' ? 'lossless' : 'quality']);

      let sourceName = '本地';
      if (track.isRemote) {
        const src = MU.sources && MU.sources.state ? MU.sources.state.list.find((s) => s.id === track.sourceId) : null;
        sourceName = src ? src.name : track.sourceId;
      }
      rows.push(['音源', sourceName]);

      if (track.language) rows.push(['语言', track.language]);

      const frag = document.createDocumentFragment();
      for (const [key, value, kind] of rows) {
        frag.appendChild(U.el('span', { class: 'lyr-fact__k', text: key }));
        const val = U.el('span', { class: 'lyr-fact__v', text: value });
        if (kind) val.dataset.kind = kind;
        val.title = value;
        frag.appendChild(val);
      }
      host.replaceChildren(frag);
    }

    async trySidecar(track) {
      const sep = track.path.includes('\\') ? '\\' : '/';
      const base = track.path.slice(0, track.path.lastIndexOf(sep) + 1);
      const stem = track.name.slice(0, track.name.length - track.ext.length);
      for (const c of [base + stem + '.lrc', base + stem + '.LRC']) {
        try {
          const text = await window.muonium.readText(c);
          if (text && text.trim()) {
            track.lyricsRaw = text;
            track.lyricsSource = 'lrc';
            return;
          }
        } catch {}
      }
    }

    setDoc(raw) {
      this.doc = MU.lyricParser.parse(raw);
      this._docTrackId = this.track ? this.track.id : null;
      if (!this.doc.synced || !this.doc.lines.length) {
        this.doc = null;
        this._docTrackId = null;
        // 本地歌可以放 .lrc 文件补救，在线歌只能等音源收录，文案要分开
        const remote = this.track && this.track.isRemote;
        this.renderEmpty(
          remote ? '这首歌没有歌词' : '这首歌还没有歌词',
          remote ? '音源没有返回歌词，可能是纯音乐或者暂时没有收录。' : '在歌曲旁边放一个同名 .lrc 文件，或把歌词写进标签'
        );
        return;
      }
      this.renderLines(this.doc);
      if (MU.lyricsFx) MU.lyricsFx.setLyrics(this.doc, this.track);
      if (MU.rhythm) MU.rhythm.onLyrics(this.track, this.doc);
      // 打开时先按当前播放位置把高亮定好，否则暂停状态下没有「当前句」，
      // 行高也全是缩小版，滚动位置会按错的尺寸算。
      const t = (MU.player.audio.currentTime || 0) - (MU.state.lyricOffset || 0) / 1000;
      const idx = MU.lyricParser.activeIndex(this.doc.lines, t);
      this.updateLineStates(idx);
      this._curLine = idx;
      if (MU.lyricsFx) MU.lyricsFx.setActiveLine(this.lineEls[idx]);
      requestAnimationFrame(() => this.scrollToActive(true));
    }

    /* 清空歌词时保留节奏覆盖层与瀑布特效层：它们常驻在 stage 里，不能跟着歌词一起删 */
    clearStage() {
      for (const child of Array.from(this.stage.children)) {
        if (child.id !== 'rhythm' && child.id !== 'lyr-fx') child.remove();
      }
    }

    renderEmpty(title, desc, kind) {
      this.clearStage();
      this.doc = null;
      this._docTrackId = null;
      if (MU.lyricsFx) MU.lyricsFx.setLyrics(null, this.track);
      const card = U.el('div', { class: 'lyr__none-card' }, [
        U.el('div', { class: 'lyr__none-mark' }, [U.icon('note')]),
        U.el('strong', { text: title }),
        U.el('div', { class: 'lyr__none-sub', text: desc }),
      ]);
      if (kind === 'loading') {
        card.dataset.kind = 'loading';
        card.appendChild(U.el('div', { class: 'lyr__none-dots' }, [U.el('i'), U.el('i'), U.el('i')]));
      }
      this.stage.appendChild(U.el('div', { class: 'lyr__none' }, [card]));
      this.scroller = null;
      this.lineEls = [];
      this.wordEls = [];
    }

    renderLines(doc) {
      this.clearStage();
      const scroller = U.el('div', { class: 'lyr__scroller' });
      this.lineEls = [];
      this.wordEls = [];

      doc.lines.forEach((line, i) => {
        const row = U.el('div', {
          class: 'lyr-line',
          // 时间码给「瀑布」版式用，::before 通过 attr() 取，不额外加节点
          dataset: { state: 'future', time: U.fmtTime(line.time || 0) },
        });
        const main = U.el('div', { class: 'lyr-line__main' });
        const words = [];

        if (line.words && line.words.length) {
          line.words.forEach((w, k) => {
            const span = U.el('span', { class: 'lyr-w' });
            span.dataset.ch = w.text;
            span.textContent = w.text;
            span.style.setProperty('--p', '0');
            span.style.setProperty('--i', String(k));
            main.appendChild(span);
            words.push({ el: span, t: w.t, d: w.d || 0.3 });
          });
        } else {
          // split into characters so we can still do a karaoke sweep
          const chars = Array.from(line.text || '');
          const per = Math.max(0.03, (line.end - line.time) / Math.max(1, chars.length));
          chars.forEach((ch, k) => {
            const span = U.el('span', { class: 'lyr-w' });
            span.dataset.ch = ch;
            span.textContent = ch;
            span.style.setProperty('--p', '0');
            // 逐字入场动画按这个序号排延迟
            span.style.setProperty('--i', String(k));
            main.appendChild(span);
            words.push({ el: span, t: line.time + k * per, d: per });
          });
        }

        row.appendChild(main);

        if (line.translation && MU.state.showTranslation !== false) {
          const sub = U.el('div', { class: 'lyr-line__sub', text: line.translation });
          row.appendChild(sub);
        }

        row.dataset.index = String(i);
        row.addEventListener('click', () => {
          MU.player.seek(line.time + (MU.state.lyricOffset || 0));
          if (!MU.player.playing) MU.player.play();
        });

        scroller.appendChild(row);
        this.lineEls.push(row);
        this.wordEls.push(words);
      });

      this.stage.appendChild(scroller);
      this.scroller = scroller;
    }

    onTime(current, duration) {
      if (duration > 0) {
        this.curEl.textContent = U.fmtTime(current);
        this.durEl.textContent = U.fmtTime(duration);
        if (this.tCurEl) this.tCurEl.textContent = U.fmtTime(current);
        if (this.tDurEl) this.tDurEl.textContent = U.fmtTime(duration);
        if (this.railFill) this.railFill.style.width = `${((current / duration) * 100).toFixed(2)}%`;
        if (this.wave) {
          this.wave.setDuration(duration);
          this.wave.setProgress(current / duration);
        }
      }
      if (!this.doc || !this.doc.synced) return;
      const t = current - (MU.state.lyricOffset || 0) / 1000;
      const idx = MU.lyricParser.activeIndex(this.doc.lines, t);

      if (idx !== this._curLine) {
        this.updateLineStates(idx);
        // 索引必须先落位再滚动：scrollToActive 读的是 this._curLine，
        // 先滚后写会让每一次切句都按「上一句」定位，整块歌词永久低一行。
        this._curLine = idx;
        if (MU.lyricsFx) MU.lyricsFx.setActiveLine(this.lineEls[idx]);
        this.scrollToActive(false, idx);
      }
      if (idx >= 0) this.paintWords(idx, t);
    }

    updateLineStates(idx) {
      // before the first stamp, still give the opening line focus
      const visual = idx < 0 ? 0 : idx;
      // 还没唱到第一句时算「开场」，各版式据此把整块歌词往下压一点
      this.stage.classList.toggle('is-intro', visual === 0);
      this.lineEls.forEach((row, i) => {
        let state;
        if (i === visual) state = 'current';
        else if (i < visual) state = 'past';
        else state = 'future';
        row.dataset.state = state;
        // 经典版式的「转鼓」：离当前句越远，绕 X 轴转得越多（参考 Segue 的 _Wheel）。
        // 同时写有符号距离和绝对距离：角度用 --lyr-d，近大远小的缩放用 --lyr-ad。
        // 所有 transform 仍在 CSS 里算，JS 不碰。
        const dist = Math.max(-6, Math.min(6, i - visual));
        if (row._lyrDist !== dist) {
          row._lyrDist = dist;
          row.style.setProperty('--lyr-d', String(dist));
          row.style.setProperty('--lyr-ad', String(Math.abs(dist)));
        }
        // 「提词」版式只留当前句和下一句，靠这个标记找到下一句
        row.classList.toggle('is-next', i === visual + 1);
      });
      // clear fills on future lines so replay looks right
      for (let i = idx + 1; i < this.wordEls.length; i++) {
        for (const w of this.wordEls[i]) {
          if (w._p !== 0) {
            w.el.style.setProperty('--p', '0');
            w._p = 0;
            w._bumped = false;
            w.el.classList.remove('is-singing');
          }
        }
      }
      // 提词：这句要是太长就缩字号，保证「一句就是一行」。
      // 必须等下一帧：这一行刚拿到 data-state，display:none 还没撤，现在量宽度是 0
      if (this.style === 'tele') {
        this.lineEls.forEach((row, i) => {
          if (i === visual) return;
          const m = row.querySelector('.lyr-line__main');
          if (m && m.style.fontSize) m.style.fontSize = ''; // 清掉上一句缩过的字号
        });
        requestAnimationFrame(() => this.fitTeleLine(visual));
      }
    }

    /* 提词版式的字号自适应。
       固定字号时，长句会被容器切成两段；换到下一句行高又变回去，
       整块跟着上下跳 —— 所以按「一行放得下」反算字号：
       量出这句在基准字号下的自然宽度，按容器宽等比缩，留一个下限。 */
    fitTeleLine(idx) {
      const row = this.lineEls[idx];
      if (!row) return;
      const el = row.querySelector('.lyr-line__main');
      if (!el) return;
      if (!row.clientWidth) return; // 这行还没显示（提词里非当前行是 display:none）

      // 主行本来带 font-size 的弹簧过渡，量之前必须关掉，否则量到的是过渡中间值
      el.style.transition = 'none';
      el.style.fontSize = '';
      void el.offsetWidth; // 强制布局，拿到基准字号下的真实宽度
      const base = parseFloat(getComputedStyle(el).fontSize) || 92;
      const avail = Math.max(260, row.clientWidth - 6);
      const need = el.scrollWidth;
      if (need > avail) {
        el.style.fontSize = Math.max(22, Math.floor((base * avail) / need)) + 'px';
      }
      // 下一帧把过渡还回去，别影响别的版式复用这个元素
      requestAnimationFrame(() => {
        el.style.transition = '';
      });
    }

    /** 唱到这个字：轻轻上浮再落回。
        只做位移、不做缩放 —— scale 会让字形被光栅化后再缩放，边缘发虚，
        同时挤压相邻字，看起来像在「抖」。两段缓动：上去快、回落慢，
        比一条 overshoot 曲线更像自然的弹起。 */
    _bumpWord(el) {
      if (!el || typeof el.animate !== 'function') return;
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      try {
        if (el._bump) el._bump.cancel();
      } catch {}
      // 幅度收在 0.09em：62px 的影院行约 5.6px，24px 的词云约 2.2px。
      // 0.14em 以上在大字号上像「弹出去」，小字号又几乎看不见，两头都不自然。
      el._bump = el.animate(
        [
          { transform: 'translateY(0)', offset: 0, easing: 'cubic-bezier(0.33, 1, 0.68, 1)' },
          { transform: 'translateY(-0.09em)', offset: 0.4, easing: 'cubic-bezier(0.4, 0, 0.5, 1)' },
          { transform: 'translateY(0)', offset: 1 },
        ],
        { duration: 260, fill: 'none' }
      );
    }

    paintWords(idx, t) {
      const words = this.wordEls[idx];
      if (!words) return;
      const line = this.doc.lines[idx];
      let singingMarked = -1;

      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        const next = words[i + 1];
        const end = next ? next.t : w.t + (w.d || 0.3);
        let p;
        if (t >= end) p = 1;
        else if (t <= w.t) p = 0;
        else p = (t - w.t) / Math.max(0.02, end - w.t);

        if (w._p == null || Math.abs(w._p - p) > 0.015) {
          w.el.style.setProperty('--p', p.toFixed(3));
          w._p = p;
        }

        // 唱到这个字的瞬间：往上跳一下（只跳一次，--p 回到 0 才允许再跳）。
        // 阈值取 0.2 而不是刚跨过 0：字要先亮起来再弹，否则看到的是「暗字往上蹦」，
        // 因果断了就显得生硬；0.2 大约是该字唱完 1/5，视觉上已经明显变亮。
        // 必须写在 --p 之后：跳的时候该字的填充值已经是这一帧的，不会读到上一帧的旧值。
        if (p <= 0) w._bumped = false;
        else if (p >= 0.2 && p < 1 && !w._bumped) {
          w._bumped = true;
          this._bumpWord(w.el);
        }
        if (p > 0 && p < 1) {
          if (!w.el.classList.contains('is-singing')) w.el.classList.add('is-singing');
          singingMarked = i;
        } else if (w.el.classList.contains('is-singing') && p >= 1) {
          w.el.classList.remove('is-singing');
        }
      }
      // previous lines fully lit
      for (let i = 0; i < idx; i++) {
        const ws = this.wordEls[i];
        if (ws && ws.length && ws[0]._p !== 1) {
          for (const w of ws) {
            w.el.style.setProperty('--p', '1');
            w._p = 1;
            w.el.classList.remove('is-singing');
          }
        }
      }
    }

    scrollToActive(instant, idxArg) {
      if (!this.scroller || !this.lineEls.length) return;
      const idx = Math.max(0, idxArg === undefined ? this._curLine : idxArg);
      const row = this.lineEls[idx];
      if (!row) return;
      const offset = row.offsetTop + row.offsetHeight / 2;
      if (instant) this.scroller.style.transition = 'none';
      this.scroller.style.transform = `translate3d(0, ${-offset}px, 0)`;
      if (instant) requestAnimationFrame(() => {
        if (this.scroller) this.scroller.style.transition = '';
      });
      this.settleScroll(idx, instant);
    }

    /**
     * 行高是 font-size 过渡动画出来的（30 → 44px），上面读到的 offsetHeight
     * 是动画开始前的小尺寸，所以每次切句都会偏低十来像素。等过渡结束再按
     * 最终行高补一次位置——位移很小，但正是「整块歌词偏下」的最后一截。
     */
    settleScroll(idx, instant) {
      clearTimeout(this._settleTimer);
      const token = ++this._scrollSeq;
      const run = () => {
        if (token !== this._scrollSeq || !this.scroller) return;
        const row = this.lineEls[idx];
        if (!row) return;
        const offset = row.offsetTop + row.offsetHeight / 2;
        const next = `translate3d(0, ${-offset}px, 0)`;
        if (this.scroller.style.transform === next) return;
        this.scroller.style.transform = next;
      };
      const main = this.lineEls[idx] && this.lineEls[idx].querySelector('.lyr-line__main');
      if (main) {
        const onEnd = (e) => {
          if (e.propertyName !== 'font-size') return;
          main.removeEventListener('transitionend', onEnd);
          run();
        };
        main.addEventListener('transitionend', onEnd);
      }
      // 兜底：万一过渡被系统动画偏好关掉，不会有 transitionend
      this._settleTimer = setTimeout(run, instant ? 120 : 760);
    }
  }

  MU.LyricsView = LyricsView;
})();
