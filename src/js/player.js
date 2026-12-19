/* ============================================================
   player.js — Web Audio playback engine
   queue · modes · crossfade · resume memory · media session
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;

  const FADE_MS = 260;
  // 自然播完前留一段淡出：只有一首 audio，做不了真正的双轨交叉，
  // 但提前把音量收到 0，再接下一首的淡入，接缝比硬切自然得多
  const END_FADE_MS = 1400;

  // 10 段均衡：频率点和 eq.js 里的一致
  const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const EQ_FLAT = EQ_BANDS.map(() => 0);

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
        // 512 点：低频分辨率足够做鼓点检测，节奏画面才不会"乱踩"
        this.analyser.fftSize = 512;
        this.analyser.smoothingTimeConstant = 0.55;
        // 均衡器串在 source 和 analyser 之间：节奏画面看到的也是调过之后的声音
        const eq = (MU.state && MU.state.eq) || null;
        const gains = eq && Array.isArray(eq.gains) && eq.gains.length === EQ_BANDS.length ? eq.gains : EQ_FLAT;
        this.eqGains = gains.slice();
        this.eqFilters = [];
        let node = this.sourceNode;
        EQ_BANDS.forEach((freq, i) => {
          const f = this.ctx.createBiquadFilter();
          f.type = 'peaking';
          f.frequency.value = freq;
          f.Q.value = 1.1;
          f.gain.value = eq && eq.on ? Number(gains[i]) || 0 : 0;
          node.connect(f);
          node = f;
          this.eqFilters.push(f);
        });
        node.connect(this.analyser);
        this.analyser.connect(this.gain);
        this.gain.connect(this.ctx.destination);
      } catch (err) {
        // AudioContext is optional; the element still plays on its own
        console.warn('[player] audio graph unavailable', err);
        this.ctx = null;
      }
    }

    /* 均衡器开关/拉杆变化时调用。图还没建就只记下来，
       等 ensureGraph 时按 state 里的值初始化。 */
    applyEq(gains, on) {
      if (Array.isArray(gains)) this.eqGains = gains.slice();
      if (!this.eqFilters || !this.eqFilters.length) return;
      const list = this.eqGains || EQ_FLAT;
      this.eqFilters.forEach((f, i) => {
        try {
          f.gain.value = on ? Number(list[i]) || 0 : 0;
        } catch {}
      });
    }

    bindAudio() {
      const a = this.audio;

      a.addEventListener('loadedmetadata', () => {
        if (this.current) {
          this.current.duration = isFinite(a.duration) ? a.duration : this.current.duration || 0;
        }
        if (this._pendingSeek != null) {
          const want = this._pendingSeek;
          this._pendingSeek = null;
          // 记录点贴在结尾时从头放，否则会「刚出声就 ended」
          const tooLate = isFinite(a.duration) && a.duration > 0 && want > a.duration - 3;
          try {
            a.currentTime = tooLate ? 0 : Math.min(want, a.duration - 0.05);
          } catch {}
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
      /* 播放中每 20 秒把位置落进 state：只在 play/pause 记录的话，
         一直播着直接退出，存下的还是开播时那一点，回来等于没续上。
         5 秒一写等于每分钟 12 次全量序列化 + 原子落盘，没必要。 */
      if (this.current && this.playing && now - (this._lastPersistAt || 0) > 20000) {
        this._lastPersistAt = now;
        this.persistPosition();
      }
      MU.bus.emit('player:time', {
        current: this.audio.currentTime || 0,
        duration: this.audio.duration || (this.current && this.current.duration) || 0,
        buffered: 0,
      });
      this.maybeEndFade();
    }

    /* 临近结尾时提前淡出：顺序切换/随机/列表循环都适用。
       单曲循环和队列最后一首（顺序播放会停）不淡，避免「歌还没完就弱下去」。 */
    maybeEndFade() {
      if (!this.playing || !this.gain || !this.ctx) return;
      if (this._endFaded) return;
      if (this.mode === 'repeat-one') return;
      if (!this.queue.length || this.index < 0) return;
      if (this.mode === 'sequential' && this.index >= this.queue.length - 1) return;
      const a = this.audio;
      const dur = a.duration;
      if (!isFinite(dur) || dur < 20) return;
      const remain = dur - (a.currentTime || 0);
      if (remain <= 0 || remain > END_FADE_MS / 1000) return;
      this._endFaded = true;
      this.fadeTo(0, Math.max(140, remain * 1000));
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
      // 没播放过的在线歌没有快照，重启后队列会缩水；整批入队时先存一份
      if (MU.library && MU.library.rememberRemotes) MU.library.rememberRemotes(this.queue);
      MU.bus.emit('player:queue', this.queue);
      this.saveQueue();
      if (opts && opts.autoplay && this.index >= 0) {
        this.load(this.queue[this.index], true);
      }
    }

    /** 队列持久化：只存 id，重启后再用 findTrack 还原。
        存整对象会把封面/歌词/raw 全写进 state，体积大几十倍。 */
    saveQueue() {
      MU.state.queue = this.queue.map((t) => (t && t.id) || '').filter(Boolean);
      MU.state.queueIndex = this.index;
      MU.store.save();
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
      this.saveQueue();
      MU.island.notify('已加入下一首播放', 'queue');
    }

    enqueueLast(track) {
      if (!track) return;
      this.queue.push(track);
      MU.bus.emit('player:queue', this.queue);
      this.saveQueue();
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
      this.saveQueue();
    }

    /** 拖动重排：把第 from 首挪到新位置 to（to 是挪走之后的数组下标） */
    moveQueue(from, to) {
      const n = this.queue.length;
      if (from < 0 || from >= n || to < 0 || to >= n || from === to) return;
      const [item] = this.queue.splice(from, 1);
      this.queue.splice(to, 0, item);
      // 当前播放的那首跟着走，别把高亮留在原来的行号上
      if (this.index === from) this.index = to;
      else if (from < this.index && to >= this.index) this.index--;
      else if (from > this.index && to <= this.index) this.index++;
      // 顺序变了，随机牌堆里存的旧下标全部作废
      this._shuffleBag = null;
      MU.bus.emit('player:queue', this.queue);
      this.saveQueue();
    }

    clear() {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      this.current = null;
      this._loadedId = '';
      this.queue = [];
      this.index = -1;
      MU.bus.emit('player:track', null);
      MU.bus.emit('player:queue', []);
      this.saveQueue();
    }

    /* ---------------- load / play ---------------- */
    load(track, autoplay, startAt) {
      if (!track) return;
      // 新歌重新开始，结尾淡出的标记要清掉
      this._endFaded = false;
      // 兜底：直接塞进来的音源条目也转成 track
      if (!track.isRemote && track.sourceId && MU.sources && typeof MU.sources.toTrack === 'function') {
        track = MU.sources.toTrack(track);
      }
      const needsResolve = Boolean(track.isRemote && !track.url);
      const prev = this.current;
      // 取流要几秒，先把上一首停下来（此时 current 还是旧的，播放进度才存得对）
      if (needsResolve) {
        try {
          this.audio.pause();
        } catch {}
      }
      this.current = track;
      /* 切到别的歌：上一首（包括上次退出时那首）的进度作废。
         否则「听 A → 退出 → 听 B → 再点回 A」还会接着退出前的 2:13 播。 */
      if (MU.state.positions) {
        for (const id of [prev && prev.id, MU.state.lastTrack]) {
          if (id && id !== track.id) delete MU.state.positions[id];
        }
      }
      this._pendingSeek = null;
      // 每次 load 换一个令牌：取流是异步的，期间用户可能又切了歌
      this._loadToken = (this._loadToken || 0) + 1;
      const token = this._loadToken;

      /* 切音质要原地重载：调用方传了 startAt 就用它，否则沿用上次的进度。
         但「上次听到结尾」不能算进度：那首歌的位置等于时长，再续播就是一起播
         立刻 ended，表现出来就是「点第一首直接跳到下一首」。这种位置当 0。 */
      const saved = MU.state.positions && MU.state.positions[track.id];
      let pos = Number(startAt) > 0 ? Number(startAt) : Number(saved) || 0;
      const knownDur = Number(track.duration) || 0;
      if (knownDur && pos > knownDur - 4) pos = 0;
      if (pos > 0.5) this._pendingSeek = pos;

      this.updateMediaSession(track);
      MU.bus.emit('player:track', track);
      MU.bus.emit('player:duration', track.duration || 0);

      // 从队列/上次会话恢复的远程曲目可能已经有 url 但没有歌词：
      // 只补歌词，不重新挂 src，避免把正在播的歌从头开始
      if (!needsResolve && track.isRemote && !track.lyricsRaw && !track.lyricFailed && MU.sources && MU.sources.fetchLyric) {
        MU.sources.fetchLyric(track);
      }

      // 远程曲目要先取流。随机/下一首直接跳过来时 url 还是空的，
      // 老代码会把空字符串塞给 audio.src，于是「点了没反应」。
      if (needsResolve) {
        this.pendingResolve = true;
        // 「正在取流…」由 resolve 自己弹：命中本地缓存时不会闪这一下
        MU.sources
          .resolve(track)
          .then(() => {
            if (token !== this._loadToken) return;
            this.pendingResolve = false;
            this.attachSource(track, autoplay);
            this.warmNext();
          })
          .catch((err) => {
            if (token !== this._loadToken) return;
            this.pendingResolve = false;
            this.handleTrackError(track, (err && err.message) || '取流失败');
          });
        return;
      }

      this.attachSource(track, autoplay);
      this.warmNext();
    }

    /* 预取下一首的流地址（不下载音频、不弹提示）：
       顺序/列表循环时下一首的 url 先准备好，切歌就不会卡在「取流中」，
       声音的淡出淡入也才听得出来。随机模式只「看」牌堆顶不消费，
       预取的正是 next() 接下来会抽到的那一首。 */
    warmNext() {
      clearTimeout(this._warmTimer);
      if (!MU.sources || !MU.sources.resolve) return;
      if (this.mode === 'repeat-one') return;
      if (!this.queue.length || this.index < 0) return;
      this._warmTimer = setTimeout(() => {
        let i;
        if (this.mode === 'shuffle') {
          if (this.queue.length < 2) return;
          i = this._peekShuffleIndex();
        } else {
          i = this.index + 1;
          if (i >= this.queue.length) i = 0;
        }
        if (i === this.index) return;
        const next = this.queue[i];
        if (!next || !next.isRemote || next.url) return;
        MU.sources.resolve(next, { silent: true }).catch(() => {});
      }, 1600);
    }

    attachSource(track, autoplay) {
      this._srcToken = this._loadToken;
      this.audio.src = track.url;
      // 记住音频里装的是哪首：切歌瞬间上一首迟到的 pause 事件不能写到新歌上
      this._loadedId = track.id;
      try {
        this.audio.load();
      } catch {}
      // 换歌/重载后把速度补回去（audio 元素不会记住上一次的 rate）
      this.applyRate();
      if (autoplay) {
        // 先把增益归零：手动切歌前面已淡出，自动连播也从 0 淡入，接缝更自然
        this.duckToZero();
        this.play(true);
      }
    }

    /* ---------- 播放速度 ----------
       1.0 以外都保持音高（preservesPitch），变速不变调，听播客/练歌都用得上。 */
    applyRate() {
      const r = Number((MU.state && MU.state.rate) || 1) || 1;
      try {
        this.audio.preservesPitch = true;
        this.audio.mozPreservesPitch = true;
        this.audio.webkitPreservesPitch = true;
        this.audio.playbackRate = r;
      } catch {}
      MU.bus.emit('player:rate', r);
      return r;
    }

    setRate(rate) {
      const r = Math.min(2, Math.max(0.5, Number(rate) || 1));
      MU.state.rate = r;
      if (MU.store && MU.store.save) MU.store.save();
      return this.applyRate();
    }

    /** 单曲失败：提示并跳下一首，连续失败到上限就停住，别无限空转 */
    handleTrackError(track, message) {
      // 同一首歌可能同时触发「取流失败」和「解码失败」，只处理一次
      if (this._failToken === this._loadToken) return;
      this._failToken = this._loadToken;

      const name = (track && (track.title || track.name)) || '这首歌';
      if (this.queue.length <= 1) {
        MU.island.notify(`《${name}》无法播放` + (message ? '：' + message : ''), 'error');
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
      MU.island.notify(`《${name}》跳过` + (message ? '：' + message : ''), 'error');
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
          this.saveQueue();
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
      // 在结尾淡出途中拖回去：把音量补回来，否则会「越拖越静」
      if (this._endFaded) {
        this._endFaded = false;
        if (this.playing) this.fadeTo(this.muted ? 0 : this.volume, 120);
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

    /** 新歌入轨前先把增益压到 0，play() 里的 fadeTo 才有淡入可走 */
    duckToZero() {
      if (!this.gain || !this.ctx) return;
      const now = this.ctx.currentTime;
      try {
        this.gain.gain.cancelScheduledValues(now);
        this.gain.gain.setValueAtTime(0, now);
      } catch {}
      this.audio.volume = 1;
    }

    /* 手动切歌的听感过渡：先把当前这首淡出（150ms，够消掉切源那一下的硬切），
       再换源，换完由 duckToZero + play 的淡入接上。
       自然播完/出错跳歌不走这里——那时已经没有声音可淡出。 */
    crossfadeOut(fn) {
      if (!this.gain || !this.ctx || !this.playing) {
        fn();
        return;
      }
      const t = (this._fadeToken = (this._fadeToken || 0) + 1);
      this.fadeTo(0, 150);
      setTimeout(() => {
        if (t === this._fadeToken) fn();
      }, 160);
    }

    /* ---------------- modes ---------------- */
    setMode(mode) {
      this.mode = mode;
      // 换模式就重新洗牌，别拿着上一轮的牌堆继续发
      this._shuffleBag = null;
      MU.store.set('playMode', mode, true);
      MU.bus.emit('player:mode', mode);
    }

    /* 界面渲染歌单时登记「当前这一页是哪批歌」。它只是上下文，不动队列；
       用户切到随机播放时才把队列换成它——否则会拿着上一个页面的队列随机，
       在「我喜欢」里听到一堆没收藏的歌。 */
    setPageContext(list, label) {
      const items = Array.isArray(list) ? list.filter(Boolean) : [];
      this.pageContext = items.length ? { list: items.slice(), label: String(label || '') } : null;
    }

    clearPageContext() {
      this.pageContext = null;
    }

    _shuffleToPage() {
      const ctx = this.pageContext;
      if (!ctx || !ctx.list.length) return false;
      const wrap = (t) => (t && !t.isRemote && t.sourceId && MU.sources ? MU.sources.toTrack(t) : t);
      const list = ctx.list.map(wrap);
      const same =
        this.queue.length === list.length &&
        list.every((t, k) => this.queue[k] && this.queue[k].id === t.id);
      if (same) {
        // 队列本来就是这批歌：只把索引对准当前这首，别重建牌堆
        if (this.current) {
          const at = list.findIndex((t) => t && t.id === this.current.id);
          if (at >= 0) this.index = at;
          this.saveQueue();
        }
        return false;
      }
      const at = this.current ? list.findIndex((t) => t && t.id === this.current.id) : -1;
      this.setQueue(list, at);
      // 什么都没在放的时候按随机：直接来一首，而不是只改个模式
      if (!this.current && list.length) {
        const start = Math.floor(Math.random() * list.length);
        this.index = start;
        this.saveQueue();
        this.load(list[start], true);
      }
      MU.island.notify(`随机播放 · ${ctx.label || list.length + ' 首'}`, 'mode');
      return true;
    }

    cycleMode() {
      const order = ['sequential', 'repeat-all', 'repeat-one', 'shuffle'];
      const i = order.indexOf(this.mode);
      this.setMode(order[(i + 1) % order.length]);
      const label = { sequential: '顺序播放', 'repeat-all': '列表循环', 'repeat-one': '单曲循环', shuffle: '随机播放' }[this.mode];
      // 切到随机时把队列收回到当前歌单；收了就不用再报一次「随机播放」
      if (!(this.mode === 'shuffle' && this._shuffleToPage())) MU.island.notify(label, 'mode');
    }

    handleEnded() {
      // 正常听完的歌不该留「进度」：不然下次点它会从结尾开始，一出声就跳走
      if (this.current && MU.state.positions) MU.state.positions[this.current.id] = 0;
      // 睡眠定时选了「播完当前歌曲」：停在接缝处，别让下一首先响一声
      if (MU.sleep && MU.sleep.wantsStopAfterTrack && MU.sleep.wantsStopAfterTrack()) {
        MU.sleep.onTrackEnd();
        this.pause();
        return;
      }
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
    _shufflePool() {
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
      this._shuffleBag = bag;
      return bag;
    }

    /** 只看下一首是谁，不消耗牌堆：给预取用，next() 时还会抽到同一首 */
    _peekShuffleIndex() {
      const bag = this._shufflePool();
      let pick = bag.findIndex((k) => !this.queue[k].failed);
      if (pick < 0) pick = 0;
      return bag[pick];
    }

    _nextShuffleIndex() {
      const bag = this._shufflePool();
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
      this.saveQueue();
      const go = () => this.load(this.queue[i], true);
      // 手动切歌才做淡出；auto（播完/出错）时已经没有声音可淡
      if (auto) go();
      else this.crossfadeOut(go);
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
      this.saveQueue();
      this.crossfadeOut(() => this.load(this.queue[i], true));
    }

    playAt(i) {
      if (i < 0 || i >= this.queue.length) return;
      this.index = i;
      this.saveQueue();
      this.crossfadeOut(() => this.load(this.queue[i], true));
    }

    playTrack(track, contextList) {
      if (contextList && contextList.length) {
        const i = contextList.findIndex((t) => t.id === track.id);
        this.setQueue(contextList, i >= 0 ? i : 0);
      } else {
        this.setQueue([track], 0);
      }
      this.crossfadeOut(() => this.load(track, true));
      this.pushRecent(track);
    }

    /* ---------------- persistence ---------------- */
    persistPosition() {
      if (!this.current) return;
      // 切歌瞬间冒出来的 pause 属于上一首：只记音频里真的装着的那首
      if (this._loadedId && this._loadedId !== this.current.id) return;
      const dur = this.audio.duration || Number(this.current.duration) || 0;
      let pos = this.audio.currentTime || 0;
      // 已经放到结尾：记 0，下次点这首从头开始，而不是停在最后一秒
      if (dur && pos >= dur - 1.5) pos = 0;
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

  }

  MU.Player = Player;
})();
