/* ============================================================
   media-cache.js —— 在线歌曲的本地缓存

   以前 media://remote 只是把上游流转给渲染层，播完就没了，
   同一首歌听第二遍还要重新下载。

   做法：播放时照常走代理，另外在后台（延迟几秒、确认没跳歌）
   单独下一次整首，下完落到 userData/media-cache。
   下次再播同一首就直接读本地，秒开，断网也能听。
   - 上限 2GB，超了按「最久没听」淘汰
   - 文件名是 url 的 sha1，不会暴露平台地址
   ============================================================ */
'use strict';

const fsp = require('node:fs/promises');
const fssync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');

const LIMIT = 2 * 1024 * 1024 * 1024; // 2GB
const MAX_ONE = 200 * 1024 * 1024; // 单首上限 200MB
const UA = 'Muonify/1.0';

const EXT_BY_TYPE = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/wav': 'wav',
  'video/mp4': 'mp4',
};

let root = '';
let ready = false;
let index = new Map(); // key -> { size, type, at, track }
let totalBytes = 0;
let saveTimer = 0;
let hits = 0; // 命中次数：只给测试和排查用，界面不展示
const inflight = new Map(); // key -> { req, ws }

function keyOf(url) {
  return crypto.createHash('sha1').update(String(url)).digest('hex');
}

function extOf(type, url) {
  const t = String(type || '').split(';')[0].trim().toLowerCase();
  if (EXT_BY_TYPE[t]) return EXT_BY_TYPE[t];
  const m = /\.(mp3|m4a|flac|aac|ogg|opus|wav|mp4)(?:\?|$)/i.exec(String(url));
  return m ? m[1].toLowerCase() : 'bin';
}

function indexPath() {
  return path.join(root, 'index.json');
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    writeIndex().catch(() => {});
  }, 1200);
}

async function writeIndex() {
  const obj = {};
  for (const [k, v] of index) obj[k] = v;
  try {
    await fsp.mkdir(root, { recursive: true });
    await fsp.writeFile(indexPath(), JSON.stringify({ version: 1, entries: obj }), 'utf8');
  } catch {}
}

/** 启动时加载索引；索引里查不到的文件视为残留，直接删掉 */
async function init(dir) {
  root = dir;
  try {
    await fsp.mkdir(root, { recursive: true });
  } catch {}
  let entries = {};
  try {
    const raw = JSON.parse(await fsp.readFile(indexPath(), 'utf8'));
    entries = (raw && raw.entries) || {};
  } catch {}

  index = new Map();
  totalBytes = 0;
  for (const [key, v] of Object.entries(entries)) {
    if (!v || !v.size) continue;
    const file = path.join(root, key + '.' + (v.type || 'bin'));
    try {
      const st = await fsp.stat(file);
      if (st.size !== Number(v.size)) continue;
      index.set(key, {
        size: st.size,
        type: v.type || 'bin',
        at: Number(v.at) || 0,
        track: typeof v.track === 'string' ? v.track : '',
        meta: v.meta && typeof v.meta === 'object' ? v.meta : null,
      });
      totalBytes += st.size;
    } catch {}
  }

  // 没有索引记录的文件、上次没下完的 .part 都清掉
  try {
    for (const name of await fsp.readdir(root)) {
      if (name === 'index.json') continue;
      const base = name.replace(/\.[a-z0-9]+$/i, '');
      if (index.has(base) && !name.endsWith('.part')) continue;
      await fsp.rm(path.join(root, name), { force: true, recursive: true }).catch(() => {});
    }
  } catch {}

  ready = true;
  spawnPrune();
}

/** 命中返回本地文件信息，未命中返回 null */
function lookup(url) {
  if (!ready) return null;
  const key = keyOf(url);
  const hit = index.get(key);
  if (!hit) return null;
  const file = path.join(root, key + '.' + hit.type);
  try {
    const st = fssync.statSync(file);
    if (st.size !== hit.size) {
      index.delete(key);
      totalBytes -= hit.size;
      return null;
    }
  } catch {
    index.delete(key);
    totalBytes -= hit.size;
    return null;
  }
  // 只有真正播到了才算「最近用过」，这里不改 at，避免拖动进度条刷爆 LRU
  hits += 1;
  return { key, file, size: hit.size, type: hit.type };
}

