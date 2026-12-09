/* ============================================================
   player.js — Web Audio playback engine
   queue · modes · crossfade · resume memory · media session
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;

  const FADE_MS = 260;

  class Player {
    constructor() {
      this.audio = new Audio();
      this.audio.preload = 'auto';
      this.audio.crossOrigin = 'anonymous';

      this.ctx = null;
      this.gain = null;
      this.analyser = null;
      this.sourceNode = null;

      this.queue = [];        // array of track objects
      this.index = -1;
      this.mode = 'sequential';
      this.volume = 0.8;
      this.muted = false;
      this.playing = false;
      this.current = null;

      this._fadeTimer = 0;
      this._clock = 0;
      this._seeking = false;
      this._pendingSeek = null;
      this._lastEmit = 0;

      this.bindAudio();
      this.bindMediaSession();
      this.startClock();
    }

    /* ---------------- audio graph ---------------- */
    ensureGraph() {
      if (this.ctx) return;
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        this.ctx = new Ctx();
        this.sourceNode = this.ctx.createMediaElementSource(this.audio);
        this.gain = this.ctx.createGain();
        this.gain.gain.value = this.muted ? 0 : this.volume;
        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 128;
        this.analyser.smoothingTimeConstant = 0.82;
        this.sourceNode.connect(this.analyser);
        this.analyser.connect(this.gain);
        this.gain.connect(this.ctx.destination);
      } catch (err) {
        // AudioContext is optional; the element still plays on its own
        console.warn('[player] audio graph unavailable', err);
        this.ctx = null;
      }
    }

    bindAudio() {
      const a = this.audio;

      a.addEventListener('loadedmetadata', () => {
        if (this.current) {
          this.current.duration = isFinite(a.duration) ? a.duration : this.current.duration || 0;
        }
        if (this._pendingSeek != null) {
          try {
            a.currentTime = Math.min(this._pendingSeek, a.duration - 0.05);
          } catch {}
          this._pendingSeek = null;
        }
        MU.bus.emit('player:duration', a.duration || 0);
      });

      a.addEventListener('timeupdate', () => this.emitTime(true));

      a.addEventListener('play', () => {
        this.playing = true;
        document.body.classList.add('is-playing');
        MU.bus.emit('player:playstate', true);
        this.persistPosition();
        // 真正出声才算听过：自动切歌、随机、下一首都会走到这里，
        // 只靠「点歌」那一处记录的话，连着听一小时也只有第一首进列表
        this.pushRecent(this.current);
      });

      a.addEventListener('pause', () => {
        this.playing = false;
        document.body.classList.remove('is-playing');
        MU.bus.emit('player:playstate', false);
        this.persistPosition();
      });

      a.addEventListener('ended', () => {
        this.handleEnded();
      });

      a.addEventListener('error', () => {
        const err = a.error;
        if (!this.current) return;
        // 已经切到别的歌了，这是上一条 src 的迟到错误
        if (this._srcToken !== this._loadToken) return;
        console.warn('[player] audio error', err && err.code, this.current && this.current.path);
        MU.bus.emit('player:error', { code: err && err.code, track: this.current });
        // 解码/网络失败也算播不了，走同一套跳过逻辑
        this.handleTrackError(this.current, err && err.code === 4 ? '音源不支持' : '音频加载失败');
      });

      a.addEventListener('waiting', () => MU.bus.emit('player:buffering', true));
      a.addEventListener('canplay', () => MU.bus.emit('player:buffering', false));
      a.addEventListener('playing', () => {
        MU.bus.emit('player:buffering', false);
        // 真的出声了才清零，避免「跳过 N 首后又能播」被提前重置
        this.failStreak = 0;
        if (this.current) this.current.failed = false;
      });
      a.addEventListener('progress', () => {
        try {
          if (a.buffered.length && a.duration) {
            const end = a.buffered.end(a.buffered.length - 1);
            MU.bus.emit('player:buffered', end / a.duration);
          }
        } catch {}
      });
    }

    bindMediaSession() {
      if (!('mediaSession' in navigator)) return;
      const set = (action, fn) => {
        try {
          navigator.mediaSession.setActionHandler(action, fn);
        } catch {}
      };
      set('play', () => this.play());
      set('pause', () => this.pause());
      set('previoustrack', () => this.prev());
      set('nexttrack', () => this.next());
      set('seekbackward', () => this.seek(this.audio.currentTime - 10));
      set('seekforward', () => this.seek(this.audio.currentTime + 10));
      set('seekto', (d) => {
        if (d && d.seekTime != null) this.seek(d.seekTime);
      });
    }

    updateMediaSession(track) {
      if (!('mediaSession' in navigator) || !track) return;
      try {
        const art = MU.tags.coverUrl(track);
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title || '未知歌曲',
          artist: track.artist || '未知歌手',
          album: track.album || '',
          artwork: art ? [{ src: art, sizes: '512x512', type: 'image/jpeg' }] : [],
        });
      } catch {}
    }

    /* ---------------- clock ---------------- */
    /* 进度时钟。以前挂在 requestAnimationFrame 上，等于每秒 60 次把渲染进程
       叫醒，而 emitTime 自己还限流到 60ms —— 那 44 次唤醒纯属空转。
       窗口最小化（只留悬浮窗）时，这些空转会让 Chromium 认为页面一直活跃，
       不肯把合成和定时器降下去，实测白占几十 MB。
       换成 setTimeout(60)：进度条还是 16fps，后台会被 Chromium 自动节流到 1s。 */
    startClock() {
      clearTimeout(this._clock); // 重复调用（隐藏→恢复）不能留下两条定时器链
      const tick = () => {
        this.emitTime(false);
        this._clock = setTimeout(tick, 60);
      };
      tick();
    }

    stopClock() {
      clearTimeout(this._clock);
      this._clock = 0;
    }

    emitTime(force) {
      const now = performance.now();
      if (!force && now - this._lastEmit < 60) return;
      this._lastEmit = now;
      MU.bus.emit('player:time', {
        current: this.audio.currentTime || 0,
        duration: this.audio.duration || (this.current && this.current.duration) || 0,
        buffered: 0,
      });
    }

    /* ---------------- queue ---------------- */
    setQueue(tracks, startIndex, opts) {
      const list = Array.isArray(tracks) ? tracks.slice() : [];
      // 队列里可能是音源返回的原始条目，统一成 track，否则取流那步会被跳过
      const canWrap = MU.sources && typeof MU.sources.toTrack === 'function';
      this.queue = canWrap
        ? list.map((t) => (t && !t.isRemote && t.sourceId ? MU.sources.toTrack(t) : t))
        : list;
      this.index = typeof startIndex === 'number' ? startIndex : -1;
      this._shuffleBag = null;
      MU.bus.emit('player:queue', this.queue);
      if (opts && opts.autoplay && this.index >= 0) {
        this.load(this.queue[this.index], true);
      }
    }

    enqueueNext(track) {
      if (!track) return;
      if (this.index < 0) {
        this.queue.push(track);
        this.index = this.queue.length - 1;
      } else {
        this.queue.splice(this.index + 1, 0, track);
      }
      MU.bus.emit('player:queue', this.queue);
      MU.island.notify('已加入下一首播放', 'queue');
    }

    enqueueLast(track) {
      if (!track) return;
      this.queue.push(track);
      MU.bus.emit('player:queue', this.queue);
      MU.island.notify('已加入播放队列', 'queue');
    }

    removeAt(i) {
      if (i < 0 || i >= this.queue.length) return;
      const isCurrent = i === this.index;
      this.queue.splice(i, 1);
      if (i < this.index) this.index--;
      else if (isCurrent) {
        this.index = Math.min(this.index, this.queue.length - 1);
        if (this.queue.length && this.playing) this.load(this.queue[this.index], true);
        else if (!this.queue.length) this.clear();
      }
      MU.bus.emit('player:queue', this.queue);
    }

    clear() {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      this.current = null;
      this.queue = [];
      this.index = -1;
      MU.bus.emit('player:track', null);
      MU.bus.emit('player:queue', []);
    }

    /* ---------------- load / play ---------------- */
    load(track, autoplay) {
      if (!track) return;
      // 兜底：直接塞进来的音源条目也转成 track
      if (!track.isRemote && track.sourceId && MU.sources && typeof MU.sources.toTrack === 'function') {
        track = MU.sources.toTrack(track);
      }
      const needsResolve = Boolean(track.isRemote && !track.url);
      // 取流要几秒，先把上一首停下来（此时 current 还是旧的，播放进度才存得对）
      if (needsResolve) {
        try {
          this.audio.pause();
        } catch {}
      }
      this.current = track;
      this._pendingSeek = null;
      // 每次 load 换一个令牌：取流是异步的，期间用户可能又切了歌
      this._loadToken = (this._loadToken || 0) + 1;
      const token = this._loadToken;

      const pos = MU.state.positions && MU.state.positions[track.id];
      if (pos && pos > 3) this._pendingSeek = pos;

      this.updateMediaSession(track);
      MU.bus.emit('player:track', track);
      MU.bus.emit('player:duration', track.duration || 0);

      // 远程曲目要先取流。随机/下一首直接跳过来时 url 还是空的，
      // 老代码会把空字符串塞给 audio.src，于是「点了没反应」。
      if (needsResolve) {
        this.pendingResolve = true;
        MU.island.notify('正在取流…', 'download');
        MU.sources
          .resolve(track)
          .then(() => {
            if (token !== this._loadToken) return;
            this.pendingResolve = false;
            this.attachSource(track, autoplay);
          })
          .catch((err) => {
            if (token !== this._loadToken) return;
            this.pendingResolve = false;
            this.handleTrackError(track, (err && err.message) || '取流失败');
          });
        return;
      }

      this.attachSource(track, autoplay);
    }

    attachSource(track, autoplay) {
      this._srcToken = this._loadToken;
      this.audio.src = track.url;
      try {
        this.audio.load();
      } catch {}
      if (autoplay) this.play(true);
    }

    /** 单曲失败：提示并跳下一首，连续失败到上限就停住，别无限空转 */
    handleTrackError(track, message) {
      // 同一首歌可能同时触发「取流失败」和「解码失败」，只处理一次
      if (this._failToken === this._loadToken) return;
      this._failToken = this._loadToken;

      if (this.queue.length <= 1) {
        MU.island.notify('这首播不了' + (message ? '：' + message : ''), 'error');
        MU.bus.emit('player:playstate', false);
        return;
      }
      this.failStreak = (this.failStreak || 0) + 1;
      // 记下来，随机模式下尽量不再挑到它
      track.failed = true;
      if (this.failStreak >= 5) {
        this.failStreak = 0;
        this.playing = false;
        MU.bus.emit('player:playstate', false);
        MU.island.notify('连续 5 首都播不了，已停下', 'error');
        return;
      }
      MU.island.notify('这首跳过' + (message ? '：' + message : ''), 'error');
      setTimeout(() => {
        // 期间用户可能已经自己切歌了
        if (this.current === track) this.next(true);
      }, 420);
    }

    play(fresh) {
      this.ensureGraph();
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      if (!this.current) {
        if (this.queue.length) {
          if (this.index < 0) this.index = 0;
          this.load(this.queue[this.index], true);
        }
        return;
      }
      // 恢复出来的在线曲目还没有流地址，先 load 一次把流取回来再播
      if (this.current.isRemote && !this.current.url && !this.pendingResolve) {
        this.load(this.current, true);
        return;
      }
      const p = this.audio.play();
      if (p && p.catch) {
        p.catch((err) => {
          console.warn('[player] play rejected', err && err.name);
          MU.bus.emit('player:playstate', false);
          this.playing = false;
          document.body.classList.remove('is-playing');
        });
      }
      this.fadeTo(this.muted ? 0 : this.volume, fresh ? FADE_MS : 120);
    }

    pause() {
      this.audio.pause();
      this.persistPosition();
    }

    toggle() {
      if (this.playing) this.pause();
      else this.play();
    }

    seek(seconds) {
      if (!isFinite(seconds)) return;
      const dur = this.audio.duration || (this.current && this.current.duration) || 0;
      const t = Math.max(0, Math.min(dur ? dur - 0.05 : seconds, seconds));
      try {
        this.audio.currentTime = t;
      } catch {
        this._pendingSeek = t;
      }
      this.emitTime(true);
    }

    seekRatio(r) {
      const dur = this.audio.duration || (this.current && this.current.duration) || 0;
      if (dur) this.seek(dur * U.clamp(r, 0, 1));
    }

    /* ---------------- volume ---------------- */
    setVolume(v) {
      this.volume = U.clamp(v, 0, 1);
      this.muted = this.volume === 0 ? this.muted : false;
      MU.store.set('volume', this.volume, true);
      if (this.gain) this.fadeTo(this.muted ? 0 : this.volume, 100);
      else this.audio.volume = this.muted ? 0 : this.volume;
      MU.bus.emit('player:volume', { volume: this.volume, muted: this.muted });
    }

    toggleMute() {
      this.muted = !this.muted;
      MU.store.set('muted', this.muted, true);
      if (this.gain) this.fadeTo(this.muted ? 0 : this.volume, 140);
      else this.audio.volume = this.muted ? 0 : this.volume;
      MU.bus.emit('player:volume', { volume: this.volume, muted: this.muted });
      if (this.muted) MU.island.notify('已静音', 'volume', 0);
      else MU.island.notify('音量 ' + Math.round(this.volume * 100) + '%', 'volume', this.volume);
    }

    fadeTo(target, ms) {
      if (!this.gain || !this.ctx) {
        this.audio.volume = target;
        return;
      }
      const g = this.gain.gain;
      const now = this.ctx.currentTime;
      try {
        g.cancelScheduledValues(now);
        g.setValueAtTime(g.value, now);
        g.linearRampToValueAtTime(target, now + ms / 1000);
      } catch {
        this.audio.volume = target;
      }
      // keep element volume at 1 so the graph owns the level
      this.audio.volume = 1;
    }

    /* ---------------- modes ---------------- */
    setMode(mode) {
      this.mode = mode;
      // 换模式就重新洗牌，别拿着上一轮的牌堆继续发
      this._shuffleBag = null;
      MU.store.set('playMode', mode, true);
      MU.bus.emit('player:mode', mode);
    }

    cycleMode() {
      const order = ['sequential', 'repeat-all', 'repeat-one', 'shuffle'];
      const i = order.indexOf(this.mode);
      this.setMode(order[(i + 1) % order.length]);
      const label = { sequential: '顺序播放', 'repeat-all': '列表循环', 'repeat-one': '单曲循环', shuffle: '随机播放' }[this.mode];
      MU.island.notify(label, 'mode');
    }

    handleEnded() {
      if (this.mode === 'repeat-one') {
        this.seek(0);
        this.play();
        return;
      }
      this.next(true);
    }

    /**
     * 随机播放用「洗一副牌按顺序发」：一轮之内不重复。
     * 老做法是每次从全部曲目里重新抽（有放回抽样），听十几首就会撞。
     */
    _nextShuffleIndex() {
      const n = this.queue.length;
      // 当前这首不进牌堆：手动跳转之后也不会立刻又抽回同一首
      let bag = (this._shuffleBag || []).filter((k) => k !== this.index && k >= 0 && k < n);
      if (!bag.length) {
        bag = [];
        for (let k = 0; k < n; k++) if (k !== this.index) bag.push(k);
        for (let k = bag.length - 1; k > 0; k--) {
          const j = Math.floor(Math.random() * (k + 1));
          const tmp = bag[k];
          bag[k] = bag[j];
          bag[j] = tmp;
        }
      }
      // 优先发没播放失败的，免得整轮随机都在撞播不了的歌
      let pick = bag.findIndex((k) => !this.queue[k].failed);
      if (pick < 0) pick = 0;
      const idx = bag[pick];
      bag.splice(pick, 1);
      this._shuffleBag = bag;
      return idx;
    }

    next(auto) {
      if (!this.queue.length) return;
      let i = this.index;
      if (this.mode === 'shuffle') {
        i = this.queue.length === 1 ? 0 : this._nextShuffleIndex();
      } else {
        i = i + 1;
        if (i >= this.queue.length) {
          if (this.mode === 'sequential' && auto) {
            this.pause();
            this.seek(0);
            MU.island.notify('已播放完队列', 'done');
            return;
          }
          i = 0;
        }
      }
      this.index = i;
      this.load(this.queue[i], true);
    }

    prev() {
      if (!this.queue.length) return;
      // restart current if we're deep into the track
      if (this.audio.currentTime > 4) {
        this.seek(0);
        return;
      }
      let i = this.index - 1;
      if (i < 0) i = this.queue.length - 1;
      this.index = i;
      this.load(this.queue[i], true);
    }

    playAt(i) {
      if (i < 0 || i >= this.queue.length) return;
      this.index = i;
      this.load(this.queue[i], true);
    }

    playTrack(track, contextList) {
      if (contextList && contextList.length) {
        const i = contextList.findIndex((t) => t.id === track.id);
        this.setQueue(contextList, i >= 0 ? i : 0);
      } else {
        this.setQueue([track], 0);
      }
      this.load(track, true);
      this.pushRecent(track);
    }

    /* ---------------- persistence ---------------- */
    persistPosition() {
      if (!this.current) return;
      const pos = this.audio.currentTime || 0;
      if (!MU.state.positions) MU.state.positions = {};
      MU.state.positions[this.current.id] = pos;
      MU.store.set('lastTrack', this.current.id, true);
      MU.store.save();
    }

    pushRecent(trackOrId) {
      const track = trackOrId && typeof trackOrId === 'object' ? trackOrId : null;
      const id = track ? track.id : trackOrId;
      if (!id) return;
      const prev = MU.state.recent || [];
      if (prev[0] === id) {
        // 暂停/继续会反复触发 play，列表已经在最前面就不必重写；
        // 只有快照还没存过（旧记录）时才补一次
        if (track && track.isRemote && !(MU.state.remoteTracks || {})[id]) {
          MU.library.rememberRemote(track);
          MU.store.save();
        }
        return;
      }
      // 在线歌曲本地库里查不到，得先留一份快照，「最近播放」才不会漏掉它
      if (track) MU.library.rememberRemote(track);
      const list = prev.filter((x) => x !== id);   // 听过又回来：挪到最前，不留两条
      list.unshift(id);
      MU.state.recent = list.slice(0, 200);
      MU.library.pruneRemote();
      MU.store.save();
    }

    /* ---------------- spectrum ---------------- */
    levels() {
      if (!this.analyser) return null;
      const arr = new Uint8Array(this.analyser.frequencyBinCount);
      this.analyser.getByteFrequencyData(arr);
      return arr;
    }
  }

  MU.Player = Player;
})();
