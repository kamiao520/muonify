'use strict';

/* ============================================================
   source-admin.js — 音源插件管理器
   列表 / 启停 / 导入 / 删除（进回收站）/ 检查更新 / 应用更新。
   插件文件仍在 <userData>/sources；启停状态只记一份 JSON，不改插件本身。
   ============================================================ */

const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { shell, dialog } = require('electron');
const { URL } = require('node:url');
const { errText } = require('./source-host');

const MANIFEST_TTL = 10 * 60 * 1000;
const MAX_PLUGIN_BYTES = 2 * 1024 * 1024;

function fetchJson(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('too many redirects'));
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('更新地址无效'));
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('只支持 http/https'));
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(
      u,
      { headers: { 'User-Agent': 'Muonify/1.0', Accept: 'application/json' }, timeout: 12000 },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          resolve(fetchJson(new URL(res.headers.location, u).toString(), redirects + 1));
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > 512 * 1024) {
            req.destroy(new Error('更新清单过大'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error('更新清单返回 ' + res.statusCode));
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(new Error('更新清单不是合法 JSON'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function downloadBuffer(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('too many redirects'));
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('下载地址无效'));
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('只支持 http/https'));
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { headers: { 'User-Agent': 'Muonify/1.0' }, timeout: 20000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        resolve(downloadBuffer(new URL(res.headers.location, u).toString(), redirects + 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('下载返回 ' + res.statusCode));
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_PLUGIN_BYTES) {
          req.destroy(new Error('插件超过 2MB，已拒绝'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

/** "1.2.10" > "1.2.9"；带 v 前缀也认 */
function cmpVersion(a, b) {
  const parse = (v) =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split(/[.+-]/)
      .map((x) => parseInt(x, 10))
      .filter((n) => isFinite(n));
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

class SourceAdmin {
  constructor(sources, userDataDir) {
    this.sources = sources;
    this.dir = sources.dir;
    this.configPath = path.join(userDataDir, 'sources-config.json');
    this.manifestMemo = new Map(); // id -> { at, data, url }
  }

  async init() {
    const cfg = await this.readConfig();
    this.sources.setDisabled(cfg.disabled || []);
    await this.sources.ready;
    await this.sources.loadAll();
    this.sources.setDisabled(cfg.disabled || []);
    return this.list();
  }

  async readConfig() {
    try {
      const data = JSON.parse(await fs.readFile(this.configPath, 'utf8'));
      return data && typeof data === 'object' ? data : {};
    } catch {
      return {};
    }
  }

  async writeConfig(data) {
    await fs.mkdir(path.dirname(this.configPath), { recursive: true });
    const tmp = this.configPath + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
    await fs.rename(tmp, this.configPath);
  }

  list() {
    return {
      dir: this.dir,
      list: this.sources.rawList().map((s) => ({
        id: s.id,
        name: s.name,
        version: s.version,
        file: s.file,
        native: s.native,
        builtin: s.builtin,
        enabled: s.enabled,
        updateUrl: s.updateUrl || '',
        hasLogin: s.hasLogin,
      })),
    };
  }

  async setEnabled(id, on) {
    const cfg = await this.readConfig();
    const set = new Set(cfg.disabled || []);
    if (on) set.delete(id);
    else set.add(id);
    cfg.disabled = Array.from(set);
    await this.writeConfig(cfg);
    this.sources.setDisabled(cfg.disabled);
    return this.list();
  }

  async importFiles(win) {
    const r = await dialog.showOpenDialog(win || undefined, {
      title: '导入音源插件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '音源插件', extensions: ['js', 'cjs', 'mjs'] },
        { name: '全部文件', extensions: ['*'] },
      ],
    });
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true, list: this.list() };
    await this.sources.ensureDir();
    const imported = [];
    const failed = [];
    for (const src of r.filePaths) {
      const name = path.basename(src);
      if (!/\.(js|cjs|mjs)$/i.test(name)) {
        failed.push(`${name}：只接受 .js / .cjs 插件`);
        continue;
      }
      try {
        const stat = await fs.stat(src);
        if (!stat.isFile()) throw new Error('不是文件');
        if (stat.size > MAX_PLUGIN_BYTES) throw new Error('超过 2MB');
        await fs.copyFile(src, path.join(this.dir, name));
        imported.push(name);
      } catch (err) {
        failed.push(`${name}：${errText(err)}`);
      }
    }
    await this.sources.loadAll();
    const cfg = await this.readConfig();
    this.sources.setDisabled(cfg.disabled || []);
    return { ok: imported.length > 0, imported, failed, list: this.list() };
  }

  async remove(id) {
    const target = this.sources.sources.get(id);
    if (!target) return { ok: false, error: '插件不存在', list: this.list() };
    if (target.builtin) return { ok: false, error: '内置音源不能删除', list: this.list() };
    if (!target.file) return { ok: false, error: '找不到插件文件', list: this.list() };
    const full = path.join(this.dir, target.file);
    try {
      // 进回收站而不是直接删：误删能捞回来
      await shell.trashItem(full);
    } catch (err) {
      return { ok: false, error: '删除失败：' + errText(err), list: this.list() };
    }
    await this.sources.loadAll();
    const cfg = await this.readConfig();
    this.sources.setDisabled(cfg.disabled || []);
    return { ok: true, list: this.list() };
  }

  async reveal(id) {
    const target = this.sources.sources.get(id);
    if (target && target.file) shell.showItemInFolder(path.join(this.dir, target.file));
    else {
      await this.sources.ensureDir();
      shell.openPath(this.dir);
    }
    return { ok: true };
  }

  async openDir() {
    await this.sources.ensureDir();
    shell.openPath(this.dir);
    return { ok: true, dir: this.dir };
  }

  async manifestOf(id, updateUrl) {
    if (!updateUrl) return null;
    const hit = this.manifestMemo.get(id);
    if (hit && hit.url === updateUrl && Date.now() - hit.at < MANIFEST_TTL) return hit.data;
    const data = await fetchJson(updateUrl);
    if (!data || typeof data !== 'object' || !data.version || !data.url) {
      throw new Error('更新清单缺少 version / url');
    }
    this.manifestMemo.set(id, { at: Date.now(), data, url: updateUrl });
    return data;
  }

  async checkUpdates() {
    const out = [];
    for (const src of this.sources.sources.values()) {
      const updateUrl = typeof src.api.updateUrl === 'string' ? src.api.updateUrl : '';
      if (!updateUrl) continue;
      try {
        const m = await this.manifestOf(src.id, updateUrl);
        const newer = cmpVersion(m.version, src.version) > 0;
        out.push({
          id: src.id,
          name: src.name,
          current: src.version || '未标注',
          latest: m.version,
          newer,
          notes: typeof m.notes === 'string' ? m.notes : '',
          error: '',
        });
      } catch (err) {
        out.push({
          id: src.id,
          name: src.name,
          current: src.version || '未标注',
          latest: '',
          newer: false,
          notes: '',
          error: errText(err),
        });
      }
    }
    return out;
  }

  async applyUpdate(id) {
    const src = this.sources.sources.get(id);
    if (!src) return { ok: false, error: '插件不存在' };
    if (src.builtin) return { ok: false, error: '内置音源随应用更新' };
    const updateUrl = typeof src.api.updateUrl === 'string' ? src.api.updateUrl : '';
    if (!updateUrl) return { ok: false, error: '这个插件没有声明更新源' };
    if (!src.file) return { ok: false, error: '找不到插件文件' };

    let manifest;
    try {
      manifest = await this.manifestOf(src.id, updateUrl);
    } catch (err) {
      return { ok: false, error: '检查更新失败：' + errText(err) };
    }
    if (cmpVersion(manifest.version, src.version) <= 0) {
      return { ok: false, error: '已经是最新版本 ' + (src.version || '') };
    }

    let buf;
    try {
      buf = await downloadBuffer(manifest.url);
    } catch (err) {
      return { ok: false, error: '下载失败：' + errText(err) };
    }
    if (!buf || !buf.length) return { ok: false, error: '下载内容为空' };

    const full = path.join(this.dir, src.file);
    const next = full + '.new';
    const bak = full + '.bak';
    try {
      await fs.writeFile(next, buf);
      try {
        await fs.copyFile(full, bak);
      } catch {}
      await fs.rename(next, full);
    } catch (err) {
      try {
        await fs.unlink(next);
      } catch {}
      return { ok: false, error: '写入失败：' + errText(err) };
    }

    await this.sources.loadAll();
    const cfg = await this.readConfig();
    this.sources.setDisabled(cfg.disabled || []);
    const after = this.sources.sources.get(id);
    return { ok: true, version: (after && after.version) || manifest.version, list: this.list() };
  }
}

module.exports = { SourceAdmin };
