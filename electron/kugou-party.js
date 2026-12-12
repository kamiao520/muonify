'use strict';

/* ============================================================
   kugou-party.js — 酷狗「一起听」直连（无自建服务器）

   思路：房间建在酷狗那边，播放状态通过官方的
   youth/v1/genting/* 接口同步。两个人各自用 Muonify 连同一个
   房间号，就等于把酷狗当成了中转站 —— 不需要公网 IP，也不
   需要谁先开门。

   签名：Android 通道
     md5(salt + 按 key 排序的 "k=v" 拼接 + body + salt)
     salt = OIlwieks28dk2k092lksi2UIkp  (appid 1005 / clientver 20489)

   注意：音乐房间（biz=1009）建房需要账号完成酷狗实名认证。
   未实名时建房返回 20028，这里会去 verifyservice 查出人话原因
   再往上抛，别让界面只显示「失败」。
   ============================================================ */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const GATEWAY = 'https://gateway.kugou.com';
const YOUTH = 'https://youth.kugou.com';
const SALT = 'OIlwieks28dk2k092lksi2UIkp';
const APP_ID = '1005';
const CLIENT_VER = '20489';
/* biz 决定房间形态：
   1012 = 双人一起听（App 里「邀请好友一起听 / 随缘跟听」那个），max_member_num=2，
          **不要求实名**，是默认通道。
   1009 = 公开音乐房间/众乐房（广场上的房），建房要实名，只用来浏览和加入别人的房。 */
const BIZ_DUAL = '1012';
const BIZ_MUSIC = '1009';
const UA = 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi';
const DFID_ALPHABET = '1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';

const md5 = (s) => crypto.createHash('md5').update(String(s), 'utf8').digest('hex');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 字段别名取值，酷狗不同接口同一含义叫法不一样 */
function pick(obj, names) {
  if (!obj || typeof obj !== 'object') return '';
  for (const name of names) {
    const value = obj[name];
    if (value === undefined || value === null) continue;
    const text = String(value).trim();
    if (text && text !== '0') return text;
  }
  return '';
}

function num(obj, names) {
  const text = pick(obj, names);
  const value = Number(text);
  return Number.isFinite(value) ? value : 0;
}

class KugouParty {
  constructor(sourcesDir) {
    this.dir = sourcesDir;
    this.roomId = '';
    this.biz = BIZ_DUAL;
    this.role = ''; // 'host' | 'guest'
    this.roomName = '';
    this.ownerId = '';
    this.listVersion = '';
    this.memberList = [];
    this.messages = [];
    this.lastError = '';
    this.dfid = '';
  }

  /* ---------------- 身份 ---------------- */

  auth() {
    const session = readJson(path.join(this.dir, '.kugou-session.json'));
    if (!session || !session.token || !session.userid) return null;
    return {
      token: String(session.token),
      userid: String(session.userid),
      nickname: String(session.nickname || '我'),
    };
  }

  device() {
    const saved = readJson(path.join(this.dir, '.kugou-device.json'));
    const device = saved && saved.mid ? saved : {};
    if (!this.dfid) {
      // 客房端首次建房用的 dfid：24 位大写字母+数字，跟官方客户端一致
      this.dfid = Array.from({ length: 24 }, () =>
        DFID_ALPHABET[crypto.randomInt(DFID_ALPHABET.length)]
      ).join('');
    }
    return {
      mid: String(device.mid || ''),
      guid: String(device.guid || ''),
      webgl: String(device.webgl || ''),
      dfid: this.dfid,
    };
  }

  status() {
    const auth = this.auth();
    return {
      loggedIn: !!auth,
      nickname: auth ? auth.nickname : '',
      userId: auth ? auth.userid : '',
      inRoom: !!this.roomId,
      roomId: this.roomId,
      role: this.role,
      roomName: this.roomName,
      invite: this.roomId ? `kugou:${this.biz}:${this.roomId}` : '',
      error: this.lastError,
    };
  }

  /* ---------------- 请求 ---------------- */

  sign(params, body) {
    const keys = Object.keys(params).sort();
    const joined = keys.map((k) => `${k}=${params[k] == null ? '' : params[k]}`).join('');
    params.signature = md5(SALT + joined + (body || '') + SALT);
    return params;
  }