/** 老缓存（升级前落的）没有 track 键：播到它时顺手补上，下次切歌就能直接命中 */
function bindTrack(key, trackKey) {
  if (!key || !trackKey) return;
  const hit = index.get(key);
  if (!hit || hit.track) return;
  hit.track = trackKey;
  scheduleSave();
}

/** 按缓存 key 取文件（media://cached 用） */
function fileFor(key) {
  if (!ready) return null;
  const hit = index.get(key);
  if (!hit) return null;
  const file = path.join(root, key + '.' + hit.type);
  try {
    const st = fssync.statSync(file);
    if (st.size !== hit.size) {
      index.delete(key);
      totalBytes -= hit.size;
      return null;
    }
    return { key, file, size: hit.size, type: hit.type };
  } catch {
    index.delete(key);
    totalBytes -= hit.size;
    return null;
  }
}

/**
 * 按「音源 + 曲目 + 音质」查缓存。
 * 平台每次取流都会换一条带 token 的地址，url 哈希对不上，
 * 所以再存一份稳定的 track key，下次切歌先查这里，能直接播本地。
 */
function lookupTrack(trackKey) {
  if (!ready || !trackKey) return null;
  for (const [key, v] of index) {
    if (v.track !== trackKey) continue;
    const hit = fileFor(key);
    if (!hit) continue;
    v.at = Date.now();
    scheduleSave();
    hits += 1;
    return hit;
  }
  return null;
}

function touch(url) {
  const key = keyOf(url);
  const hit = index.get(key);
  if (!hit) return;
  hit.at = Date.now();
  scheduleSave();
}

/** 按缓存 key 标记最近使用（media://cached 播放时用） */
function touchKey(key) {
  const hit = index.get(key);
  if (!hit) return;
  hit.at = Date.now();
  scheduleSave();
}

function cancel(key) {
  const e = inflight.get(key);
  if (!e) return;
  try {
    e.req.destroy();
  } catch {}
  try {
    if (e.ws) e.ws.destroy();
  } catch {}
  inflight.delete(key);
  fsp.rm(path.join(root, key + '.part'), { force: true }).catch(() => {});
}

function cancelAll() {
  for (const key of Array.from(inflight.keys())) cancel(key);
}

/**
 * 后台把整首下下来。已经有缓存、正在下、拿不到长度、太大都直接放弃。
 * 播放不受影响：这是另一条连接，和 media:// 的流互不干扰。
 */
