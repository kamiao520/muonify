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

/* 补封面用的文本归一化：平台给的歌名/歌手标点、空格、大小写都不统一 */
function normText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\-_·／/,，.。!！?？'"“”‘’()（）[\]【】]/g, '');
}
function coreTitle(s) {
  return normText(String(s || '').replace(/[（([]【][^）)\]】]*[）)\]】]/g, ''));
}
function artistTokens(s) {
  return String(s || '')
    .split(/[\s,，、/&+]+|\bfeat\.?|\bft\.?/i)
    .map(normText)
    .filter((t) => t.length >= 2);
}
/* 3 = 完全同名，2 = 去掉括号副标题后同名，1 = 互相包含，0 = 不是同一首 */
function titleScore(a, b) {
  const na = normText(a);
  const nb = normText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 3;
  if (coreTitle(a) && coreTitle(a) === coreTitle(b)) return 2;
  if (na.length > 4 && nb.length > 4 && (na.includes(nb) || nb.includes(na))) return 1;
  return 0;
}

/* 补到的封面（含「找不到」）缓存半小时：翻列表时不会反复打接口 */
const COVER_TTL = 30 * 60 * 1000;
const coverMemo = new Map();

/* 插件不一定抛 Error：kugoumusicapi 这类库 reject 的是 { status, body } 普通对象，
   直接 String(err) 会得到「[object Object]」，界面上完全看不出发生了什么。
   这里把常见的几种形状翻译成一句人话。 */
function errText(err) {
  if (err === null || err === undefined) return '未知错误';
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message || String(err);
  if (typeof err !== 'object') return String(err);

  const body = (err.body && typeof err.body === 'object' && err.body) || {};
  const code = body.error_code || body.errcode || err.error_code || err.code || '';
  const raw = body.msg || body.errmsg || body.error || body.message || err.msg || err.message;
  let msg = '';
  if (typeof raw === 'string') msg = raw;
  else if (raw && typeof raw === 'object') msg = raw.message || raw.msg || '';
  if (typeof msg !== 'string') msg = '';

  if (msg && code) return `${msg} (${code})`;
  if (msg) return msg;
  if (err.status || body.status) return `接口返回 ${err.status || body.status}`;
  try {
    const s = JSON.stringify(err);
    return s && s !== '{}' ? s.slice(0, 200) : '未知错误';
  } catch {
    return '未知错误';
  }
}