  async call(method, base, urlPath, { body = null, params = {}, skipVerify = false } = {}) {
    const auth = this.auth();
    const device = this.device();
    const clienttime = String(Math.floor(Date.now() / 1000));
    const query = this.sign(
      {
        dfid: device.dfid,
        mid: device.mid,
        uuid: '-',
        appid: APP_ID,
        clientver: CLIENT_VER,
        clienttime,
        ...(auth ? { token: auth.token, userid: auth.userid } : {}),
        ...params,
      },
      body ? JSON.stringify(body) : ''
    );

    const search = new URLSearchParams(query).toString();
    const url = `${base}${urlPath}?${search}`;
    const headers = {
      'User-Agent': UA,
      dfid: device.dfid,
      mid: device.mid,
      clienttime,
      'kg-rc': '1',
      'kg-thash': '5d816a0',
      'kg-rec': '1',
      'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F',
    };
    if (body) headers['Content-Type'] = 'application/json';

    let res;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await fetch(url, {
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(15000),
        });
        break;
      } catch (err) {
        // 酷狗网关偶尔抖一下，重试一次再说失败
        if (attempt === 1) return { ok: false, error: `连不上酷狗接口：${err && err.message ? err.message : err}` };
        await new Promise((r) => setTimeout(r, 600));
      }
    }

    const ssa = res.headers.get('ssa-code') || '';
    let data;
    try {
      data = await res.json();
    } catch {
      return { ok: false, error: `接口返回无法解析（HTTP ${res.status}）`, ssa };
    }
    if (data && typeof data === 'object' && (data.errcode === 20028 || ssa)) {
      // 查原因这一步本身也可能被拦，别递归下去
      if (skipVerify) return { ok: false, code: 'NEED_VERIFY', error: (data && data.error) || '酷狗要求完成验证', ssa, data };
      const reason = await this.verifyReason(ssa, data);
      this.lastError = reason;
      return { ok: false, code: 'NEED_VERIFY', error: reason, ssa, data };
    }
    return { ok: true, data, ssa };
  }

  /** 20028 只是「要验证」，真正的原因在 verifyservice 里 */
  async verifyReason(ssa, data) {
    if (!ssa) return (data && data.error) || '酷狗要求完成验证后才能继续';
    const auth = this.auth();
    const info = await this.call('POST', GATEWAY, '/verifyservice/v3/get_verify_info', {
      skipVerify: true,
      body: {
        eventid: ssa,
        userid: Number(auth ? auth.userid : 0),
        platid: 2,
        rtype: 1,
        wasm: 1,
        i: '',
        sid: '',
        edt: '',
      },
    });
    const show = info && info.data && info.data.data ? info.data.data.show : null;
    const text = show && show.msg ? String(show.msg) : '';
    if (text) return text.replace(/^根据相关规定[，,]\s*/, '酷狗提示：');
    return (data && data.error) || '酷狗要求完成验证后才能继续';
  }

  /** 写操作：把 transport 结果折成 { ok, error } */
  async mutate(method, base, urlPath, options) {
    const res = await this.call(method, base, urlPath, options);
    if (!res.ok) return { ok: false, error: res.error, code: res.code };
    if (!KugouParty.isOk(res.data)) return { ok: false, error: KugouParty.failText(res.data), data: res.data };
    return { ok: true, data: res.data };
  }

  /** 酷狗的成功约定：status=1 且 errcode=0（部分接口用 error_code） */
  static isOk(data) {
    if (!data || typeof data !== 'object') return false;
    if (data.status === 1) return true;
    return data.status === undefined && data.errcode === 0;
  }

  static failText(data) {
    if (!data || typeof data !== 'object') return '接口没有返回内容';
    return String(data.error || data.error_msg || data.message || '未知错误');
  }

  /* ---------------- 房间 ---------------- */

  async create(name, start) {
    const auth = this.auth();
    if (!auth) return { ok: false, code: 'NOT_LOGGED_IN', error: '需要先登录酷狗账号' };
    const roomName = (name || `${auth.nickname} 的房间`).slice(0, 30);
    const res = await this.call('POST', GATEWAY, '/rmservice/v1/group/create', {
      body: {
        userid: Number(auth.userid),
        token: auth.token,
        biz: BIZ_DUAL,
        introduction: roomName,
        capacity: 2,
        // 1012 必须带 pass_through_data，少了就是 55023 参数不足
        pass_through_data: { room_privacy: 3, cp_notice: 1 },
      },
    });
    if (!res.ok) return res;
    if (!KugouParty.isOk(res.data)) return { ok: false, error: KugouParty.failText(res.data) };
    const roomId = pick((res.data && res.data.data) || res.data, ['groupid', 'group_id', 'roomid']);
    if (!roomId) return { ok: false, error: (res.data && res.data.error) || '建房没有拿到房间号' };

    this.roomId = roomId;
    this.biz = BIZ_DUAL;
    this.role = 'host';
    this.roomName = roomName;
    this.ownerId = auth.userid;
    this.listVersion = '';
    this.lastError = '';
    // 一建房就把「现在在放什么」写进房间，对面一进来就能对上
    if (start && start.hash) {
      const init = await this.initPlaylist(start.songs || [], start);
      if (!init.ok) console.warn('[kugou-party] 初始化房间歌单失败', init.error);
    }
    return { ok: true, roomId, invite: `kugou:${BIZ_DUAL}:${roomId}`, name: roomName };
  }

  async join(invite) {
    const auth = this.auth();
    if (!auth) return { ok: false, code: 'NOT_LOGGED_IN', error: '需要先登录酷狗账号' };
    const parsed = this.parseInvite(invite);
    if (!parsed.roomId) return { ok: false, error: '认不出房间号，粘贴酷狗邀请码或直接填房间号' };

    const res = await this.call('POST', GATEWAY, '/rmservice/v1/group/join', {
      body: {
        userid: Number(auth.userid),
        token: auth.token,
        biz: parsed.biz,
        groupid: parsed.roomId,
        pass_through_data: { cp_notice: 1 },
      },
    });
    if (!res.ok) return res;
    if (!KugouParty.isOk(res.data)) {
      const text = KugouParty.failText(res.data);
      // 群组不存在 / 已结束是最常见的两种情况，给成人话
      if (/群组不存在|不存在/.test(text)) return { ok: false, error: '这个房间不存在或已结束' };
      return { ok: false, error: text };
    }
    this.roomId = parsed.roomId;
    this.biz = parsed.biz;
    this.role = 'guest';
    this.roomName = '';
    this.ownerId = '';
    this.lastError = '';
    const snapshot = await this.snapshot();
    return { ok: true, roomId: parsed.roomId, invite: `kugou:${parsed.biz}:${parsed.roomId}`, state: snapshot.state || null };
  }

  parseInvite(invite) {
    const text = String(invite || '').trim();
    if (!text) return { roomId: '', biz: BIZ_DUAL };
    const lower = text.toLowerCase();
    // 普通房间号按双人房处理；邀请码里带 biz（kugou:1012:xxx / kugou:1009:xxx）就照它来
    let biz = BIZ_DUAL;
    if (lower.startsWith('kugou:')) {
      const parts = text.split(':');
      if (parts.length >= 3) {
        const tag = parts[1].trim();
        if (/^\d{4}$/.test(tag)) biz = tag;
        return { roomId: parts[2].trim(), biz };
      }
    }
    for (const key of ['roomid=', 'groupid=']) {
      const at = lower.indexOf(key);
      if (at >= 0) {
        const rest = text.slice(at + key.length);
        return { roomId: rest.split(/[&#?\s]/)[0].trim(), biz };
      }
    }
    if (/^\d{6,}$/.test(text)) return { roomId: text, biz };
    return { roomId: '', biz };
  }

  async leave() {
    const roomId = this.roomId;
    const role = this.role;
    this.roomId = '';
    this.role = '';
    this.roomName = '';
    this.ownerId = '';
    this.listVersion = '';
    this.memberList = [];
    this.messages = [];
    if (!roomId) return { ok: true };
    const auth = this.auth();
    const endpoint = role === 'host' ? '/rmservice/v1/group/dismiss' : '/rmservice/v1/group/leave';
    const res = await this.mutate('POST', GATEWAY, endpoint, {
      body: {
        userid: Number(auth ? auth.userid : 0),
        token: auth ? auth.token : '',
        biz: this.biz,
        groupid: roomId,
      },
    });
    // 本地会话已经清了，服务端没确认也只是留个提示
    return res.ok ? { ok: true } : { ok: true, warning: `已退出本地会话，酷狗那边没确认：${res.error}` };
  }

  async heartbeat() {
    if (!this.roomId) return { ok: false };
    const auth = this.auth();
    return this.mutate('POST', GATEWAY, '/rmservice/v1/group/heartbeat', {
      body: {
        userid: Number(auth ? auth.userid : 0),
        token: auth ? auth.token : '',
        biz: this.biz,
        groupid: this.roomId,
      },
    });
  }

  /* ---------------- 播放状态 ---------------- */

  /**
   * 房间当前播放快照。房客靠它跟随，房主靠它确认自己推上去的状态。
   * 真实结构（biz=1009）：
   *   data.progress_info = { cur_song: <hash>, progress: <秒>, album_audio_id }
   *   data.song_info     = [ { hash, singername, album_audio_id, ... } ]   ← 是数组
   *   data.pause         = "1" 播放 / "2" 暂停
   * @returns {{ok:boolean, state?:object, error?:string}}
   */
  async snapshot() {
    if (!this.roomId) return { ok: false, error: '还没有房间' };
    const res = await this.call('POST', GATEWAY, '/youth/v1/genting/music_sync_player', {
      params: { roomid: this.roomId, frm: '2' },
      body: {},
    });
    if (!res.ok) return res;
    const root = (res.data && res.data.data) || res.data || {};
    const prog = root.progress_info && typeof root.progress_info === 'object' ? root.progress_info : {};
    const songs = Array.isArray(root.song_info) ? root.song_info : [];
    const hash = String(prog.cur_song || pick(root, ['cur_song', 'hash'])).toLowerCase();
    const current = songs.find((s) => String((s && s.hash) || '').toLowerCase() === hash) || songs[0] || {};

    const rawProgress = num(prog, ['progress', 'play_progress', 'position']) || num(current, ['progress', 'position']);
    const pause = num(current, ['pause']) || num(root, ['pause']);
    const playState = pick(root, ['play_status', 'playstate', 'state']);
    const playing = pause ? pause === 1 : !/^pause/i.test(playState) && playState !== '0';
    const listVersion = pick(root, ['list_version']);
    if (listVersion) this.listVersion = listVersion;

    // sync_player 不带歌名，用房间歌单补
    let title = pick(current, ['song_name', 'songname', 'audio_name', 'filename', 'name']);
    let artist = pick(current, ['singername', 'author_name', 'singer_name']);
    let mixsongid = pick(prog, ['album_audio_id', 'mixsongid']) || pick(current, ['album_audio_id', 'mixsongid']);
    if (hash && (!title || !mixsongid)) {
      const meta = await this.resolveMeta(hash);
      if (meta) {
        title = title || meta.title;
        artist = artist || meta.artist;
        mixsongid = mixsongid || meta.albumAudioId;
      }
    }

    // 房间信息（名字/房主/人数）sync_player 不带，靠 group/info 补齐；失败也别每轮都问
    if ((!this.roomName || !this.ownerId) && Date.now() - (this._lastInfo || 0) > 10000) {
      this._lastInfo = Date.now();
      await this.roomInfo();
    }

    return {
      ok: true,
      state: {
        roomId: this.roomId,
        roomName: this.roomName,
        ownerId: this.ownerId,
        hash,
        mixsongid,
        title,
        artist,
        progress: rawProgress > 10000 ? rawProgress : rawProgress * 1000,
        playing,
        listVersion: this.listVersion,
        memberCount: this.memberTotal || this.memberList.length,
        closed: false,
      },
    };
  }

  /** 房间歌单：sync_player 只给 hash，名字要从这儿对 */
  async roomPlaylist(force) {
    if (!this.roomId) return [];
    if (!force && this._tracks && Date.now() - (this._tracksAt || 0) < 30000) return this._tracks;
    const res = await this.call('POST', GATEWAY, '/youth/v1/genting/music_fetch_list', {
      params: { roomid: this.roomId },
      body: { pagesize: 50 },
    });
    if (!res.ok) return this._tracks || [];
    const data = (res.data && res.data.data) || {};
    const list = data.songs_info || data.songs || data.list || [];
    const arr = Array.isArray(list) ? list : Object.values(list || {});
    this._tracks = arr
      .map((s) => {
        if (!s) return null;
        const hash = String(s.genting_hash || s.hash || '').toLowerCase();
        if (!hash) return null;
        return {
          hash,
          title: pick(s, ['songname', 'filename', 'song_name', 'name']),
          artist: pick(s, ['singername', 'author_name']),
          albumAudioId: pick(s, ['genting_album_audio_id', 'album_audio_id', 'album_id']),
          duration: num(s, ['duration', 'timelen']) > 1000 ? num(s, ['duration']) / 1000 : num(s, ['duration']),
        };
      })
      .filter(Boolean);
    this._tracksAt = Date.now();
    if (this._tracks.length) this.listVersion = String(data.list_version || this.listVersion || '');
    return this._tracks;
  }

  /** 由 hash 补曲名（房间接口不带歌名） */
  async resolveMeta(hash) {
    const want = String(hash || '').toLowerCase();
    if (!want) return null;
    const list = await this.roomPlaylist(false);
    return list.find((t) => t.hash === want) || null;
  }

  /** 房间基本信息：名字、房主、房态 */
  async roomInfo() {
    if (!this.roomId) return { ok: false };
    const auth = this.auth();
    const res = await this.call('POST', GATEWAY, '/rmservice/v1/group/info', {
      params: { biz: this.biz, groupid: this.roomId },
      body: {
        userid: Number(auth ? auth.userid : 0),
        token: auth ? auth.token : '',
        biz: this.biz,
        groupid: this.roomId,
      },
    });
    if (!res.ok) return res;
    const data = (res.data && res.data.data) || {};
    const name = pick(data, ['name', 'introduction', 'room_name', 'room_theme']);
    if (name) this.roomName = name;
    const owner = pick(data, ['owner_uid', 'userid', 'owner_id']);
    if (owner) this.ownerId = owner;
    this.roomState = pick(data, ['status', 'room_state']);
    return { ok: true, name: this.roomName, ownerId: this.ownerId, status: this.roomState };
  }

  async members() {
    if (!this.roomId) return { ok: false, list: [] };
    const res = await this.call('GET', GATEWAY, '/youth/v1/genting/get_musicroom_member', {
      params: { roomid: this.roomId, page: 1, pagesize: 100, apiver: '3' },
    });
    if (!res.ok) return { ok: false, list: this.memberList, error: res.error };
    const root = (res.data && res.data.data) || {};
    // 真实结构：data.member_list = [{ userid, nick_name, user_pic }]
    const raw = root.member_list || root.list || root.members || root.user_list || [];
    const arr = Array.isArray(raw) ? raw : Object.values(raw || {});
    this.memberTotal = Number(root.total) || arr.length;
    this.memberList = arr
      .map((item) => {
        const user = item && (item.user_info || item.user || item);
        const userId = pick(user, ['userid', 'uid', 'id']);
        if (!userId) return null;
        return {
          userId,
          nickname: pick(user, ['nick_name', 'nickname', 'name']),
          avatar: pick(user, ['user_pic', 'avatar', 'img', 'headimg']),
          host: userId === this.ownerId,
        };
      })
      .filter(Boolean);
    return { ok: true, list: this.memberList };
  }

  /* ---------------- 房主：推歌单 / 推进度 ---------------- */

  audioOf(song) {
    if (!song) return null;
    // 歌曲可能在界面层是 'src:kugou:<hash>' 的播放条目，真正传给酷狗的只有 hash
    const raw = String(song.hash || (song.raw && song.raw.hash) || song.id || '');
    const hash = raw.replace(/^src:[^:]+:/i, '').toLowerCase();
    if (!hash) return null;
    const mix = String(
      song.mixsongid || song.albumAudioId || (song.raw && (song.raw.albumAudioId || song.raw.mixsongid)) || ''
    );
    return { hash, mixsongid: mix, fid: 0 };
  }

  /**
   * 初始化房间歌单。1012 双人房**必须**带 progress_info（少了报 20003），
   * 它同时决定「房间里现在在放哪首、放到哪」，对面一 join 就能对上。
   * @param {Array} songs 队列
   * @param {{hash?:string, albumAudioId?:string, progressMs?:number, playing?:boolean, playMode?:number}} start 当前播放态
   */
  async initPlaylist(songs, start) {
    if (!this.roomId || this.role !== 'host') return { ok: false, error: '只有房主能推歌单' };
    const audios = (songs || []).map((s) => this.audioOf(s)).filter(Boolean).slice(0, 50);
    if (!audios.length) return { ok: false, error: '歌单里没有酷狗能识别的曲子' };

    const cur = start && start.hash ? String(start.hash).toLowerCase() : audios[0].hash;
    const curAudio = audios.find((a) => a.hash === cur) || audios[0];
    const progressInfo = {
      hash: curAudio.hash,
      album_audio_id: String(
        (start && start.albumAudioId) || curAudio.mixsongid || ''
      ),
      progress: Math.max(0, Math.round(Number((start && start.progressMs) || 0) / 1000)),
      pause: start && start.playing ? 1 : 2,
      play_mode: String((start && start.playMode) || 1),
    };

    const res = await this.mutate('POST', GATEWAY, '/youth/v1/genting/init_musicroom', {
      params: { roomid: this.roomId },
      body: { sendall: 1, audios, progress_info: progressInfo },
    });
    if (res.ok && res.data && res.data.data && res.data.data.list_version !== undefined) {
      this.listVersion = String(res.data.data.list_version);
    }
    return res;
  }

  async addSongs(songs) {
    if (!this.roomId || this.role !== 'host') return { ok: false, error: '只有房主能加歌' };
    const audios = (songs || []).map((s) => this.audioOf(s)).filter(Boolean).slice(0, 50);
    if (!audios.length) return { ok: false, error: '没有可加的歌' };
    return this.mutate('POST', GATEWAY, '/youth/v1/genting/music_add', {
      params: { roomid: this.roomId },
      body: { action: 4, list_version: this.listVersion, sendall: 1, audios },
    });
  }

  async switchSong(song) {
    if (!this.roomId || this.role !== 'host') return { ok: false, error: '只有房主能切歌' };
    const audio = this.audioOf(song);
    if (!audio) return { ok: false, error: '这首歌没有酷狗 hash' };
    return this.mutate('POST', GATEWAY, '/youth/v1/genting/music_sw', {
      params: { roomid: this.roomId },
      body: { act_type: 1, list_version: this.listVersion, is_auto: '0', audio: { hash: audio.hash, mixsongid: audio.mixsongid } },
    });
  }

  async reportProgress(progressMs) {
    if (!this.roomId || this.role !== 'host') return { ok: false };
    return this.mutate('POST', GATEWAY, '/youth/v1/genting/music_player_opr', {
      params: { roomid: this.roomId },
      body: { action: 2, progress: Math.max(0, Math.round(progressMs / 1000)) },
    });
  }

  async reportPlayState(playing) {
    if (!this.roomId || this.role !== 'host') return { ok: false };
    return this.mutate('POST', GATEWAY, '/youth/v1/genting/music_player_opr', {
      params: { roomid: this.roomId },
      body: { action: 3, pause: playing ? '1' : '2' },
    });
  }

  /* ---------------- 跨音源中转 ----------------
     酷狗房间的 song_info 只认酷狗 hash。房主用网易云/QQ 时，
     把「歌名 + 歌手 + 进度」塞进房间聊天当第二通道，对面据此在自己
     音源里找同一首。前缀 ⟪mu⟫ 的消息不算聊天内容，界面要过滤掉。 */

  static SYNC_TAG = '⟪mu⟫';

  async sendMeta(meta) {
    if (!this.roomId) return { ok: false, error: '不在房间里' };
    const payload = KugouParty.SYNC_TAG + JSON.stringify(meta);
    if (payload.length > 190) return { ok: false, error: '同步信息太长' };
    return this.sendChat(payload);
  }

  /** 最后一条跨音源同步消息（没有就 null） */
  async lastMeta() {
    if (!this.roomId) return null;
    const history = await this.chatHistory();
    if (!history.ok) return null;
    for (let i = history.list.length - 1; i >= 0; i--) {
      const line = history.list[i];
      if (!line || !line.text || !line.text.startsWith(KugouParty.SYNC_TAG)) continue;
      try {
        const meta = JSON.parse(line.text.slice(KugouParty.SYNC_TAG.length));
        if (!meta || !meta.t) continue;
        return { ...meta, at: Number(line.at) || Date.now(), from: line.userId };
      } catch {
        continue;
      }
    }
    return null;
  }

  /* ---------------- 聊天 ---------------- */

  async sendChat(text) {
    const auth = this.auth();
    const body = String(text || '').trim().slice(0, 200);
    if (!this.roomId || !body) return { ok: false };
    return this.mutate('POST', GATEWAY, '/rmservice/v1/group/chat', {
      body: {
        userid: Number(auth ? auth.userid : 0),
        token: auth ? auth.token : '',
        biz: this.biz,
        groupid: this.roomId,
        message: { msgtype: 801, nickname: auth ? auth.nickname : '', img: '', alert: body },
      },
    });
  }

  async chatHistory() {
    if (!this.roomId) return { ok: false, list: [] };
    const auth = this.auth();
    const res = await this.call('POST', GATEWAY, '/rmservice/v1/group/msg_history', {
      body: {
        userid: Number(auth ? auth.userid : 0),
        token: auth ? auth.token : '',
        biz: this.biz,
        groupid: this.roomId,
        maxid: '0',
        pagesize: '30',
      },
    });
    if (!res.ok) return { ok: false, list: this.messages, error: res.error };
    const root = (res.data && res.data.data) || {};
    // 真实结构：data.list = [{ msgid, uid, addtime, message: { nickname, alert } }]
    const raw = root.list || root.msgs || root.messages || root.msg_list || root.items || [];
    const arr = Array.isArray(raw) ? raw : Object.values(raw || {});
    this.messages = arr
      .map((item) => {
        const message = (item && (item.message || item.msg)) || item || {};
        const text = pick(message, ['alert', 'text', 'content']);
        if (!text) return null;
        return {
          userId: pick(item, ['uid', 'userid']) || pick(message, ['userid', 'uid']),
          nickname: pick(message, ['nickname']) || pick(item, ['nick_name', 'nickname']),
          text,
          at: num(item, ['addtime', 'send_time', 'time', 'timestamp']) * 1000,
        };
      })
      .filter(Boolean)
      // 接口是倒序，翻成时间正序好显示
      .sort((a, b) => (a.at || 0) - (b.at || 0));
    return { ok: true, list: this.messages };
  }

  /* ---------------- 广场 ---------------- */

  async square(page = 1) {
    const res = await this.call('GET', YOUTH, '/v1/genting/square', {
      params: { page, pagesize: 20, order_type: 1 },
    });
    if (!res.ok) return res;
    const root = (res.data && res.data.data) || {};
    const list = root.list || root.rooms || [];
    const arr = Array.isArray(list) ? list : Object.values(list || {});
    const rooms = arr
      .map((item) => {
        const song = (item && item.song_info) || {};
        const info = (item && (item.room_info || item)) || {};
        const roomId = pick(info, ['room_id', 'roomid', 'groupid', 'id']);
        if (!roomId) return null;
        return {
          roomId,
          name: pick(info, ['room_name', 'room_theme', 'name', 'introduction']),
          owner: pick(info, ['nick_name', 'owner_name']) || pick(item.user_info, ['nick_name', 'nickname']),
          memberCount: num(info, ['member_count', 'online_count', 'online_user_count']),
          songName: pick(song, ['song_name', 'songname']),
          artist: (Array.isArray(song.authors) ? song.authors.map((a) => a && a.author_name).filter(Boolean).join(' / ') : '') || pick(song, ['author_name', 'singername']),
        };
      })
      .filter(Boolean);
    return { ok: true, list: rooms };
  }
}

module.exports = { KugouParty };
