'use strict';

/* ============================================================
   scrobble.js — Last.fm / ListenBrainz 上报
   - Last.fm：API 签名 = md5(按 key 排序的 key+value 串 + secret)
   - ListenBrainz：Bearer Token + submit-listens JSON
   只做「正在播放」与「听完一首」两种上报，不做离线补传。
   ============================================================ */

const https = require('node:https');
const crypto = require('node:crypto');
const { URLSearchParams } = require('node:url');
const { errText } = require('./source-host');

const LASTFM_API = 'https://ws.audioscrobbler.com/2.0/';
const LB_API = 'https://api.listenbrainz.org';

function httpsJson(url, opts = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('地址无效'));
    }
    const mod = https;
    const req = mod.request(
      u,
      {
        method: opts.method || 'GET',
        headers: Object.assign({ 'User-Agent': 'Muonify/1.0' }, opts.headers || {}),
        timeout: 15000,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > 512 * 1024) {
            req.destroy(new Error('响应过大'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data = null;
          try {
            data = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, data, text });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('网络超时')));
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function md5(s) {
  return crypto.createHash('md5').update(String(s), 'utf8').digest('hex');
}

/** Last.fm 签名：参数按 key 升序拼接，末尾接 api_secret */
function signLastfm(params, secret) {
  const keys = Object.keys(params)
    .filter((k) => k !== 'format' && k !== 'callback' && params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort();
  let raw = '';
  for (const k of keys) raw += k + params[k];
  return md5(raw + secret);
}

function trackInfo(track) {
  const t = track || {};
  return {
    artist: String(t.artist || '').trim(),
    track: String(t.title || t.name || '').trim(),
    album: String(t.album || '').trim(),
    duration: Math.max(0, Math.round(Number(t.duration) || 0)),
  };
}

class Scrobbler {
  constructor() {
    this.cfg = {
      lastfm: { on: false, apiKey: '', apiSecret: '', sessionKey: '', username: '' },
      listenbrainz: { on: false, token: '', username: '' },
    };
    this.errors = { lastfm: '', listenbrainz: '' };
    this.lastfmAuthToken = '';
  }

  configure(cfg) {
    const c = cfg || {};
    this.cfg = {
      lastfm: Object.assign({ on: false, apiKey: '', apiSecret: '', sessionKey: '', username: '' }, c.lastfm || {}),
      listenbrainz: Object.assign({ on: false, token: '', username: '' }, c.listenbrainz || {}),
    };
    return this.status();
  }

  status() {
    return {
      lastfm: {
        on: !!this.cfg.lastfm.on,
        authorized: !!this.cfg.lastfm.sessionKey,
        username: this.cfg.lastfm.username || '',
        error: this.errors.lastfm || '',
        hasKeys: !!(this.cfg.lastfm.apiKey && this.cfg.lastfm.apiSecret),
      },
      listenbrainz: {
        on: !!this.cfg.listenbrainz.on,
        authorized: !!this.cfg.listenbrainz.token,
        username: this.cfg.listenbrainz.username || '',
        error: this.errors.listenbrainz || '',
      },
    };
  }

  /* ---------------- Last.fm ---------------- */

  async lastfmCall(method, params, opts = {}) {
    const lf = this.cfg.lastfm;
    if (!lf.apiKey || !lf.apiSecret) throw new Error('还没有填 Last.fm API Key / Secret');
    const p = Object.assign({ method, api_key: lf.apiKey, format: 'json' }, params || {});
    if (opts.session) p.sk = lf.sessionKey;
    if (opts.sign) p.api_sig = signLastfm(p, lf.apiSecret);
    const body = new URLSearchParams(p).toString();
    const res = await httpsJson(LASTFM_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (res.data && res.data.error) {
      throw new Error(res.data.message || 'Last.fm 返回错误 ' + res.data.error);
    }
    if (res.status && (res.status < 200 || res.status >= 300)) {
      throw new Error('Last.fm HTTP ' + res.status);
    }
    return res.data || {};
  }

  async lastfmAuthStart() {
    try {
      const data = await this.lastfmCall('auth.getToken', {}, { sign: true });
      const token = data.token;
      if (!token) throw new Error('没有拿到授权 token');
      this.lastfmAuthToken = token;
      this.errors.lastfm = '';
      return {
        ok: true,
        token,
        url: `https://www.last.fm/api/auth/?api_key=${encodeURIComponent(this.cfg.lastfm.apiKey)}&token=${encodeURIComponent(token)}`,
      };
    } catch (err) {
      this.errors.lastfm = errText(err);
      return { ok: false, error: this.errors.lastfm };
    }
  }

  async lastfmAuthComplete(token) {
    const t = String(token || this.lastfmAuthToken || '');
    if (!t) return { ok: false, error: '授权 token 为空，请重新发起授权' };
    try {
      const data = await this.lastfmCall('auth.getSession', { token: t }, { sign: true });
      const session = data.session || {};
      if (!session.key) throw new Error('Last.fm 没有返回 session key');
      this.cfg.lastfm.sessionKey = session.key;
      this.cfg.lastfm.username = session.name || '';
      this.errors.lastfm = '';
      this.lastfmAuthToken = '';
      return { ok: true, sessionKey: session.key, username: session.name || '' };
    } catch (err) {
      this.errors.lastfm = errText(err);
      return { ok: false, error: this.errors.lastfm };
    }
  }

  async nowPlaying(track) {
    const info = trackInfo(track);
    if (!info.artist || !info.track) return { ok: false, error: '缺少歌手或歌名' };
    const out = { lastfm: null, listenbrainz: null };
    const lf = this.cfg.lastfm;
    if (lf.on && lf.sessionKey && lf.apiKey) {
      try {
        const p = { artist: info.artist, track: info.track };
        if (info.album) p.album = info.album;
        if (info.duration) p.duration = String(info.duration);
        await this.lastfmCall('track.updateNowPlaying', p, { sign: true, session: true });
        out.lastfm = { ok: true };
        this.errors.lastfm = '';
      } catch (err) {
        this.errors.lastfm = errText(err);
        out.lastfm = { ok: false, error: this.errors.lastfm };
      }
    }
    const lb = this.cfg.listenbrainz;
    if (lb.on && lb.token) {
      try {
        const body = JSON.stringify({
          listen_type: 'playing_now',
          payload: [
            {
              track_metadata: {
                artist_name: info.artist,
                track_name: info.track,
                release_name: info.album || undefined,
                additional_info: { duration_ms: info.duration ? info.duration * 1000 : undefined, submission_client: 'Muonify' },
              },
            },
          ],
        });
        const res = await httpsJson(`${LB_API}/1/submit-listens`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Token ' + lb.token },
          body,
        });
        if (res.status >= 300) throw new Error((res.data && res.data.error) || 'ListenBrainz HTTP ' + res.status);
        out.listenbrainz = { ok: true };
        this.errors.listenbrainz = '';
      } catch (err) {
        this.errors.listenbrainz = errText(err);
        out.listenbrainz = { ok: false, error: this.errors.listenbrainz };
      }
    }
    return out;
  }

  async scrobble(track, startedAt) {
    const info = trackInfo(track);
    if (!info.artist || !info.track) return { ok: false, error: '缺少歌手或歌名' };
    const ts = Math.max(1, Math.floor((Number(startedAt) || Date.now()) / 1000));
    const out = { lastfm: null, listenbrainz: null };
    const lf = this.cfg.lastfm;
    if (lf.on && lf.sessionKey && lf.apiKey) {
      try {
        const p = { artist: info.artist, track: info.track, timestamp: String(ts) };
        if (info.album) p.album = info.album;
        if (info.duration) p.duration = String(info.duration);
        await this.lastfmCall('track.scrobble', p, { sign: true, session: true });
        out.lastfm = { ok: true };
        this.errors.lastfm = '';
      } catch (err) {
        this.errors.lastfm = errText(err);
        out.lastfm = { ok: false, error: this.errors.lastfm };
      }
    }
    const lb = this.cfg.listenbrainz;
    if (lb.on && lb.token) {
      try {
        const body = JSON.stringify({
          listen_type: 'single',
          payload: [
            {
              listened_at: ts,
              track_metadata: {
                artist_name: info.artist,
                track_name: info.track,
                release_name: info.album || undefined,
                additional_info: { duration_ms: info.duration ? info.duration * 1000 : undefined, submission_client: 'Muonify' },
              },
            },
          ],
        });
        const res = await httpsJson(`${LB_API}/1/submit-listens`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Token ' + lb.token },
          body,
        });
        if (res.status >= 300) throw new Error((res.data && res.data.error) || 'ListenBrainz HTTP ' + res.status);
        out.listenbrainz = { ok: true };
        this.errors.listenbrainz = '';
      } catch (err) {
        this.errors.listenbrainz = errText(err);
        out.listenbrainz = { ok: false, error: this.errors.listenbrainz };
      }
    }
    return out;
  }

  async lastfmValidate() {
    const lf = this.cfg.lastfm;
    if (!lf.sessionKey) return { ok: false, error: '还没有授权' };
    try {
      const data = await this.lastfmCall('user.getInfo', {}, { sign: true, session: true });
      const name = (data.user && data.user.name) || lf.username || '';
      this.cfg.lastfm.username = name;
      this.errors.lastfm = '';
      return { ok: true, username: name };
    } catch (err) {
      this.errors.lastfm = errText(err);
      return { ok: false, error: this.errors.lastfm };
    }
  }

  async listenbrainzValidate() {
    const lb = this.cfg.listenbrainz;
    if (!lb.token) return { ok: false, error: '还没有填 User Token' };
    try {
      const res = await httpsJson(`${LB_API}/1/validate-token`, {
        method: 'GET',
        headers: { Authorization: 'Token ' + lb.token },
      });
      if (res.status === 401) throw new Error('Token 无效或已过期');
      if (res.status >= 300) throw new Error('ListenBrainz HTTP ' + res.status);
      const name = (res.data && (res.data.user_name || (res.data.valid && res.data.user_name))) || '';
      if (name) this.cfg.listenbrainz.username = name;
      this.errors.listenbrainz = '';
      return { ok: true, username: name, valid: !!(res.data && res.data.valid) };
    } catch (err) {
      this.errors.listenbrainz = errText(err);
      return { ok: false, error: this.errors.listenbrainz };
    }
  }
}

module.exports = { Scrobbler };