function prefetch(url, contentType, trackKey, meta, onProgress) {
  if (!ready) return Promise.resolve(false);
  const key = keyOf(url);
  if (index.has(key) || inflight.has(key)) return Promise.resolve(false);

  let first;
  try {
    first = new URL(String(url));
  } catch {
    return Promise.resolve(false);
  }
  if (first.protocol !== 'http:' && first.protocol !== 'https:') return Promise.resolve(false);

  const ext = extOf(contentType, url);
  const finalFile = path.join(root, key + '.' + ext);
  const partFile = path.join(root, key + '.part');

  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      inflight.delete(key);
      resolve(ok);
    };
    const fail = (ws) => {
      try {
        if (ws) ws.destroy();
      } catch {}
      fsp.rm(partFile, { force: true }).catch(() => {});
      done(false);
    };

    const go = (target, hops) => {
      const mod = target.protocol === 'https:' ? https : http;
      const req = mod.get(target, { headers: { 'User-Agent': UA, Accept: '*/*' }, timeout: 20000 }, (res) => {
        // 平台偶尔 302 到 CDN
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops > 0) {
          res.resume();
          try {
            return go(new URL(res.headers.location, target), hops - 1);
          } catch {
            return fail(null);
          }
        }
        if (res.statusCode !== 200) {
          res.resume();
          return fail(null);
        }
        const size = Number(res.headers['content-length']) || 0;
        if (!size || size > MAX_ONE) {
          res.resume();
          return fail(null);
        }

        let ws;
        try {
          ws = fssync.createWriteStream(partFile);
        } catch {
          res.destroy();
          return fail(null);
        }
        const entry = inflight.get(key);
        if (entry) entry.ws = ws;

        /* 进度只用于界面：200ms 一次，别让每块数据都触发一次 IPC */
        let written = 0;
        let lastReport = 0;
        const report = () => {
          if (typeof onProgress !== 'function') return;
          const now = Date.now();
          if (now - lastReport < 200) return;
          lastReport = now;
          try {
            onProgress(written, size);
          } catch {}
        };
        if (typeof onProgress === 'function') {
          try {
            onProgress(0, size);
          } catch {}
        }
        ws.on('error', () => {
          res.destroy();
          fail(ws);
        });
        res.on('data', (chunk) => {
          written += chunk.length;
          try {
            ws.write(chunk);
          } catch {
            res.destroy();
          }
          report();
        });
        res.on('end', () => {
          if (written !== size) return fail(ws);
          try {
            ws.end();
          } catch {
            return fail(ws);
          }
          // close 之后句柄才释放，Windows 上才能 rename
          ws.once('close', () => {
            fssync.rename(partFile, finalFile, (err) => {
              if (err) return fail(null);
              index.set(key, {
                size,
                type: ext,
                at: Date.now(),
                track: trackKey || '',
                // 曲目信息只给「离线歌曲」列表显示，播放链路不用它
                meta: meta && typeof meta === 'object' ? meta : null,
              });
              totalBytes += size;
              scheduleSave();
              spawnPrune();
              if (typeof onProgress === 'function') {
                try {
                  onProgress(size, size);
                } catch {}
              }
              done(true);
            });
          });
        });
        res.on('aborted', () => fail(ws));
        res.on('error', () => fail(ws));
      });

      req.setTimeout(20000, () => req.destroy(new Error('timeout')));
      req.on('error', () => fail(null));
      if (!inflight.has(key)) inflight.set(key, { req, ws: null });
    };

    go(first, 3);
  });
}

let pruning = false;
function spawnPrune() {
  if (pruning) return;
  pruning = true;
  prune().finally(() => {
    pruning = false;
  });
}

async function prune() {
  if (totalBytes <= LIMIT) return;
  const items = Array.from(index.entries()).sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
  for (const [key, v] of items) {
    if (totalBytes <= LIMIT) break;
    try {
      await fsp.rm(path.join(root, key + '.' + v.type), { force: true });
    } catch {}
    index.delete(key);
    totalBytes -= v.size || 0;
  }
  scheduleSave();
}

async function stats() {
  let count = 0;
  for (const it of index.values()) if (it.size) count += 1;
  return { bytes: Math.max(0, totalBytes), count, limit: LIMIT, inflight: inflight.size, hits };
}

async function clear() {
  cancelAll();
  const before = totalBytes;
  index.clear();
  totalBytes = 0;
  try {
    for (const name of await fsp.readdir(root)) {
      await fsp.rm(path.join(root, name), { force: true, recursive: true }).catch(() => {});
    }
  } catch {}
  return before;
}

/** 离线歌曲列表：给设置页的管理面板用，按最近使用排序 */
function list() {
  if (!ready) return [];
  const out = [];
  for (const [key, v] of index) {
    if (!v.size) continue;
    out.push({
      key,
      size: v.size,
      type: v.type,
      at: v.at || 0,
      track: v.track || '',
      meta: v.meta || null,
    });
  }
  out.sort((a, b) => (b.at || 0) - (a.at || 0));
  return out;
}

/** 删除一首离线歌曲：只动自己的缓存目录，索引和总量一起扣 */
async function remove(key) {
  const hit = index.get(key);
  if (!hit) return false;
  try {
    await fsp.rm(path.join(root, key + '.' + hit.type), { force: true });
  } catch {}
  index.delete(key);
  totalBytes = Math.max(0, totalBytes - (hit.size || 0));
  scheduleSave();
  return true;
}

module.exports = {
  init,
  lookup,
  lookupTrack,
  fileFor,
  bindTrack,
  touch,
  touchKey,
  prefetch,
  cancelAll,
  stats,
  list,
  remove,
  clear,
  LIMIT,
  keyOf,
};
