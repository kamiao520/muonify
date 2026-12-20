'use strict';

/* ============================================================
   subsonic.js — Subsonic / Navidrome 内置音源
   配置存在 <userData>/server-config.json，不写进插件目录。
   走标准 Subsonic REST：search3 / getPlaylists / getPlaylist /
   getAlbum / getAlbumList2 / stream / getCoverArt。
   ============================================================ */

const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const CLIENT = 'Muonify';
const API_VERSION = '1.16.1';

function requestJson(url) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('服务器地址无效'));
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('只支持 http/https'));
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(
      u,
      { headers: { 'User-Agent': 'Muonify/1.0', Accept: 'application/json' }, timeout: 12000 },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > 8 * 1024 * 1024) {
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
    req.on('timeout', () => req.destroy(new Error('连接服务器超时')));
    req.on('error', reject);
  });
}

function normalizeBase(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s.replace(/\/+$/, '');
}

function authQuery(cfg) {
  const salt = crypto.randomBytes(6).toString('hex');
  const token = crypto.createHash('md5').update(cfg.password + salt, 'utf8').digest('hex');
  return `u=${encodeURIComponent(cfg.username)}&t=${token}&s=${salt}&v=${API_VERSION}&c=${CLIENT}&f=json`;
}

function songOf(s, cfg) {
  if (!s || !s.id) return null;
  const cover = s.coverArt ? `${cfg.base}/rest/getCoverArt?${authQuery(cfg)}&id=${encodeURIComponent(s.coverArt)}&size=320` : '';
  return {
    id: String(s.id),
    title: String(s.title || s.name || ''),
    artist: String(s.artist || ''),
    album: String(s.album || ''),
    duration: Math.max(0, Math.round(Number(s.duration) || 0)),
    cover,
    raw: s,
  };
}

/** 返回给 SourceHost 的普通对象（不能是 class 实例：宿主会浅拷贝方法） */
function createSubsonicApi(input) {
  const cfg = {
    base: normalizeBase(input.url),
    username: String(input.username || ''),
    password: String(input.password || ''),
    name: String(input.name || 'Subsonic'),
  };
  const apiRoot = () => `${cfg.base}/rest`;

  async function call(endpoint, params) {
    const extra = Object.keys(params || {})
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
      .join('&');
    const url = `${apiRoot()}/${endpoint}?${authQuery(cfg)}${extra ? '&' + extra : ''}`;
    const res = await requestJson(url);
    const sub = res.data && res.data['subsonic-response'];
    if (!sub) throw new Error('服务器没有返回 Subsonic 响应（HTTP ' + res.status + '）');
    if (sub.status === 'failed') {
      const err = sub.error || {};
      throw new Error(err.message || 'Subsonic 返回错误 ' + (err.code || ''));
    }
    return sub;
  }

  const api = {
    name: cfg.name || 'Subsonic',
    version: '',
    brand: { letter: 'S', color: '#4a90d9' },
    hint: cfg.base,

    async ping() {
      const sub = await call('ping');
      return { ok: sub.status === 'ok', version: sub.version || '' };
    },

    async getQualities() {
      return [
        { id: 'original', label: '原声', note: '服务器原始文件' },
        { id: '320', label: '320 kbps', note: '转码' },
        { id: '192', label: '192 kbps', note: '转码' },
        { id: '128', label: '128 kbps', note: '省流量' },
      ];
    },

    async getUrl(song, opts) {
      const id = (song && (song.id || (song.raw && song.raw.id))) || '';
      if (!id) throw new Error('缺少歌曲 id');
      const q = opts && opts.quality;
      const bit = q && /^\d+$/.test(String(q)) ? `&maxBitRate=${q}` : '';
      return {
        url: `${apiRoot()}/stream?${authQuery(cfg)}&id=${encodeURIComponent(id)}${bit}`,
        quality: q && q !== 'original' ? q + ' kbps' : '原声',
        format: '',
      };
    },

    async search(keyword, page) {
      const sub = await call('search3', {
        query: String(keyword || ''),
        songCount: 40,
        songOffset: Math.max(0, ((Number(page) || 1) - 1) * 40),
        artistCount: 0,
        albumCount: 0,
      });
      const rawList = sub.searchResult3 && sub.searchResult3.song;
      const list = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
      return { list: list.map((s) => songOf(s, cfg)).filter(Boolean) };
    },

    async getPlaylists() {
      const sub = await call('getPlaylists');
      const rawList = sub.playlists && sub.playlists.playlist;
      const list = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
      return {
        list: list.map((p) => ({
          id: String(p.id),
          name: String(p.name || '未命名歌单'),
          cover: '',
          count: Number(p.songCount) || 0,
        })),
      };
    },

    async getPlaylistTracks(listId, page) {
      const id = String(listId || '');
      if (id.startsWith('album:')) {
        const sub = await call('getAlbum', { id: id.slice(6) });
        const raw = sub.album && sub.album.song;
        const songs = Array.isArray(raw) ? raw : raw ? [raw] : [];
        return songs.map((s) => songOf(s, cfg)).filter(Boolean);
      }
      const sub = await call('getPlaylist', { id });
      const raw = sub.playlist && sub.playlist.entry;
      const songs = Array.isArray(raw) ? raw : raw ? [raw] : [];
      return songs.map((s) => songOf(s, cfg)).filter(Boolean);
    },

    async getDiscovery() {
      const sub = await call('getAlbumList2', { type: 'newest', size: 12 });
      const rawList = sub.albumList2 && sub.albumList2.album;
      const albums = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
      const items = albums.map((a) => ({
        id: 'album:' + a.id,
        name: String(a.name || ''),
        cover: a.coverArt
          ? `${cfg.base}/rest/getCoverArt?${authQuery(cfg)}&id=${encodeURIComponent(a.coverArt)}&size=320`
          : '',
        note: String(a.artist || ''),
      }));
      return {
        daily: [],
        picks: items.length ? { title: '最近添加', kind: 'playlists', items } : null,
      };
    },

    async getAccount() {
      return { nickname: cfg.username, userId: cfg.username };
    },
  };

  return api;
}

function configPath(userData) {
  return path.join(userData, 'server-config.json');
}

async function loadServerConfig(userData) {
  try {
    const data = JSON.parse(await fs.readFile(configPath(userData), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

async function saveServerConfig(userData, data) {
  const target = configPath(userData);
  const tmp = target + '.tmp';
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(data || {}, null, 2), 'utf8');
  await fs.rename(tmp, target);
}

async function testSubsonic(input) {
  const api = createSubsonicApi(input);
  const r = await api.ping();
  return r;
}

module.exports = { createSubsonicApi, loadServerConfig, saveServerConfig, testSubsonic, normalizeBase };
