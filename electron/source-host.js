'use strict';

/* ============================================================
   source-host.js — user-supplied streaming source plugins
   Scripts live in <userData>/sources/*.js and run inside a vm
   sandbox with a restricted HTTP helper.

   Expected module shape:
     module.exports = {
       name: 'My Source',            // display name
       async search(keyword, page) { return { list: [song...] } },
       async getUrl(song)          { return 'https://…/audio.mp3' }
     }
   song: { id, title, artist, album, duration, cover }
   ============================================================ */

const vm = require('node:vm');
const fs = require('node:fs/promises');
const fssync = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');

const CALL_TIMEOUT = 12000;
const MAX_BODY = 6 * 1024 * 1024;

function requestText(url, options, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('too many redirects'));
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('invalid url'));
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('unsupported protocol'));
    const mod = u.protocol === 'https:' ? https : http;
    const opts = Object.assign(
      {
        method: 'GET',
        headers: Object.assign({ 'User-Agent': 'Muonium/1.0', Accept: '*/*' }, (options && options.headers) || {}),
        timeout: 10000,
      },
      u.protocol === 'https:' ? {} : {}
    );
    const req = mod.request(u, opts, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        resolve(requestText(new URL(res.headers.location, u).toString(), options, redirects + 1));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          req.destroy(new Error('response too large'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, headers: res.headers, body, json: () => JSON.parse(body) });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (options && options.body) req.write(options.body);
    req.end();
  });
}

/** "03:20" | 200 | "200" -> seconds */
function toSeconds(v) {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v === 'string') {
    const m = /^(\d{1,3}):(\d{1,2})$/.exec(v.trim());
    if (m) return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
    const n = Number(v);
    return isFinite(n) ? n : 0;
  }
  return 0;
}

class SourceHost {
  constructor(dir) {
    this.dir = dir;
    this.sources = new Map(); // id -> { id, name, version, api, file }
  }

  async ensureDir() {
    try {
      await fs.mkdir(this.dir, { recursive: true });
    } catch {}
  }

