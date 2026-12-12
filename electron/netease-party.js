'use strict';

/* ============================================================
   netease-party.js — 网易云「一起听」原生房间

   房间开在网易云，播放状态走官方的
   /api/listen/together/* 接口。两边各自登录网易云账号，
   连同一个 roomId 即可同步，不依赖酷狗账号。

   加密：weapi 双层 AES + RSA(NONE padding)，和 sources 里的
   netease.native.cjs 使用同一套固定 key / IV / 公钥。
   ============================================================ */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SESSION_FILE = '.netease-session.json';
const BASE = 'https://music.163.com/weapi';
const IV = '0102030405060708';
const PRESET_KEY = '0CoJUm6Qyw8W8jud';
const BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ3
7BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvakl
V8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44
oncaTWz7OBGLbCiK45wIDAQAB
-----END PUBLIC KEY-----`;

const SHARE_BASE = 'https://st.music.163.com/listen-together/share/';

function aes(text, key) {
  const c = crypto.createCipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), Buffer.from(IV, 'utf8'));
  return Buffer.concat([c.update(Buffer.from(text, 'utf8')), c.final()]).toString('base64');
}

function weapi(obj) {
  const text = JSON.stringify(obj || {});
  let secret = '';
  for (let i = 0; i < 16; i++) secret += BASE62[Math.floor(Math.random() * 62)];
  const params = aes(aes(text, PRESET_KEY), secret);
  // RSA 无填充：16 字节明文要左补零到 128 字节
  const block = Buffer.alloc(128);
  Buffer.from(secret.split('').reverse().join(''), 'ascii').copy(block, 128 - 16);
  const encSecKey = crypto
    .publicEncrypt({ key: PUBLIC_KEY, padding: crypto.constants.RSA_NO_PADDING }, block)
    .toString('hex');
  return { params, encSecKey };
}

function text(value) {
  return value === null || value === undefined ? '' : String(value);
}

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function memberList(users, ownerId) {
  return (Array.isArray(users) ? users : []).map((u) => ({
    userId: text(u && u.userId),
    nickname: text((u && u.nickname) || '网易云用户'),
    avatarUrl: text(u && u.avatarUrl),
    host: text(u && u.userId) === text(ownerId),
  }));
}

class NeteaseParty {
  constructor(sourcesDir) {
    this.dir = sourcesDir;
    this.roomId = '';
    this.role = ''; // 'host' | 'guest'
    this.ownerId = 0;
    this.roomName = '';
    this.nickname = '';
    this.members = [];
    this.lastError = '';
    this.seq = 0;
    this._session = null;
  }

  session() {
    try {
      const raw = fs.readFileSync(path.join(this.dir, SESSION_FILE), 'utf8');
      const s = JSON.parse(raw);
      this._session = s && s.musicU ? s : null;
    } catch {
      this._session = null;
    }
    return this._session;
  }

  auth() {
    const s = this.session();
    if (!s || !s.musicU) return null;
    return {
      musicU: text(s.musicU),
      csrf: text(s.csrf),
      nickname: text(s.nickname),
    };
  }

  cookieString() {
    const auth = this.auth();
    const parts = ['os=pc', 'appver=2.10.13'];
    if (auth) {
      parts.push('MUSIC_U=' + auth.musicU);
      if (auth.csrf) parts.push('__csrf=' + auth.csrf);
    }
    return parts.join('; ');
  }

  async post(apiPath, data) {
    const auth = this.auth();
    if (!auth) throw new Error('需要先登录网易云账号');
    const { params, encSecKey } = weapi(data || {});
    const url = BASE + apiPath + (apiPath.includes('?') ? '&' : '?') + 'csrf_token=' + encodeURIComponent(auth.csrf);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: 'https://music.163.com',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Cookie: this.cookieString(),
      },
      body: new URLSearchParams({ params, encSecKey }).toString(),
      signal: AbortSignal.timeout(15000),
    });
    const raw = await res.text();
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new Error(`网易云返回了非 JSON（HTTP ${res.status}）`);
    }
    if (json && (json.code === 301 || json.code === -462)) {
      throw new Error('请求被网易云风控拦截，稍后重试或重新登录');
    }
    // /api/v3/song/detail 这类接口不返回 code，HTTP 200 即可
    if (json && json.code !== undefined && json.code !== 200 && json.code !== 201) {
      throw new Error(text(json.message || json.msg) || `网易云接口返回 ${json.code}`);
    }
    return json;
  }

  invite(songId) {
    if (!this.roomId) return '';
    return `netease:${this.roomId}:${this.ownerId}`;
  }

  shareUrl(songId) {
    if (!this.roomId) return '';
    const query = new URLSearchParams({
      songId: text(songId || ''),
      roomId: this.roomId,
      inviterId: text(this.ownerId),
    });
    return SHARE_BASE + '?' + query.toString();
  }

  status() {
    const auth = this.auth();
    return {
      loggedIn: !!auth,
      nickname: this.nickname || (auth && auth.nickname) || '',
      inRoom: !!this.roomId,
      roomId: this.roomId,
      role: this.role,
      roomName: this.roomName,
      invite: this.invite(),
      shareUrl: this.shareUrl(),
      error: this.lastError,
    };
  }

  async create(start) {
    const opts = start || {};
    try {
      const root = await this.post('/listen/together/room/create', { refer: 'songplay_more' });
      const info = root && root.data && root.data.roomInfo;
      const roomId = text(info && info.roomId);
      if (!roomId) throw new Error((root && root.message) || '建房没有拿到房间号');
      this.roomId = roomId;
      this.role = 'host';
      this.ownerId = number(info.creatorId);
      this.roomName = text(opts.name || '一起听房间').slice(0, 30);
      this.members = memberList(info.roomUsers, this.ownerId);
      this.nickname = text((info.roomUsers && info.roomUsers[0] && info.roomUsers[0].nickname) || this.nickname);
      this.lastError = '';
      this.seq = 0;
      const songId = number(opts.songId);
      const songs = (Array.isArray(opts.songs) ? opts.songs : []).map(number).filter(Boolean);
      if (songs.length || songId) {
        try {
          await this.sync(songs.length ? songs : [songId]);
        } catch (err) {
          console.warn('[netease-party] 初始化房间歌单失败', err && err.message);
        }
      }
      if (songId) {
        try {
          await this.command({
            type: 'GOTO',
            progress: Math.max(0, number(opts.progress)),
            playing: opts.playing !== false,
            formerSongId: 0,
            targetSongId: songId,
          });
        } catch (err) {
          console.warn('[netease-party] 初始化播放状态失败', err && err.message);
        }
      }
      return {
        ok: true,
        roomId: this.roomId,
        invite: this.invite(songId),
        shareUrl: this.shareUrl(songId),
        name: this.roomName,
      };
    } catch (err) {
      this.lastError = err && err.message ? err.message : String(err);
      return { ok: false, error: this.lastError };
    }
  }

  async join(invite) {
    try {
      const parsed = this.parseInvite(invite);
      if (!parsed.roomId) return { ok: false, error: '认不出房间号，请粘贴网易云一起听邀请链接或邀请码' };
      if (!parsed.inviterId) return { ok: false, error: '邀请码缺少房主 ID，请让房主复制完整邀请链接' };
      const root = await this.post('/listen/together/play/invitation/accept', {
        refer: 'inbox_invite',
        roomId: parsed.roomId,
        inviterId: parsed.inviterId,
      });
      if (root && root.code !== undefined && root.code !== 200) {
        throw new Error(text(root.message) || '加入房间失败');
      }
      this.roomId = parsed.roomId;
      this.role = 'guest';
      this.ownerId = parsed.inviterId;
      this.roomName = '一起听房间';
      this.members = [];
      this.lastError = '';
      this.seq = 0;
      this._joinAt = Date.now();
      // accept 之后 status 可能晚一两秒才变成 inRoom，先返回本地房间，
      // 让渲染层轮询；state() 里有 4 秒宽限期，避免刚进来就被判结束。
      return {
        ok: true,
        roomId: this.roomId,
        invite: `netease:${this.roomId}:${this.ownerId}`,
        shareUrl: this.shareUrl(),
        state: { ok: true, inRoom: true, members: [], playCommand: null, playlistIds: [] },
      };
    } catch (err) {
      this.lastError = err && err.message ? err.message : String(err);
      return { ok: false, error: this.lastError };
    }
  }

  async leave() {
    const roomId = this.roomId;
    const wasHost = this.role === 'host';
    this.roomId = '';
    this.role = '';
    this.ownerId = 0;
    this.roomName = '';
    this.members = [];
    this.lastError = '';
    if (roomId && wasHost) {
      try {
        await this.post('/listen/together/end/v2', { roomId });
      } catch (err) {
        console.warn('[netease-party] 解散房间失败', err && err.message);
      }
    }
    return { ok: true };
  }

  async state() {
    if (!this.roomId) return { ok: true, inRoom: false };
    try {
      const root = await this.post('/listen/together/status/get', {});
      const data = (root && root.data) || {};
      if (!data.inRoom) {
        // 房客刚 accept 时服务端状态有延迟，给 4 秒宽限
        if (this.role === 'guest' && Date.now() - (this._joinAt || 0) < 4000) {
          return {
            ok: true,
            inRoom: true,
            roomId: this.roomId,
            role: this.role,
            members: this.members,
            playCommand: null,
            playlistIds: [],
          };
        }
        const ended = this.role === 'host';
        this.roomId = '';
        this.role = '';
        this.members = [];
        return { ok: true, inRoom: false, ended };
      }
      const info = data.roomInfo || {};
      this.ownerId = number(info.creatorId) || this.ownerId;
      this.members = memberList(info.roomUsers, this.ownerId);
      this.nickname = text((info.roomUsers && info.roomUsers[0] && info.roomUsers[0].nickname) || this.nickname);
      let playCommand = null;
      let playlistIds = [];
      try {
        const pl = await this.post('/listen/together/sync/playlist/get', { roomId: this.roomId });
        const body = (pl && pl.data) || {};
        playCommand = body.playCommand || null;
        const display = body.playlist && body.playlist.displayList;
        const random = body.playlist && body.playlist.randomList;
        playlistIds = (display && Array.isArray(display.result) && display.result) ||
          (random && Array.isArray(random.result) && random.result) || [];
      } catch (err) {
        // 房间刚建、还没同步歌单时这里可能为空，不影响成员显示
      }
      return {
        ok: true,
        inRoom: true,
        roomId: this.roomId,
        role: this.role,
        members: this.members,
        playCommand,
        playlistIds: playlistIds.map(text).filter(Boolean),
      };
    } catch (err) {
      this.lastError = err && err.message ? err.message : String(err);
      return { ok: false, error: this.lastError };
    }
  }

  async sync(ids) {
    const songIds = (Array.isArray(ids) ? ids : []).map(number).filter(Boolean);
    if (!this.roomId || !songIds.length) return { ok: true };
    const playlistParam = JSON.stringify({
      commandType: 'REPLACE',
      version: [{ userId: this.ownerId, version: ++this.seq }],
      anchorSongId: '',
      anchorPosition: -1,
      randomList: songIds,
      displayList: songIds,
    });
    await this.post('/listen/together/sync/list/command/report', {
      roomId: this.roomId,
      playlistParam,
    });
    return { ok: true };
  }

  async command(cmd) {
    if (!this.roomId) return { ok: false, error: '还没有加入房间' };
    const c = cmd || {};
    const targetSongId = number(c.targetSongId);
    if (!targetSongId) return { ok: false, error: '没有目标歌曲' };
    const commandInfo = JSON.stringify({
      commandType: text(c.type || 'GOTO'),
      progress: Math.max(0, number(c.progress)),
      playStatus: c.playing === false ? 'PAUSE' : 'PLAY',
      formerSongId: text(number(c.formerSongId)),
      targetSongId: text(targetSongId),
      clientSeq: ++this.seq,
    });
    await this.post('/listen/together/play/command/report', {
      roomId: this.roomId,
      commandInfo,
    });
    return { ok: true };
  }

  async heartbeat(data) {
    if (!this.roomId) return { ok: false, error: '还没有加入房间' };
    const d = data || {};
    await this.post('/listen/together/heartbeat', {
      roomId: this.roomId,
      songId: number(d.songId),
      playStatus: d.playing === false ? 'PAUSE' : 'PLAY',
      progress: Math.max(0, number(d.progress)),
    });
    return { ok: true };
  }

  async details(ids) {
    const list = [...new Set((Array.isArray(ids) ? ids : []).map(number).filter(Boolean))].slice(0, 50);
    if (!list.length) return { ok: true, songs: [] };
    const root = await this.post('/v3/song/detail', {
      c: JSON.stringify(list.map((id) => ({ id }))),
    });
    const songs = (Array.isArray(root && root.songs) ? root.songs : []).map((s) => ({
      id: text(s.id),
      title: text(s.name),
      artist: (Array.isArray(s.ar) ? s.ar : []).map((a) => text(a && a.name)).filter(Boolean).join(' / '),
      album: text(s.al && s.al.name),
      duration: number(s.dt) / 1000,
      cover: text(s.al && s.al.picUrl),
      raw: s,
    }));
    return { ok: true, songs };
  }

  parseInvite(invite) {
    const raw = text(invite).trim();
    if (!raw) return { roomId: '', inviterId: 0 };
    if (raw.startsWith('netease:')) {
      const parts = raw.split(':');
      return { roomId: text(parts[1]), inviterId: number(parts[2]) };
    }
    if (/^https?:\/\//i.test(raw)) {
      try {
        const u = new URL(raw);
        return {
          roomId: text(u.searchParams.get('roomId')),
          inviterId: number(u.searchParams.get('inviterId') || u.searchParams.get('inviterid')),
        };
      } catch {
        return { roomId: '', inviterId: 0 };
      }
    }
    if (raw.includes('#')) {
      const [roomId, inviterId] = raw.split('#');
      return { roomId: text(roomId), inviterId: number(inviterId) };
    }
    return { roomId: raw, inviterId: 0 };
  }
}

module.exports = { NeteaseParty };
