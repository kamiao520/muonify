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
      this.roomName = 'Muonium 房间';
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
        this.send({ type: 'join', name: 'Muonium' });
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

  window.addEventListener('DOMContentLoaded', () => {
    // instantiate after library/player exist
    setTimeout(() => {
      MU.party = new Party();
    }, 0);
  });
})();