  async loadAll() {
    await this.ensureDir();
    this.sources.clear();
    let files = [];
    try {
      files = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    for (const f of files) {
      // *.native.cjs runs as a real Node module (full require access) — it is NOT
      // sandboxed, so the file name is an explicit opt-in the user makes by hand.
      const isNative = /\.native\.c?js$/.test(f);
      if (!isNative && !f.endsWith('.js')) continue;
      const full = path.join(this.dir, f);
      try {
        const stat = await fs.stat(full);
        if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
        const api = isNative ? this.loadNative(full, f) : this.instantiate(await fs.readFile(full, 'utf8'), f);
        if (!api) continue;
        const id = isNative ? f.replace(/\.native\.c?js$/, '') : path.basename(f, '.js');
        this.sources.set(id, {
          id,
          name: api.name || id,
          version: api.version || '',
          file: f,
          native: isNative,
          // 面板要显示的东西：品牌字母/配色由插件声明，缺省按 id 首字母生成
          brand: api.brand && typeof api.brand === 'object' ? api.brand : null,
          hint: typeof api.hint === 'string' ? api.hint : '',
          hasLogin: !!(api.login && typeof api.login.start === 'function'),
          api,
        });
      } catch (err) {
        console.error('[source] load failed', f, err && err.message);
      }
    }
    return this.list();
  }

  /**
   * Load a plugin as a real Node module so it can `require()` npm packages that
   * the user installed into <userData>/sources/node_modules.
   *
   * This runs with full main-process privileges (fs, net, child_process). It is
   * deliberately a separate file extension — *.native.cjs — so opting out of the
   * sandbox is something the user does on purpose, per script.
   */
  loadNative(fullPath, filename) {
    let resolved = fullPath;
    try {
      resolved = require.resolve(fullPath);
    } catch {}
    // drop the cached copy so "rescan" picks up edits without restarting the app
    delete require.cache[resolved];
    let exp;
    try {
      exp = require(fullPath);
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      if (/Cannot find module/.test(message)) {
        throw new Error(`原生音源 ${filename} 缺少依赖：${message}（在音源目录执行 npm install 后重新扫描）`);
      }
      throw err;
    }
    const api = exp && exp.default ? exp.default : exp;
    if (!api || typeof api !== 'object') return null;
    return this.adaptApi(api);
  }

  instantiate(code, filename) {
    const crypto = require('node:crypto');
    const lxGlobals = {
      // lx-music-desktop script runtime surface (the subset plugins actually use)
      env: 'desktop',
      version: '2.0.0',
      EVENT_NAMES: {
        request: 'request',
        inited: 'inited',
        updateAlert: 'updateAlert',
      },
      request: (url, options, callback) => {
        const opts = typeof options === 'function' ? {} : options || {};
        const cb = typeof options === 'function' ? options : callback;
        const p = requestText(url, opts).then((res) => ({
          statusCode: res.status,
          status: res.status,
          headers: res.headers,
          body: res.body,
        }));
        if (typeof cb === 'function') {
          p.then((res) => cb(null, res), (err) => cb(err, null));
          return undefined;
        }
        return p;
      },
      utils: {
        crypto: {
          md5: (s) => crypto.createHash('md5').update(String(s)).digest('hex'),
          sha1: (s) => crypto.createHash('sha1').update(String(s)).digest('hex'),
          sha256: (s) => crypto.createHash('sha256').update(String(s)).digest('hex'),
          aesEncrypt: (buf, mode, key, iv) => {
            const algo = 'aes-' + (mode || '128') + '-cbc';
            const c = crypto.createCipheriv(algo, Buffer.from(key), iv ? Buffer.from(iv) : Buffer.alloc(16));
            return Buffer.concat([c.update(Buffer.from(buf)), c.final()]);
          },
          rsaEncrypt: (buf, key) => crypto.publicEncrypt(key, Buffer.from(buf)),
          randomBytes: (n) => crypto.randomBytes(n),
        },
        buffer: {
          from: (...a) => Buffer.from(...a),
          bufToString: (buf, format) => Buffer.from(buf).toString(format || 'utf8'),
          readAsText: (buf) => Buffer.from(buf).toString('utf8'),
        },
      },
    };

    const sandbox = {
      console: {
        log: (...a) => console.log('[source:' + filename + ']', ...a),
        warn: (...a) => console.warn('[source:' + filename + ']', ...a),
        error: (...a) => console.error('[source:' + filename + ']', ...a),
      },
      module: { exports: {} },
      exports: {},
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      Promise,
      JSON,
      Math,
      Date,
      URL,
      URLSearchParams,
      Buffer,
      encodeURIComponent,
      decodeURIComponent,
      TextDecoder,
      TextEncoder,
      atob: (s) => Buffer.from(s, 'base64').toString('binary'),
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
      // lx-music script runtime
      lx: lxGlobals,
      // generic helpers
      request: async (url, options) => {
        const res = await requestText(url, options);
        return res;
      },
      fetchJson: async (url, options) => {
        const res = await requestText(url, options);
        try {
          return JSON.parse(res.body);
        } catch {
          return null;
        }
      },
    };
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);
    try {
      vm.runInContext(code, ctx, { filename, timeout: 4000 });
    } catch (err) {
      console.error('[source] eval failed', filename, err && err.message);
      return null;
    }
    const exp = sandbox.module.exports;
    const api = exp && exp.default ? exp.default : exp;
    if (!api || typeof api !== 'object') return null;
    return this.adaptApi(api);
  }

