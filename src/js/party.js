/* ============================================================
   party.js — listen together over LAN
   host runs an embedded WebSocket relay (main process),
   guests connect by ip:port and follow the playback clock.
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;
  const api = window.muonium;

  const DEFAULT_PORT = 37821;
  const BROADCAST_MS = 2200;
  const DRIFT_LIMIT = 1.6;

  class Party {
    constructor() {
      this.ws = null;
      this.role = null;       // 'host' | 'guest'
      this.port = 0;
      this.ip = '';
      this.roomName = 'Muonify 房间';
      this.members = 0;
      this.remote = null;     // { trackId, title, artist, position, playing, at }
      this._applying = false;
      this._lastBroadcast = 0;
      this._driftCheck = 0;
      this.bindPlayer();
    }

    get active() {
      return !!this.ws && this.ws.readyState === WebSocket.OPEN;
    }

    bindPlayer() {
      MU.bus.on('player:playstate', () => this.broadcast(true));
      MU.bus.on('player:track', () => this.broadcast(true));
      MU.bus.on('player:time', ({ current }) => {
        if (!this.active) return;
        const now = performance.now();
        if (this.role === 'host' && now - this._lastBroadcast > BROADCAST_MS) this.broadcast(false);
        if (this.role === 'guest' && now - this._driftCheck > 1200) {
          this._driftCheck = now;
          this.correctDrift(current);
        }
      });
    }

    /* ---------------- room lifecycle ---------------- */
    async createRoom() {
      if (!api || !api.partyStart) {
        MU.island.notify('一起听需要桌面版', 'error');
        return;
      }
      if (this.active) {
        this.showRoomModal();
        return;
      }
      const res = await api.partyStart(DEFAULT_PORT);
      if (!res || !res.ok) {
        MU.island.notify('房间启动失败：' + (res && res.error ? res.error : '端口被占用'), 'error');
        return;
      }
      this.ip = (await api.localIp()) || '127.0.0.1';
      this.port = res.port;
      this.role = 'host';
      this.connect('127.0.0.1', res.port, () => {
        this.showRoomModal();
        MU.island.notify('房间已创建', 'done');
      });
    }

    promptJoin() {
      const body = U.el('div');
      body.appendChild(U.el('div', { class: 'modal__title', text: '加入一起听' }));
      body.appendChild(U.el('div', { class: 'modal__desc', text: '输入房主的局域网地址，例如 192.168.1.8:37821。双方需要在同一个网络里。' }));

      const field = U.el('div', { class: 'field', style: 'width:100%' });
      field.appendChild(U.icon('users'));
      const input = U.el('input', { type: 'text', placeholder: '192.168.1.8:37821', style: 'width:100%' });
      field.appendChild(input);
      body.appendChild(field);

      const foot = U.el('div', { class: 'modal__foot' });
      const cancel = U.el('button', { class: 'btn', text: '取消' });
      cancel.addEventListener('click', () => MU.bus.emit('ui:modalClose'));
      const join = U.el('button', { class: 'btn btn--primary', text: '加入' });
      join.addEventListener('click', () => {
        const raw = input.value.trim();
        if (!raw) return;
        MU.bus.emit('ui:modalClose');
        this.join(raw);
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') join.click();
      });
      foot.appendChild(cancel);
      foot.appendChild(join);
      body.appendChild(foot);

      MU.bus.emit('ui:modal', { content: body, onMount: () => setTimeout(() => input.focus(), 180) });
    }

    join(address) {
      let host = address;
      let port = DEFAULT_PORT;
      const m = /^([^:]+)(?::(\d+))?$/.exec(address.replace(/^ws:\/\//, ''));
      if (m) {
        host = m[1];
        port = m[2] ? parseInt(m[2], 10) : DEFAULT_PORT;
      }
      this.role = 'guest';
      this.port = port;
      this.ip = host;
      MU.island.notify('正在连接房间…', 'info');
      this.connect(host, port, () => {
        MU.island.notify('已加入房间', 'done');
        this.showRoomModal();
      });
    }

    connect(host, port, onOpen) {
      try {
        this.ws = new WebSocket(`ws://${host}:${port}`);
      } catch (err) {
        MU.island.notify('连接失败', 'error');
        return;
      }
      this.ws.addEventListener('open', () => {
        this.members = 1;
        this.send({ type: 'join', name: 'Muonify' });
        this.broadcast(true);
        if (onOpen) onOpen();
        MU.bus.emit('party:changed', this.snapshot());
      });
      this.ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        this.onMessage(msg);
      });
      this.ws.addEventListener('close', () => {
        this.ws = null;
        this.remote = null;
        MU.bus.emit('party:changed', this.snapshot());
        MU.island.notify('已离开房间', 'info');
      });
      this.ws.addEventListener('error', () => {
        MU.island.notify('房间连接出错', 'error');
      });
    }

    async leave() {
      if (this.ws) {
        try {
          this.ws.close();
        } catch {}
      }
      this.ws = null;
      this.role = null;
      this.remote = null;
      if (api && api.partyStop) await api.partyStop();
      MU.bus.emit('party:changed', this.snapshot());
      MU.island.notify('已离开房间', 'info');
    }

    snapshot() {
      return {
        active: this.active,
        role: this.role,
        ip: this.ip,
        port: this.port,
        members: this.members,
        remote: this.remote,
      };
    }

    /* ---------------- messaging ---------------- */
    send(obj) {
      if (!this.active) return;
      try {
        this.ws.send(JSON.stringify(obj));
      } catch {}
    }

    onMessage(msg) {
      if (!msg || !msg.type) return;
      if (msg.type === 'hello') {
        this.roomName = msg.room || this.roomName;
        this.members = msg.members || 1;
        if (msg.state && msg.state.data && this.role === 'guest') {
          this.applyRemote(msg.state.data);
        }
        MU.bus.emit('party:changed', this.snapshot());
      } else if (msg.type === 'members') {
        this.members = msg.count || 1;
        MU.bus.emit('party:changed', this.snapshot());
      } else if (msg.type === 'state') {
        if (this.role === 'guest' && msg.data) this.applyRemote(msg.data);
      } else if (msg.type === 'chat') {
        MU.island.notify(`${msg.from}: ${msg.text}`, 'info');
      }
    }

    broadcast(immediate) {
      if (!this.active) return;
      if (this.role === 'guest') return;   // host is the clock authority
      const cur = MU.player.current;
      const now = performance.now();
      if (!immediate && now - this._lastBroadcast < BROADCAST_MS) return;
      this._lastBroadcast = now;
      const data = cur
        ? {
            trackId: cur.id,
            path: cur.path,
            title: cur.title,
            artist: cur.artist,
            duration: MU.player.audio.duration || cur.duration || 0,
            position: MU.player.audio.currentTime || 0,
            playing: MU.player.playing,
            at: Date.now(),
          }
        : null;
      this.send({ type: 'state', data, from: 'host' });
    }

    applyRemote(data) {
      if (!data) {
        this.remote = null;
        return;
      }
      this.remote = data;

      // resolve the track locally
      let track = null;
      if (data.path) track = MU.library.lib.byId.get(matchId(data.path)) || MU.library.lib.tracks.find((t) => t.path === data.path);
      if (!track) {
        const key = ((data.title || '') + '|' + (data.artist || '')).toLowerCase();
        track = MU.library.lib.tracks.find((t) => ((t.title || '') + '|' + (t.artist || '')).toLowerCase() === key);
      }
      if (!track) {
        MU.island.notify('对方在播：' + (data.title || '未知'), 'info');
        return;
      }

      const elapsed = data.playing ? (Date.now() - data.at) / 1000 : 0;
      const target = data.position + elapsed;

      this._applying = true;
      if (!MU.player.current || MU.player.current.id !== track.id) {
        const i = MU.player.queue.findIndex((t) => t.id === track.id);
        if (i < 0) MU.player.setQueue([track], 0);
        else MU.player.index = i;
        MU.player.load(track, data.playing);
        setTimeout(() => {
          MU.player.seek(target);
          if (data.playing) MU.player.play();
          this._applying = false;
        }, 320);
      } else {
        if (Math.abs(MU.player.audio.currentTime - target) > DRIFT_LIMIT) MU.player.seek(target);
        if (data.playing && !MU.player.playing) MU.player.play();
        if (!data.playing && MU.player.playing) MU.player.pause();
        this._applying = false;
      }
      MU.bus.emit('party:remote', data);
    }

    correctDrift(current) {
      if (!this.remote || !this.remote.playing) return;
      const elapsed = (Date.now() - this.remote.at) / 1000;
      const target = this.remote.position + elapsed;
      if (Math.abs(current - target) > DRIFT_LIMIT * 1.6) {
        MU.player.seek(target);
      }
    }

    /* ---------------- ui ---------------- */
    showRoomModal() {
      const body = U.el('div');
      body.appendChild(U.el('div', { class: 'modal__title', text: this.role === 'host' ? '房间已开启' : '已加入房间' }));
      body.appendChild(
        U.el('div', {
          class: 'modal__desc',
          text: this.role === 'host' ? '把下面的地址发给朋友，让 TA 在「加入房间」里填入即可同步播放。' : '你正在跟随房主的播放进度。房主切歌时你会自动跟上。',
        })
      );

      if (this.role === 'host') {
        const row = U.el('div', { class: 'modal__row' });
        const left = U.el('div');
        left.appendChild(U.el('div', { text: '房间地址' }));
        left.appendChild(U.el('small', { text: '局域网内可访问' }));
        row.appendChild(left);
        const addr = U.el('code', { class: 'party-addr', text: `${this.ip}:${this.port}` });
        addr.title = '点击复制';
        addr.addEventListener('click', () => {
          navigator.clipboard.writeText(`${this.ip}:${this.port}`).then(() => MU.island.notify('地址已复制', 'done'));
        });
        row.appendChild(addr);
        body.appendChild(row);
      }

      const mrow = U.el('div', { class: 'modal__row' });
      mrow.appendChild(U.el('div', { text: '房间成员' }));
      mrow.appendChild(U.el('div', { class: 'num', text: String(this.members) }));
      body.appendChild(mrow);

      const rrow = U.el('div', { class: 'modal__row' });
      rrow.appendChild(U.el('div', { text: '正在播放' }));
      const now = MU.player.current;
      rrow.appendChild(U.el('div', { text: now ? now.title || now.name : '—', style: 'max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }));
      body.appendChild(rrow);

      const foot = U.el('div', { class: 'modal__foot' });
      const close = U.el('button', { class: 'btn', text: '收起' });
      close.addEventListener('click', () => MU.bus.emit('ui:modalClose'));
      const leave = U.el('button', { class: 'btn', text: '离开房间' });
      leave.addEventListener('click', () => {
        MU.bus.emit('ui:modalClose');
        this.leave();
      });
      foot.appendChild(close);
      foot.appendChild(leave);
      body.appendChild(foot);

      MU.bus.emit('ui:modal', { content: body });
    }
  }

  // helper to mirror library's id hashing without importing internals
  function matchId(path) {
    let h = 2166136261;
    for (let i = 0; i < path.length; i++) {
      h ^= path.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'tr' + (h >>> 0).toString(36) + '_' + U.baseName(path).length.toString(36);
  }

  /* ============================================================
     KugouRoom — 房间开在酷狗，播放状态走官方 genting 接口
     两个人的 Muonify 连同一个房间号就能同步，不用公网 IP。
     房主推歌单/切歌/报进度，房客轮询快照跟播。
     ============================================================ */

  const KG_POLL_MS = 1500;
  const KG_PUSH_MS = 2400;

  class KugouRoom {
    constructor() {
      this.roomId = '';
      this.role = '';        // 'host' | 'guest'
      this.roomName = '';
      this.invite = '';
      this.state = null;      // 最近一次快照
      this.members = [];
      this.messages = [];
      this.busy = false;
      this.error = '';
      this.account = { loggedIn: false, nickname: '' };
      this._timer = null;
      this._lastPush = 0;
      this._lastMembers = 0;
      this._lastChat = 0;
      this._applying = false;
      this.bindPlayer();
    }

    get active() {
      return !!this.roomId;
    }

    get isHost() {
      return this.role === 'host';
    }

    available() {
      return !!(api && api.kgParty);
    }

    async refreshAccount() {
      if (!this.available()) return this.account;
      try {
        this.account = await api.kgParty.status();
      } catch {
        this.account = { loggedIn: false, nickname: '' };
      }
      MU.bus.emit('party:changed', this.snapshot());
      return this.account;
    }

    /** 登录可能发生在别的页面，回到这一页时顺手再问一次（限频，别刷接口） */
    maybeRefreshAccount() {
      const now = performance.now();
      if (now - (this._accountAt || 0) < 6000) return;
      this._accountAt = now;
      this.refreshAccount();
    }

    snapshot() {
      return {
        active: this.active,
        role: this.role,
        roomId: this.roomId,
        roomName: this.roomName,
        invite: this.invite,
        state: this.state,
        members: this.members,
        messages: this.messages,
        busy: this.busy,
        error: this.error,
        account: this.account,
      };
    }

    bindPlayer() {
      MU.bus.on('player:track', () => {
        this.pushSong();
        this.pushMeta(true);
      });
      MU.bus.on('player:playstate', () => {
        this.pushPlayState();
        this.pushMeta(true);
      });
      MU.bus.on('player:time', ({ current }) => {
        if (!this.active || !this.isHost) return;
        this.pushMeta(false);
        const now = performance.now();
        if (now - this._lastPush < KG_PUSH_MS) return;
        this._lastPush = now;
        const sid = MU.sources && MU.sources.activeId ? MU.sources.activeId() : '';
        if (sid !== 'kugou') return; // 非酷狗曲目走 meta 通道
        api.kgParty.progress(Math.round((current || 0) * 1000)).catch(() => {});
      });
    }

    /* ---------------- 房间 ---------------- */

    async create() {
      if (!this.available()) {
        MU.island.notify('一起听需要桌面版', 'error');
        return false;
      }
      if (this.busy) return false;
      if (this.active) {
        MU.island.notify('已经在房间里了', 'info');
        return false;
      }
      this.busy = true;
      this.error = '';
      MU.bus.emit('party:changed', this.snapshot());
      try {
        const name = (this.account.nickname || '我') + ' 的房间';
        // 建房时就把「现在在放什么」带上，对面一进来不用等第一轮轮询。
        // 非酷狗音源推不进 song_info，改走 meta 通道（建完房立刻发一条）。
        const sid = (MU.sources && MU.sources.activeId ? MU.sources.activeId() : '') || '';
        const cur = MU.player.current;
        const queue = (MU.player.queue || []).filter((t) => t && t.isRemote);
        const start =
          sid === 'kugou' && cur && cur.isRemote
            ? {
                hash: KugouRoom.rawHash(cur),
                albumAudioId: (cur.raw && cur.raw.albumAudioId) || cur.albumAudioId || 0,
                progressMs: Math.round((MU.player.audio.currentTime || 0) * 1000),
                playing: !!MU.player.playing,
                playMode: MU.player.mode === 'shuffle' ? 3 : MU.player.mode === 'repeat-one' ? 2 : 1,
                songs: queue.length ? queue : [cur],
              }
            : null;
        const res = await api.kgParty.create(name, start);
        if (!res || !res.ok) {
          this.error = (res && res.error) || '建房失败';
          // 1012 双人房不要实名；万一哪天平台又加门槛，把原话透出来
          if (res && res.code === 'NEED_VERIFY') {
            MU.island.notify(this.error + '  → 到酷狗 App 完成验证后再试', 'error');
          } else {
            MU.island.notify(this.error, 'error');
          }
          return false;
        }
        this.roomId = res.roomId;
        this.role = 'host';
        this.roomName = res.name || name;
        this.invite = res.invite || `kugou:1012:${res.roomId}`;
        this.state = null;
        this.messages = [];
        this.beginPolling();
        // 当前音源不是酷狗：房间里的「在放什么」靠 meta 传
        if (!start) this.pushMeta(true);
        MU.island.notify('一起听房间已开好，把邀请码发给对面', 'done');
        MU.bus.emit('party:changed', this.snapshot());
        return true;
      } finally {
        this.busy = false;
        MU.bus.emit('party:changed', this.snapshot());
      }
    }

    async join(invite) {
      if (!this.available()) return false;
      if (this.busy) return false;
      this.busy = true;
      this.error = '';
      MU.bus.emit('party:changed', this.snapshot());
      try {
        const res = await api.kgParty.join(invite);
        if (!res || !res.ok) {
          this.error = (res && res.error) || '加入失败';
          MU.island.notify(this.error, 'error');
          return false;
        }
        this.roomId = res.roomId;
        this.role = 'guest';
        this.invite = res.invite || '';
        this.roomName = '';
        this.messages = [];
        this.beginPolling();
        MU.island.notify('已加入房间，正在跟随房主', 'done');
        MU.bus.emit('party:changed', this.snapshot());
        return true;
      } finally {
        this.busy = false;
        MU.bus.emit('party:changed', this.snapshot());
      }
    }

    async leave() {
      if (!this.available() || !this.active) return;
      this.stopPolling();
      const wasHost = this.isHost;
      this.roomId = '';
      this.role = '';
      this.roomName = '';
      this.invite = '';
      this.state = null;
      this.members = [];
      this.messages = [];
      try {
        await api.kgParty.leave();
      } catch {}
      MU.island.notify(wasHost ? '房间已解散' : '已离开房间', 'info');
      MU.bus.emit('party:changed', this.snapshot());
    }

    beginPolling() {
      this.stopPolling();
      const tick = async () => {
        if (!this.active) return;
        await this.pull();
        this._timer = setTimeout(tick, KG_POLL_MS);
      };
      tick();
    }

    stopPolling() {
      if (this._timer) clearTimeout(this._timer);
      this._timer = null;
    }

    /* ---------------- 同步 ---------------- */

    async pull() {
      if (!this.available() || !this.active) return;
      let res;
      try {
        res = await api.kgParty.state();
      } catch {
        return;
      }
      if (!res || !res.ok || !res.state) return;
      const state = res.state;
      const now = Date.now();
      this.state = Object.assign({}, state, { at: now });
      if (state.roomName) this.roomName = state.roomName;
      if (state.closed) {
        MU.island.notify('房间已结束', 'info');
        this.leave();
        return;
      }
      if (this.isHost) {
        // 房主：只顺手刷成员
        if (now - this._lastMembers > 5000) {
          this._lastMembers = now;
          api.kgParty.members().then((r) => {
            if (r && r.ok) {
              this.members = r.list || [];
              MU.bus.emit('party:changed', this.snapshot());
            }
          });
        }
      } else {
        // 房主用的是别的音源时，房间里只有聊天里的 meta 是准的
        let meta = null;
        try {
          meta = await api.kgParty.lastMeta();
        } catch {}
        if (meta && now - meta.at < 60000) await this.applyMeta(meta);
        else this.applyRemote(state, now);
        if (now - this._lastMembers > 5000) {
          this._lastMembers = now;
          api.kgParty.members().then((r) => {
            if (r && r.ok) {
              this.members = r.list || [];
              MU.bus.emit('party:changed', this.snapshot());
            }
          });
        }
      }
      if (now - this._lastChat > 3500) {
        this._lastChat = now;
        api.kgParty.history().then((r) => {
          if (r && r.ok) {
            const changed = JSON.stringify(r.list) !== JSON.stringify(this.messages);
            this.messages = r.list || [];
            if (changed) MU.bus.emit('party:changed', this.snapshot());
          }
        });
      }
    }

    /** 房客跟随：曲目、进度、暂停状态 */
    applyRemote(state, now) {
      if (!state.hash) return;
      const want = String(state.hash).toLowerCase();
      const target = (state.progress || 0) / 1000 + (state.playing ? (now - (this._stateAt || now)) / 1000 : 0);
      this._stateAt = now;

      const current = MU.player.current;
      if (current && KugouRoom.rawHash(current) === want) {
        if (Number.isFinite(target) && Math.abs((MU.player.audio.currentTime || 0) - target) > 2.2) MU.player.seek(target);
        if (state.playing && !MU.player.playing) MU.player.play();
        if (!state.playing && MU.player.playing) MU.player.pause();
        return;
      }

      // 队列里有就原地跳，没有就按 hash 现造一条（音源会自己去取流）
      const queue = MU.player.queue || [];
      const index = queue.findIndex((t) => t && KugouRoom.rawHash(t) === want);
      if (index >= 0) {
        MU.player.index = index;
        MU.player.load(queue[index], state.playing, target);
        MU.bus.emit('party:remote', { title: queue[index].title, artist: queue[index].artist });
        return;
      }

      const song = {
        sourceId: 'kugou',
        id: want,
        title: state.title || '房间里的歌',
        artist: state.artist || '',
        raw: { hash: want, mixsongid: state.mixsongid || '', songname: state.title, author_name: state.artist },
      };
      let track = song;
      try {
        track = MU.sources && MU.sources.toTrack ? MU.sources.toTrack(song) : song;
        MU.player.setQueue([track], 0);
        MU.player.load(track, state.playing, target);
      } catch {}
      MU.bus.emit('party:remote', { title: track.title, artist: track.artist });
    }

    /** 在线曲目的 id 是 'src:音源:hash'，房间那边只认 hash */
    static rawHash(track) {
      if (!track) return '';
      const raw = track.raw && (track.raw.hash || track.raw.id);
      if (raw) return String(raw).toLowerCase();
      const id = String(track.id || '');
      const m = /^src:[^:]+:(.+)$/.exec(id);
      return (m ? m[1] : id).toLowerCase();
    }

    /* ---------- 跨音源：房间当管道，歌走各自的音源 ----------
       酷狗房间只认酷狗 hash。房主用网易云/QQ 时，把「歌名+歌手+进度」
       写进房间聊天（⟪mu⟫ 前缀），对面在自己音源里找同一首对齐。 */

    pushMeta(immediate) {
      if (!this.active || !this.isHost) return;
      const sid = MU.sources && MU.sources.activeId ? MU.sources.activeId() : '';
      if (sid === 'kugou') return; // 酷狗曲目走原生 sync，别刷聊天
      const cur = MU.player.current;
      if (!cur || !cur.title) return;
      const now = performance.now();
      if (!immediate && now - (this._lastMeta || 0) < 15000) return;
      this._lastMeta = now;
      const meta = {
        s: sid || '',
        t: cur.title,
        a: cur.artist || '',
        d: Math.round(MU.player.audio.duration || cur.duration || 0),
        p: Math.round((MU.player.audio.currentTime || 0) * 1000),
        g: MU.player.playing ? 1 : 0,
      };
      api.kgParty.sendMeta(meta).catch(() => {});
    }

    /** 房客：按对面发来的歌名在自己音源里找同一首，并对齐进度 */
    async applyMeta(meta) {
      if (!meta || !meta.t) return;
      if (this._metaSeen === meta.at) return;
      this._metaSeen = meta.at;
      const target = (Number(meta.p) || 0) / 1000 + (meta.g ? (Date.now() - meta.at) / 1000 : 0);

      const cur = MU.player.current;
      if (cur && (cur.title || '') === meta.t && (cur.artist || '') === (meta.a || '')) {
        if (meta.g && !MU.player.playing) MU.player.play();
        if (!meta.g && MU.player.playing) MU.player.pause();
        if (Number.isFinite(target) && Math.abs((MU.player.audio.currentTime || 0) - target) > 2.5) MU.player.seek(target);
        return;
      }

      const song = await this.findSong(meta);
      if (!song) {
        MU.island.notify('对面在放：' + meta.t + (meta.a ? ' · ' + meta.a : ''), 'info');
        return;
      }
      try {
        const track = MU.sources.toTrack(song);
        await MU.sources.resolve(track);
        MU.player.setQueue([track], 0);
        MU.player.load(track, !!meta.g, target);
        MU.bus.emit('party:remote', { title: track.title, artist: track.artist });
      } catch (err) {
        MU.island.notify('跟播失败：' + ((err && err.message) || '取流出错'), 'error');
      }
    }

    /** 在当前音源里按「歌名 + 歌手」找同一首，结果缓存，别每次轮询都搜 */
    async findSong(meta) {
      const key = (meta.t || '') + '|' + (meta.a || '');
      if (this._songCache && this._songCache.has(key)) return this._songCache.get(key);
      if (!MU.sources || !MU.sources.search) return null;
      let list = [];
      try {
        list = await MU.sources.search(((meta.t || '') + ' ' + (meta.a || '')).trim());
      } catch {
        list = [];
      }
      if (!list || !list.length) {
        try {
          list = await MU.sources.search(meta.t);
        } catch {
          list = [];
        }
      }
      const hit = (list || [])[0] || null;
      if (!this._songCache) this._songCache = new Map();
      // 缓存别无限长
      if (this._songCache.size > 40) this._songCache.clear();
      this._songCache.set(key, hit);
      return hit;
    }

    pushSong() {
      if (!this.active || !this.isHost || this._applying) return;
      const sid = MU.sources && MU.sources.activeId ? MU.sources.activeId() : '';
      if (sid !== 'kugou') return; // 非酷狗曲目推不进 song_info，交给 pushMeta
      const cur = MU.player.current;
      if (!cur || !cur.isRemote) return;
      const hash = KugouRoom.rawHash(cur);
      if (!hash) return;
      const song = {
        id: hash,
        sourceId: cur.sourceId || 'kugou',
        albumAudioId: (cur.raw && cur.raw.albumAudioId) || cur.albumAudioId || 0,
      };
      api.kgParty
        .switch(song)
        .then((r) => {
          if (r && !r.ok) MU.island.notify('切歌同步失败：' + (r.error || '未知'), 'error');
        })
        .catch(() => {});
    }

    pushPlayState() {
      if (!this.active || !this.isHost) return;
      api.kgParty.playstate(MU.player.playing).catch(() => {});
    }

    async send(text) {
      const body = String(text || '').trim();
      if (!body || !this.active) return;
      const res = await api.kgParty.chat(body).catch(() => null);
      if (res && !res.ok) MU.island.notify('发送失败：' + (res.error || '未知'), 'error');
      await this.pull();
    }

    async square(page) {
      if (!this.available()) return [];
      const res = await api.kgParty.square(page || 1).catch(() => null);
      return res && res.ok ? res.list || [] : [];
    }
  }

  /* ============================================================
     NeteaseRoom — 房间开在网易云，播放状态走 listen/together/*
     房主推歌单/切歌/暂停/进度，房客轮询 playCommand 跟播。
     不依赖酷狗账号，只依赖双方本来就要登录的网易云账号。
     ============================================================ */

  const NE_POLL_MS = 1500;
  const NE_SEEK_MS = 5000;
  const NE_HEARTBEAT_MS = 20000;
  const NE_QUEUE_MS = 3000;

  class NeteaseRoom {
    constructor() {
      this.roomId = '';
      this.role = ''; // 'host' | 'guest'
      this.roomName = '';
      this.invite = '';
      this.shareUrl = '';
      this.state = null;
      this.members = [];
      this.busy = false;
      this.error = '';
      this.account = { loggedIn: false, nickname: '' };
      this._timer = null;
      this._lastSeek = 0;
      this._lastHeartbeat = 0;
      this._lastQueue = 0;
      this._lastQueueKey = '';
      this._lastSongId = 0;
      this._cmdSeq = 0;
      this._cmdAt = 0;
      this._cmdProgress = 0;
      this._cmdPlayStatus = '';
      this._details = new Map();
      this.bindPlayer();
    }

    get active() {
      return !!this.roomId;
    }

    get isHost() {
      return this.role === 'host';
    }

    available() {
      return !!(api && api.neParty);
    }

    async refreshAccount() {
      if (!this.available()) return this.account;
      try {
        const res = await api.neParty.status();
        this.account = {
          loggedIn: !!(res && res.loggedIn),
          nickname: (res && res.nickname) || '',
        };
        if (res && res.inRoom && !this.active) {
          this.roomId = res.roomId || '';
          this.role = res.role || '';
          this.roomName = res.roomName || '';
          this.invite = res.invite || '';
          this.shareUrl = res.shareUrl || '';
          this.beginPolling();
        }
      } catch {
        this.account = { loggedIn: false, nickname: '' };
      }
      MU.bus.emit('party:changed', this.snapshot());
      return this.account;
    }

    maybeRefreshAccount() {
      const now = performance.now();
      if (now - (this._accountAt || 0) < 6000) return;
      this._accountAt = now;
      this.refreshAccount();
    }

    snapshot() {
      return {
        active: this.active,
        role: this.role,
        roomId: this.roomId,
        roomName: this.roomName,
        invite: this.invite,
        shareUrl: this.shareUrl,
        state: this.state,
        members: this.members,
        busy: this.busy,
        error: this.error,
        account: this.account,
        now: MU.player && MU.player.current
          ? { title: MU.player.current.title, artist: MU.player.current.artist }
          : null,
      };
    }

    /* ---------------- 网易云曲目识别 ---------------- */

    static songId(track) {
      if (!track) return 0;
      if (track.sourceId && track.sourceId !== 'netease') return 0;
      const raw = track.raw || {};
      const id = Number(raw.id || (raw.songInfo && raw.songInfo.id) || String(track.id || '').split(':').pop());
      return Number.isFinite(id) ? id : 0;
    }

    queueIds() {
      const ids = [];
      for (const track of MU.player.queue || []) {
        const id = NeteaseRoom.songId(track);
        if (id) ids.push(id);
        if (ids.length >= 100) break;
      }
      return ids;
    }

    findBySongId(id) {
      const want = Number(id);
      if (!want) return null;
      for (const track of MU.player.queue || []) {
        if (NeteaseRoom.songId(track) === want) return track;
      }
      return null;
    }

    async trackFor(id) {
      const want = Number(id);
      if (!want) return null;
      if (this._details.has(want)) return this._details.get(want);
      try {
        const res = await api.neParty.details([want]);
        const song = res && res.ok && res.songs && res.songs[0];
        if (!song) return null;
        const track = MU.sources.toTrack(Object.assign({}, song, { sourceId: 'netease' }));
        this._details.set(want, track);
        return track;
      } catch {
        return null;
      }
    }

    /* ---------------- 房主推送 ---------------- */

    bindPlayer() {
      MU.bus.on('player:track', () => {
        if (!this.active || !this.isHost) return;
        this.pushGoto();
        this.pushQueue(true);
      });
      MU.bus.on('player:playstate', () => {
        if (!this.active || !this.isHost) return;
        this.pushPlayState();
      });
      MU.bus.on('player:queue', () => {
        if (!this.active || !this.isHost) return;
        this.pushQueue(false);
      });
      MU.bus.on('player:time', () => {
        if (!this.active || !this.isHost) return;
        this.pushProgress();
        this.pushQueue(false);
      });
    }

    progressMs() {
      const audio = MU.player && MU.player.audio;
      return Math.max(0, Math.round(((audio && audio.currentTime) || 0) * 1000));
    }

    pushGoto() {
      const id = NeteaseRoom.songId(MU.player.current);
      if (!id) return;
      api.neParty
        .command({
          type: 'GOTO',
          progress: this.progressMs(),
          playing: !!MU.player.playing,
          formerSongId: this._lastSongId || 0,
          targetSongId: id,
        })
        .then((res) => {
          if (res && res.ok) this._lastSongId = id;
        })
        .catch(() => {});
    }

    pushPlayState() {
      const id = NeteaseRoom.songId(MU.player.current);
      if (!id) return;
      api.neParty
        .command({
          type: MU.player.playing ? 'PLAY' : 'PAUSE',
          progress: this.progressMs(),
          playing: !!MU.player.playing,
          formerSongId: id,
          targetSongId: id,
        })
        .catch(() => {});
    }

    pushProgress() {
      const id = NeteaseRoom.songId(MU.player.current);
      if (!id) return;
      const now = performance.now();
      if (MU.player.playing && now - this._lastSeek > NE_SEEK_MS) {
        this._lastSeek = now;
        api.neParty
          .command({
            type: 'SEEK',
            progress: this.progressMs(),
            playing: true,
            formerSongId: id,
            targetSongId: id,
          })
          .catch(() => {});
      }
      if (now - this._lastHeartbeat > NE_HEARTBEAT_MS) {
        this._lastHeartbeat = now;
        api.neParty
          .heartbeat({ songId: id, progress: this.progressMs(), playing: !!MU.player.playing })
          .catch(() => {});
      }
    }

    pushQueue(force) {
      if (!this.active || !this.isHost) return;
      const now = performance.now();
      if (!force && now - this._lastQueue < NE_QUEUE_MS) return;
      const ids = this.queueIds();
      if (!ids.length) return;
      const key = ids.join(',');
      if (!force && key === this._lastQueueKey) return;
      this._lastQueue = now;
      this._lastQueueKey = key;
      api.neParty.sync(ids).catch(() => {});
    }

    /* ---------------- 房间 ---------------- */

    async create() {
      if (!this.available()) {
        MU.island.notify('一起听需要桌面版', 'error');
        return false;
      }
      if (this.busy) return false;
      if (this.active) {
        MU.island.notify('已经在房间里了', 'info');
        return false;
      }
      const sid = MU.sources && MU.sources.activeId ? MU.sources.activeId() : '';
      if (sid && sid !== 'netease') {
        MU.island.notify('先把音源切到网易云，再开网易云一起听', 'info');
        return false;
      }
      this.busy = true;
      this.error = '';
      MU.bus.emit('party:changed', this.snapshot());
      try {
        const cur = MU.player.current;
        const songId = NeteaseRoom.songId(cur);
        let songs = this.queueIds();
        if (!songs.length && songId) songs = [songId];
        const res = await api.neParty.create({
          name: (this.account.nickname || '我') + ' 的房间',
          songs,
          songId,
          progress: this.progressMs(),
          playing: !!MU.player.playing,
        });
        if (!res || !res.ok) {
          this.error = (res && res.error) || '建房失败';
          MU.island.notify(this.error, 'error');
          return false;
        }
        this.roomId = res.roomId;
        this.role = 'host';
        this.roomName = res.name || '一起听房间';
        this.invite = res.invite || '';
        this.shareUrl = res.shareUrl || '';
        this.state = null;
        this.members = [];
        this._lastSongId = songId || 0;
        this._lastQueueKey = songs.join(',');
        this._cmdAt = 0;
        this._cmdSeq = 0;
        this.beginPolling();
        MU.island.notify('网易云一起听房间已开好，把邀请码发给对面', 'done');
        MU.bus.emit('party:changed', this.snapshot());
        return true;
      } finally {
        this.busy = false;
        MU.bus.emit('party:changed', this.snapshot());
      }
    }

    async join(invite) {
      if (!this.available()) return false;
      if (this.busy) return false;
      this.busy = true;
      this.error = '';
      MU.bus.emit('party:changed', this.snapshot());
      try {
        const res = await api.neParty.join(invite);
        if (!res || !res.ok) {
          this.error = (res && res.error) || '加入失败';
          MU.island.notify(this.error, 'error');
          return false;
        }
        this.roomId = res.roomId;
        this.role = 'guest';
        this.roomName = '一起听房间';
        this.invite = res.invite || '';
        this.shareUrl = res.shareUrl || '';
        this.state = res.state || null;
        this.members = (res.state && res.state.members) || [];
        this.beginPolling();
        MU.island.notify('已加入网易云一起听，正在跟随房主', 'done');
        MU.bus.emit('party:changed', this.snapshot());
        return true;
      } finally {
        this.busy = false;
        MU.bus.emit('party:changed', this.snapshot());
      }
    }

    async leave() {
      if (!this.available() || !this.active) return;
      this.stopPolling();
      const wasHost = this.isHost;
      this.roomId = '';
      this.role = '';
      this.roomName = '';
      this.invite = '';
      this.shareUrl = '';
      this.state = null;
      this.members = [];
      try {
        await api.neParty.leave();
      } catch {}
      MU.island.notify(wasHost ? '房间已解散' : '已离开房间', 'info');
      MU.bus.emit('party:changed', this.snapshot());
    }

    beginPolling() {
      this.stopPolling();
      const tick = async () => {
        if (!this.active) return;
        await this.pull();
        this._timer = setTimeout(tick, NE_POLL_MS);
      };
      tick();
    }

    stopPolling() {
      if (this._timer) clearTimeout(this._timer);
      this._timer = null;
    }

    async pull() {
      if (!this.available() || !this.active) return;
      let res;
      try {
        res = await api.neParty.state();
      } catch {
        return;
      }
      if (!res || !res.ok) return;
      if (!res.inRoom) {
        this.stopPolling();
        this.roomId = '';
        this.role = '';
        this.members = [];
        MU.island.notify('网易云房间已结束', 'info');
        MU.bus.emit('party:changed', this.snapshot());
        return;
      }
      const before = JSON.stringify(this.members);
      this.members = res.members || [];
      this.state = res;
      if (this.isHost) {
        if (JSON.stringify(this.members) !== before) MU.bus.emit('party:changed', this.snapshot());
        return;
      }
      if (res.playCommand) await this.applyRemote(res.playCommand);
      MU.bus.emit('party:changed', this.snapshot());
    }

    async applyRemote(cmd) {
      const id = Number(cmd && cmd.targetSongId);
      if (!id) return;
      const playing = cmd.playStatus === 'PLAY';
      const seq = Number(cmd.serverSeq) || 0;
      const progress = Number(cmd.progress) || 0;
      // serverSeq 缺失时也要能重新对时，否则 _cmdAt 会一直是 0，
      // 房客会把 target 算成 1970 年到现在。
      if (
        !this._cmdAt ||
        (seq && seq !== this._cmdSeq) ||
        (!seq && (progress !== this._cmdProgress || cmd.playStatus !== this._cmdPlayStatus))
      ) {
        this._cmdSeq = seq;
        this._cmdAt = Date.now();
        this._cmdProgress = progress;
        this._cmdPlayStatus = cmd.playStatus;
      }
      const base = this._cmdProgress || 0;
      const target = base / 1000 + (playing ? (Date.now() - this._cmdAt) / 1000 : 0);

      const currentId = NeteaseRoom.songId(MU.player.current);
      if (currentId === id) {
        if (Number.isFinite(target) && Math.abs((MU.player.audio.currentTime || 0) - target) > 2.2) {
          MU.player.seek(target);
        }
        if (playing && !MU.player.playing) MU.player.play();
        if (!playing && MU.player.playing) MU.player.pause();
        return;
      }

      let track = this.findBySongId(id) || (await this.trackFor(id));
      if (!track) return;
      let queue = (MU.player.queue || []).filter((t) => NeteaseRoom.songId(t));
      let index = queue.findIndex((t) => NeteaseRoom.songId(t) === id);
      if (index < 0) {
        queue = [track];
        index = 0;
      }
      try {
        MU.player.setQueue(queue, index);
        MU.player.load(queue[index], playing, target);
      } catch {}
      MU.bus.emit('party:remote', { title: track.title, artist: track.artist });
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    // instantiate after library/player exist
    setTimeout(() => {
      MU.party = new Party();
      MU.kgParty = new KugouRoom();
      MU.kgParty.refreshAccount();
      MU.neParty = new NeteaseRoom();
      MU.neParty.refreshAccount();
    }, 0);
  });
})();