function playReason(msg) {
  const raw = String(msg || '').trim();
  if (/下架|删除|不存在|not\s*found|404/i.test(raw)) return '已下架或不存在';
  if (/版权|地区|region|unavailable/i.test(raw)) return '当前地区无版权';
  if (/会员|vip|privilege|付费|pay/i.test(raw)) return '需要会员或付费';
  if (/timeout|timed out|超时/i.test(raw)) return '音源响应超时';
  return raw || '取流失败';
}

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
        headers: Object.assign({ 'User-Agent': 'Muonify/1.0', Accept: '*/*' }, (options && options.headers) || {}),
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
    // 首次启动要把随包音源种进用户目录，扫描前先等它落地
    this.ready = Promise.resolve();
    // 被用户在插件管理器里停用的音源：扫描照样加载，但列表/搜索/取流都不再出现
    this.disabled = new Set();
    // 宿主内置音源（如 Subsonic）：不落插件文件，扫描后重新挂回来
    this.builtins = new Map();
  }

  setDisabled(ids) {
    this.disabled = new Set((Array.isArray(ids) ? ids : []).map(String));
    return this.list();
  }

  isDisabled(id) {
    return this.disabled.has(String(id));
  }

  /** 宿主内置音源：{ id, api, meta }，loadAll 清表后会重新注册 */
  registerBuiltin(id, api, meta) {
    if (!id || !api) return;
    this.builtins.set(id, { api, meta: meta || {} });
    this.mountBuiltin(id);
  }

  unmountBuiltin(id) {
    this.builtins.delete(id);
    const s = this.sources.get(id);
    if (s && s.builtin) this.sources.delete(id);
  }

  mountBuiltin(id) {
    const b = this.builtins.get(id);
    if (!b) return;
    const api = this.adaptApi(b.api);
    this.sources.set(id, {
      id,
      name: api.name || b.meta.name || id,
      version: api.version || b.meta.version || '',
      file: '',
      builtin: true,
      brand: api.brand || b.meta.brand || null,
      hint: typeof api.hint === 'string' ? api.hint : b.meta.hint || '',
      hasLogin: !!(api.login && typeof api.login.start === 'function'),
      api,
    });
  }

  /** 所有已加载音源（含停用的），给插件管理器用 */
  rawList() {
    return Array.from(this.sources.values()).map((s) => this.describe(s, !this.disabled.has(s.id)));
  }

  describe(s, enabled) {
    return {
      id: s.id,
      name: s.name,
      version: s.version,
      file: s.file,
      native: !!s.native,
      builtin: !!s.builtin,
      brand: s.brand,
      hint: s.hint,
      hasLogin: !!s.hasLogin,
      enabled: enabled !== false,
      // 插件可选声明更新源：updateUrl 返回 { version, url, notes }
      updateUrl: typeof s.api.updateUrl === 'string' ? s.api.updateUrl : '',
      hasDiscovery: typeof s.api.getDiscovery === 'function',
      hasLiked: typeof s.api.getLikedSongs === 'function',
      hasLike: typeof s.api.likeSong === 'function',
    };
  }

  async ensureDir() {
    try {
      await fs.mkdir(this.dir, { recursive: true });
    } catch {}
  }

  async loadAll() {
    try { await this.ready; } catch {}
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
    // 文件扫描会清空表：把宿主内置音源重新挂上（Subsonic 等）
    for (const id of this.builtins.keys()) this.mountBuiltin(id);
    return this.list();
  }

  /** 指定音源 / 全部启用中的音源；停用的直接当作不存在 */
  targets(sourceId) {
    if (sourceId) {
      const s = this.sources.get(sourceId);
      return s && !this.disabled.has(s.id) ? [s] : [];
    }
    return Array.from(this.sources.values()).filter((s) => !this.disabled.has(s.id));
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

  /** accept both Muonify's shape and lx-music-desktop script shape */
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
    return Array.from(this.sources.values())
      .filter((s) => !this.disabled.has(s.id))
      .map((s) => this.describe(s, true));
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

  async loginStart(id, opts) {
    if (!this.loginAvailable(id)) throw new Error('这个音源不支持登录');
    const s = this.sources.get(id);
    return await this.withTimeout(s.api.login.start(opts), 'login.start');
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
      return { supported: true, loggedIn: false, error: errText(err) };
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

  withTimeout(promise, label, ms) {
    const limit = Number(ms) > 0 ? Number(ms) : CALL_TIMEOUT;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(label + ' timeout')), limit);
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
      // 酷狗「热门好歌精选」/ 网易每日推荐会带一行推荐语，卡片第三行用
      reason: String(s.reason || s.recommend_reason || '').trim(),
      raw: s,
    };
  }

  async search(keyword, sourceId) {
    const targets = this.targets(sourceId);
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

  /* 有些曲目平台整条不带封面（用户上传的单曲最常见），列表里就是一块空白。
     拿「歌名 + 歌手」去各音源找同一条，只认歌名对得上、歌手有交集的，
     免得给《晴天》配上一张翻唱的图。找不到也记账，别反复问。 */
  async findCover(sourceId, song) {
    if (!this.sources.size) await this.loadAll();
    const title = String((song && (song.title || song.name)) || '').trim();
    if (!title) return '';
    const artist = String((song && song.artist) || '').trim();
    const key = (sourceId || '?') + '|' + normText(title) + '|' + normText(artist);
    const hit = coverMemo.get(key);
    if (hit && Date.now() - hit.at < COVER_TTL) return hit.url;

    // 没有歌手就没法核对「是不是同一首」，宁可留占位图也不乱配
    const wantTokens = artistTokens(artist);
    if (!wantTokens.length) {
      coverMemo.set(key, { url: '', at: Date.now() });
      return '';
    }

    const query = title + ' ' + artist;
    const ids = [sourceId, ...Array.from(this.sources.keys()).filter((id) => id !== sourceId)].filter(
      (id) => id && !this.disabled.has(id)
    );
    const started = Date.now();
    let best = '';
    let bestScore = 0;

    for (const id of ids) {
      const src = this.sources.get(id);
      if (!src || typeof src.api.search !== 'function') continue;
      try {
        const out = await this.withTimeout(src.api.search(query, 1), 'search', 9000);
        const list = Array.isArray(out) ? out : (out && out.list) || [];
        for (const raw of list.slice(0, 15)) {
          const cand = this.normalizeSong(raw, id);
          if (!cand || !cand.cover) continue;
          const t = titleScore(title, cand.title);
          if (!t) continue;
          const have = new Set(artistTokens(cand.artist));
          if (!wantTokens.some((x) => have.has(x))) continue;
          const score = t * 2 + 2;
          if (score > bestScore) {
            bestScore = score;
            best = cand.cover;
          }
        }
      } catch {}
      // 名字完全对上的就不用再问别家了
      if (best && bestScore >= 8) break;
      if (Date.now() - started > 12000) break;
    }

    if (coverMemo.size > 400) coverMemo.clear();
    coverMemo.set(key, { url: best, at: Date.now() });
    return best;
  }

  async getUrl(sourceId, song, quality) {
    const src = this.sources.get(sourceId);
    if (!src || this.disabled.has(src.id) || typeof src.api.getUrl !== 'function') throw new Error('source not available');
    const opts = quality ? { quality: String(quality) } : undefined;
    let out;
    try {
      out = await this.withTimeout(src.api.getUrl(song.raw || song, opts), 'getUrl', 25000);
    } catch (err) {
      throw new Error(playReason(errText(err)));
    }
    // 插件可以只回一个字符串，也可以回 { url, quality, bitrate, format, size }
    const url = typeof out === 'string' ? out : out && (out.url || out.data);
    if (!url || typeof url !== 'string' || !/^https?:/i.test(url)) {
      throw new Error('音源没有返回可播放地址（可能已下架、无版权或暂时无资源）');
    }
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

  /** 这个音源能选的音质档位。插件没实现就返回空，界面就只显示实际码率。 */
  async qualities(sourceId) {
    if (!this.sources.size) await this.loadAll();
    const src = this.sources.get(sourceId);
    if (!src || this.disabled.has(src.id) || typeof src.api.getQualities !== 'function') return [];
    try {
      const list = await this.withTimeout(src.api.getQualities(), 'getQualities', 8000);
      return (Array.isArray(list) ? list : [])
        .filter((q) => q && q.id)
        .map((q) => ({ id: String(q.id), label: String(q.label || q.id), note: String(q.note || '') }));
    } catch {
      return [];
    }
  }

  /**
   * 取歌词。插件可以只回字符串，也可以回 { lyric, tlyric, credits }。
   * 统一归一成 { lyric, credits }，credits 是 [{ role, name }]。
   */
  async getLyric(sourceId, song) {
    const src = this.sources.get(sourceId);
    if (!src || this.disabled.has(src.id) || typeof src.api.getLyric !== 'function') return null;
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
  /* 账号信息：优先当前音源；某一家未登录/报错就跳到下一家，
     不能因为排在前面的音源没登录，就把侧栏整体显示成「未登录」。 */
  async getAccount(sourceId) {
    const targets = this.targets(sourceId);
    let firstError = '';
    for (const src of targets) {
      if (typeof src.api.getAccount !== 'function') continue;
      try {
        const info = await this.withTimeout(src.api.getAccount(), 'getAccount');
        if (info && (info.nickname || info.name || info.userid)) {
          return { sourceId: src.id, sourceName: src.name, ...info };
        }
      } catch (err) {
        if (!firstError) firstError = errText(err);
        continue;
      }
    }
    return firstError
      ? { sourceId: sourceId || undefined, sourceName: sourceId ? (this.sources.get(sourceId) || {}).name : undefined, error: firstError }
      : sourceId
        ? { sourceId, sourceName: (this.sources.get(sourceId) || {}).name, error: '未登录' }
        : null;
  }

  /** 账号歌单列表：插件可选实现，没实现就返回空 */
  async listPlaylists(sourceId) {
    const targets = this.targets(sourceId);
    const out = [];
    for (const src of targets) {
      if (typeof src.api.getPlaylists !== 'function') continue;
      let batch = [];
      try {
        const res = await this.withTimeout(src.api.getPlaylists(), 'getPlaylists');
        const list = (res && res.list) || (Array.isArray(res) ? res : []);
        for (const p of list) {
          if (!p || !p.id) continue;
          batch.push({ sourceId: src.id, sourceName: src.name, ...p });
        }
      } catch (err) {
        // 未登录会走到这里：把原因带出去，界面上要能看见
        out.push({ sourceId: src.id, sourceName: src.name, error: errText(err) });
        continue;
      }

      /* 封面统一换成「最新一首歌」的那张。平台给「我喜欢」配的是通用红心图，
         点进去却是几百首具体的歌，封面和内容对不上（跟 Folia 的做法一致）。
         上限 12 个、每个 8 秒，慢的话就留着原封面，不拖住整页。 */
      if (typeof src.api.getPlaylistCover === 'function') {
        await Promise.all(
          batch.slice(0, 12).map(async (p) => {
            try {
              const cover = await this.withTimeout(src.api.getPlaylistCover(p.id), 'getPlaylistCover', 8000);
              if (cover && typeof cover === 'string' && /^https?:/i.test(cover)) p.cover = cover;
            } catch {}
          })
        );
      }

      out.push(...batch);
    }
    return out;
  }

  /** 首页「发现」区：榜单 / 每日推荐 / 热搜，跟随当前音源 */
  async discovery(sourceId) {
    if (!this.sources.size) await this.loadAll();
    let src = sourceId ? this.sources.get(sourceId) : null;
    if (src && this.disabled.has(src.id)) src = null;
    if (!src) {
      src = this.targets(null).find((s) => s && s.api && typeof s.api.getDiscovery === 'function') || null;
    }
    if (!src || typeof src.api.getDiscovery !== 'function') {
      return { ok: false, error: '当前音源不支持在线发现' };
    }
    try {
      const res = (await this.withTimeout(src.api.getDiscovery(), 'getDiscovery', 25000)) || {};
      // 每日推荐以前是插件的原始条目，没有 sourceId，播放器认不出是在线曲目，
      // 点了会当本地文件去读。这里统一归一，首页卡片才能真的播。
      const daily = Array.isArray(res.daily)
        ? res.daily.map((s) => this.normalizeSong(s, src.id)).filter(Boolean)
        : [];
      // 热门精选和每日推荐一样是歌曲卡片，必须补 sourceId，点了才不会当本地文件；
      // 如果哪天某家用歌单形态，kind=playlists 时原样透传。
      let picks = null;
      if (res.picks && Array.isArray(res.picks.items) && res.picks.items.length) {
        const items =
          res.picks.kind === 'playlists'
            ? res.picks.items
            : res.picks.items.map((s) => this.normalizeSong(s, src.id)).filter(Boolean);
        if (items.length) picks = Object.assign({}, res.picks, { items });
      }
      return Object.assign({ ok: true, sourceId: src.id, sourceName: src.name }, res, { daily, picks });
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  }

  /* ---------------- 喜欢（平台账号里的「我喜欢」） ----------------
     没指定音源就挨个问：成功项和失败项分开回，界面按音源分段显示，
     一家没登录不该把别家的列表一起吃掉。 */
  async likedSongs(sourceId, page) {
    if (!this.sources.size) await this.loadAll();
    const targets = this.targets(sourceId);
    const out = [];
    for (const src of targets) {
      if (typeof src.api.getLikedSongs !== 'function') continue;
      try {
        // 汽水这类要先按 id 逐首取详情，比普通列表慢得多，给足时间
        const res = await this.withTimeout(src.api.getLikedSongs(page || 1), 'getLikedSongs', 40000);
        const list = Array.isArray(res) ? res : (res && res.list) || [];
        const songs = list.map((s) => this.normalizeSong(s, src.id)).filter(Boolean);
        for (const s of songs) s.liked = true;
        out.push({
          sourceId: src.id,
          sourceName: src.name,
          list: songs,
          total: Number(res && res.total) || songs.length,
          hasMore: !!(res && res.hasMore),
        });
      } catch (err) {
        out.push({
          sourceId: src.id,
          sourceName: src.name,
          list: [],
          total: 0,
          hasMore: false,
          error: errText(err),
        });
      }
    }
    return out;
  }

  async likeSong(sourceId, song, liked) {
    if (!this.sources.size) await this.loadAll();
    const src = this.sources.get(sourceId);
    if (!src || this.disabled.has(src.id)) throw new Error('音源不存在');
    if (typeof src.api.likeSong !== 'function') throw new Error('这个音源不支持同步喜欢');
    const res = await this.withTimeout(src.api.likeSong((song && song.raw) || song, !!liked), 'likeSong', 25000);
    return { liked: res && typeof res.liked === 'boolean' ? res.liked : !!liked };
  }

  /** 只要 id：界面上要判断「这首是不是已经喜欢了」。
      插件实现了 getLikedIds 就用它，否则退回翻 getLikedSongs（最多 5 页），翻不完就不猜。 */
  async likedIds(sourceId) {
    if (!this.sources.size) await this.loadAll();
    const src = this.sources.get(sourceId);
    if (!src || this.disabled.has(src.id)) throw new Error('音源不存在');
    const ids = [];

    if (typeof src.api.getLikedIds === 'function') {
      const res = await this.withTimeout(src.api.getLikedIds(), 'getLikedIds', 40000);
      const raw = (res && (res.ids || res.list)) || (Array.isArray(res) ? res : []);
      for (const x of raw) {
        const id = String((x && (x.id || x.mid || x.hash)) || x || '');
        if (id) ids.push(id);
      }
      return { sourceId: src.id, ids };
    }

    if (typeof src.api.getLikedSongs === 'function') {
      for (let page = 1; page <= 5; page++) {
        const res = await this.withTimeout(src.api.getLikedSongs(page), 'getLikedSongs', 40000);
        const list = Array.isArray(res) ? res : (res && res.list) || [];
        for (const s of list) {
          const song = this.normalizeSong(s, src.id);
          if (song) ids.push(song.id);
        }
        if (!list.length || !(res && res.hasMore)) break;
      }
      return { sourceId: src.id, ids };
    }

    throw new Error('这个音源不支持读取喜欢列表');
  }

  async getPlaylistTracks(sourceId, listId, page) {
    const src = this.sources.get(sourceId);
    if (!src || this.disabled.has(src.id)) throw new Error('音源不存在');

    /* 榜单被当成虚拟歌单：id 形如 rank:<rankid>，界面直接复用歌单详情页 */
    const rawId = String(listId || '');
    if (rawId.startsWith('rank:')) {
      if (typeof src.api.getRankTracks !== 'function') throw new Error('这个音源不支持榜单');
      const res = await this.withTimeout(src.api.getRankTracks(rawId.slice(5), page), 'getRankTracks');
      const list = Array.isArray(res) ? res : (res && res.list) || [];
      return list.map((s) => this.normalizeSong(s, src.id)).filter(Boolean);
    }

    if (typeof src.api.getPlaylistTracks !== 'function') throw new Error('source 不支持歌单');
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
    const headers = { 'User-Agent': 'Muonify/1.0', Accept: '*/*' };
    if (rangeHeader) headers.Range = rangeHeader;
    const req = mod.get(u, { headers, timeout: 15000 }, (res) => {
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

module.exports = { SourceHost, proxyRemote, errText };