  /** accept both Muonium's shape and lx-music-desktop script shape */
  adaptApi(api) {
    const adapted = Object.assign({}, api);

    if (typeof adapted.getUrl !== 'function' && typeof api.musicUrl === 'function') {
      adapted.getUrl = async (song) => {
        const musicInfo = (song && song.raw) || song;
        const out = await api.musicUrl({ musicInfo, quality: '320k' });
        const url = typeof out === 'string' ? out : out && (out.url || out.data);
        if (!url) throw new Error((out && (out.msg || out.error)) || 'musicUrl 没有返回地址');
        return url;
      };
    }

    if (typeof adapted.getLyric !== 'function' && typeof api.lyric === 'function') {
      adapted.getLyric = async (song) => {
        const musicInfo = (song && song.raw) || song;
        const out = await api.lyric({ musicInfo });
        if (!out) return null;
        if (typeof out === 'string') return out;
        return out.lxlyric || out.lyric || out.tlyric || null;
      };
    }

    if (typeof adapted.search !== 'function' && typeof api.search === 'function') {
      adapted.search = api.search.bind(api);
    }

    return adapted;
  }

  list() {
    return Array.from(this.sources.values()).map((s) => ({
      id: s.id,
      name: s.name,
      version: s.version,
      file: s.file,
      native: !!s.native,
      brand: s.brand,
      hint: s.hint,
      hasLogin: !!s.hasLogin,
    }));
  }

  /* ---------------- 登录 ----------------
     插件可选暴露：
       login: {
         start():  { qr?: dataURL, key, hint?, expiresIn? }
         poll(key):{ state: 'pending'|'scanned'|'expired'|'done'|'error', account?, error? }
         cancel?(key)
         logout?()
         status?():{ loggedIn, nickname?, userId?, vip? }
       }
     全程在主进程里跑，凭据只落在插件自己的本地文件，宿主不留副本。 */
  loginAvailable(id) {
    const s = this.sources.get(id);
    return !!(s && s.api && s.api.login && typeof s.api.login.start === 'function');
  }

  async loginStart(id) {
    if (!this.loginAvailable(id)) throw new Error('这个音源不支持登录');
    const s = this.sources.get(id);
    return await this.withTimeout(s.api.login.start(), 'login.start');
  }

  async loginPoll(id, key) {
    if (!this.loginAvailable(id)) throw new Error('这个音源不支持登录');
    const s = this.sources.get(id);
    if (typeof s.api.login.poll !== 'function') throw new Error('插件没有实现轮询');
    return await this.withTimeout(s.api.login.poll(key), 'login.poll');
  }

  async loginCancel(id, key) {
    const s = this.sources.get(id);
    if (s && s.api.login && typeof s.api.login.cancel === 'function') {
      try {
        await s.api.login.cancel(key);
      } catch {}
    }
    return { ok: true };
  }

  async loginStatus(id) {
    const s = this.sources.get(id);
    if (!s) return null;
    if (!s.api.login || typeof s.api.login.status !== 'function') {
      return { supported: false, loggedIn: false };
    }
    try {
      const st = await this.withTimeout(s.api.login.status(), 'login.status');
      return Object.assign({ supported: true }, st || {});
    } catch (err) {
      return { supported: true, loggedIn: false, error: String((err && err.message) || err) };
    }
  }

  async logout(id) {
    const s = this.sources.get(id);
    if (!s || !s.api.login || typeof s.api.login.logout !== 'function') {
      return { ok: false, error: '这个音源不支持退出登录' };
    }
    await this.withTimeout(s.api.login.logout(), 'login.logout');
    return { ok: true };
  }

  /* ---------------- 双语歌词合并 ----------------
     播放器把「同一时间戳的第二行」当翻译，所以只要把译文行插到对应原文行
     后面即可。译文时间戳和原文差几十毫秒的情况很常见，允许 120ms 容差。 */
  static mergeTranslation(mainLrc, transLrc) {
    const TOL = 0.12;
    const TIME = /^\s*\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/;

    const parse = (text) => {
      const map = new Map();
      for (const line of String(text || '').split(/\r?\n/)) {
        const m = TIME.exec(line);
        if (!m) continue;
        const fracRaw = m[2].replace(':', '.');
        const [secStr, fracStr = '0'] = fracRaw.split('.');
        const sec = Number(m[1]) * 60 + Number(secStr);
        const frac = Number((fracStr + '00').slice(0, 3)) / 1000;
        const body = line.slice(m[0].length).replace(/<[^>]*>/g, '').trim();
        if (!body) continue;
        const t = sec + frac;
        if (!map.has(t)) map.set(t, body);
      }
      return map;
    };

    const main = parse(mainLrc);
    const trans = parse(transLrc);
    if (!main.size || !trans.size) return mainLrc;

    const transTimes = Array.from(trans.keys()).sort((a, b) => a - b);
    const used = new Set();
    const findNear = (t) => {
      // transTimes 有序，找最近的一条；命中后标记为已用
      let best = null;
      for (const tt of transTimes) {
        if (used.has(tt)) continue;
        if (Math.abs(tt - t) <= TOL) {
          best = tt;
          break;
        }
        if (tt > t + TOL) break;
      }
      if (best == null) return '';
      used.add(best);
      return trans.get(best);
    };

    const stamp = (t) => {
      const mm = Math.floor(t / 60);
      const ss = (t % 60).toFixed(2).padStart(5, '0');
      return `[${String(mm).padStart(2, '0')}:${ss}]`;
    };

    const out = [];
    for (const line of String(mainLrc).split(/\r?\n/)) {
      out.push(line);
      const m = TIME.exec(line);
      if (!m) continue;
      const fracRaw = m[2].replace(':', '.');
      const [secStr, fracStr = '0'] = fracRaw.split('.');
      const t = Number(m[1]) * 60 + Number(secStr) + Number((fracStr + '00').slice(0, 3)) / 1000;
      const tr = findNear(t);
      if (tr) out.push(stamp(t) + tr);
    }
    return out.join('\n');
  }

  withTimeout(promise, label) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(label + ' timeout')), CALL_TIMEOUT);
      Promise.resolve(promise).then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        }
      );
    });
  }

  normalizeSong(s, sourceId) {
    if (!s || typeof s !== 'object') return null;
    const title = String(s.title || s.name || s.songname || '').trim();
    if (!title) return null;
    return {
      sourceId,
      id: String(s.id || s.songmid || s.hash || title),
      title,
      artist: String(s.artist || s.singer || s.artists || '').trim(),
      album: String(s.album || s.albumName || '').trim(),
      duration: toSeconds(s.duration || s.interval),
      cover: typeof s.cover === 'string' ? s.cover : s.img || s.picUrl || '',
      raw: s,
    };
  }

  async search(keyword, sourceId) {
    const targets = sourceId ? [this.sources.get(sourceId)].filter(Boolean) : Array.from(this.sources.values());
    const results = [];
    for (const src of targets) {
      if (typeof src.api.search !== 'function') continue;
      try {
        const out = await this.withTimeout(src.api.search(keyword, 1), 'search');
        const list = Array.isArray(out) ? out : (out && out.list) || [];
        for (const raw of list.slice(0, 40)) {
          const song = this.normalizeSong(raw, src.id);
          if (song) results.push(song);
        }
      } catch (err) {
        console.warn('[source] search failed', src.id, err && err.message);
      }
    }
    return results;
  }

  async getUrl(sourceId, song) {
    const src = this.sources.get(sourceId);
    if (!src || typeof src.api.getUrl !== 'function') throw new Error('source not available');
    const out = await this.withTimeout(src.api.getUrl(song.raw || song), 'getUrl');
    // 插件可以只回一个字符串，也可以回 { url, quality, bitrate, format, size }
    const url = typeof out === 'string' ? out : out && (out.url || out.data);
    if (!url || typeof url !== 'string' || !/^https?:/i.test(url)) throw new Error('source returned no playable url');
    if (typeof out === 'string') return { url };
    return {
      url,
      quality: typeof out.quality === 'string' ? out.quality : '',
      bitrate: Number(out.bitrate) || 0,
      format: typeof out.format === 'string' ? out.format : '',
      size: Number(out.size) || 0,
      trial: !!out.trial,
    };
  }

  /**
   * 取歌词。插件可以只回字符串，也可以回 { lyric, tlyric, credits }。
   * 统一归一成 { lyric, credits }，credits 是 [{ role, name }]。
   */
  async getLyric(sourceId, song) {
    const src = this.sources.get(sourceId);
    if (!src || typeof src.api.getLyric !== 'function') return null;
    try {
      const out = await this.withTimeout(src.api.getLyric(song.raw || song), 'getLyric');
      if (!out) return null;
      if (typeof out === 'string') return { lyric: out, credits: [], language: '' };

      const lyric = out.lyric || out.lrc || out.klyric || '';
      const trans = out.tlyric || out.translation || out.trans || '';
      const language = typeof out.language === 'string' ? out.language : '';
      const credits = Array.isArray(out.credits)
        ? out.credits
            .filter((c) => c && c.role && c.name)
            .map((c) => ({ role: String(c.role), name: String(c.name) }))
        : [];

      if (lyric && trans) {
        const merged = SourceHost.mergeTranslation(lyric, trans);
        if (merged) return { lyric: merged, credits, language };
      }
      return lyric ? { lyric, credits, language } : null;
    } catch {
      return null;
    }
  }

  /** 账号信息：插件可选实现 */
  async getAccount(sourceId) {
    const targets = sourceId ? [this.sources.get(sourceId)].filter(Boolean) : Array.from(this.sources.values());
    for (const src of targets) {
      if (typeof src.api.getAccount !== 'function') continue;
      try {
        const info = await this.withTimeout(src.api.getAccount(), 'getAccount');
        if (info) return { sourceId: src.id, ...info };
      } catch (err) {
        return { sourceId: src.id, error: (err && err.message) || String(err) };
      }
    }
    return null;
  }

  /** 账号歌单列表：插件可选实现，没实现就返回空 */
  async listPlaylists(sourceId) {
    const targets = sourceId ? [this.sources.get(sourceId)].filter(Boolean) : Array.from(this.sources.values());
    const out = [];
    for (const src of targets) {
      if (typeof src.api.getPlaylists !== 'function') continue;
      try {
        const res = await this.withTimeout(src.api.getPlaylists(), 'getPlaylists');
        const list = (res && res.list) || (Array.isArray(res) ? res : []);
        for (const p of list) {
          if (!p || !p.id) continue;
          out.push({ sourceId: src.id, sourceName: src.name, ...p });
        }
      } catch (err) {
        // 未登录会走到这里：把原因带出去，界面上要能看见
        out.push({ sourceId: src.id, sourceName: src.name, error: (err && err.message) || String(err) });
      }
    }
    return out;
  }

  async getPlaylistTracks(sourceId, listId, page) {
    const src = this.sources.get(sourceId);
    if (!src || typeof src.api.getPlaylistTracks !== 'function') throw new Error('source 不支持歌单');
    const res = await this.withTimeout(src.api.getPlaylistTracks(listId, page), 'getPlaylistTracks');
    const list = Array.isArray(res) ? res : (res && res.list) || [];
    return list.map((s) => this.normalizeSong(s, src.id)).filter(Boolean);
  }
}

/** stream a remote audio url through the local media protocol (keeps Web Audio same-origin) */
function proxyRemote(targetUrl, rangeHeader) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(targetUrl);
    } catch {
      return reject(new Error('bad url'));
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('bad protocol'));
    const mod = u.protocol === 'https:' ? https : http;
    const headers = { 'User-Agent': 'Muonium/1.0', Accept: '*/*' };
    if (rangeHeader) headers.Range = rangeHeader;
    const req = mod.get(u, { headers, timeout: 15000 }, (res) => {
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

module.exports = { SourceHost, proxyRemote };
