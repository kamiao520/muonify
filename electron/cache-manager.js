/* ============================================================
   cache-manager.js —— 缓存统计与清理

   原则：只统计「删掉之后自己会重建」的目录。
   背景库（用户导入的壁纸）和音源插件（含登录态）只报体积，永远不动。
   目录名由 Chromium 写死，别改名。
   ============================================================ */
'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');

/* 可清理项。key 给渲染层做分组，dirs 是 userData 下的目录名。 */
const GROUPS = [
  { key: 'net', label: '封面与网络缓存', dirs: ['Cache'] },
  { key: 'code', label: '脚本编译缓存', dirs: ['Code Cache'] },
  { key: 'gpu', label: '显卡着色器缓存', dirs: ['GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache'] },
  { key: 'misc', label: '组件字典缓存', dirs: ['Shared Dictionary', 'VideoDecodeStats'] },
];

/* 只报体积、不参与清理 */
const KEEP = [
  { key: 'backgrounds', label: '背景库', dirs: ['backgrounds'] },
  { key: 'sources', label: '音源插件', dirs: ['sources'] },
];

async function dirSize(dir) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const e of entries) {
    const p = path.join(dir, e.name);
    // 符号链接不跟进去：缓存目录里理论上没有，但跟进去可能绕到用户目录
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) total += await dirSize(p);
    else if (e.isFile()) {
      try {
        total += (await fsp.stat(p)).size;
      } catch {}
    }
  }
  return total;
}

async function groupSize(base, dirs) {
  let total = 0;
  for (const d of dirs) total += await dirSize(path.join(base, d));
  return total;
}

/** 当前缓存快照（字节）。失败的分组按 0 算，不抛错。 */
async function stats(base) {
  const groups = [];
  let total = 0;
  for (const g of GROUPS) {
    const bytes = await groupSize(base, g.dirs);
    groups.push({ key: g.key, label: g.label, bytes });
    total += bytes;
  }
  const kept = [];
  for (const k of KEEP) {
    kept.push({ key: k.key, label: k.label, bytes: await groupSize(base, k.dirs) });
  }
  return { total, groups, kept };
}

/** 清空一个目录的内容，保留目录本身（Chromium 要靠这个路径继续写） */
async function wipe(dir, acc) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    try {
      // maxRetries 是给 Windows 用的：文件刚被 Chromium 关掉时会有短暂的 EBUSY
      await fsp.rm(p, { recursive: true, force: true, maxRetries: 4, retryDelay: 60 });
      acc.removed += 1;
    } catch {
      acc.failed += 1;
    }
  }
}

/**
 * 清理缓存。
 * 先让 Chromium 走官方通道（顺带清掉内存里的索引），再补删目录——
 * 有些 Electron 版本的 API 不覆盖 Dawn / GPU 这几个目录。
 */
async function clear(base, session) {
  const before = await stats(base);

  try {
    if (session && session.clearCache) await session.clearCache();
  } catch {}
  try {
    if (session && session.clearCodeCaches) await session.clearCodeCaches({});
  } catch {}
  try {
    if (session && session.clearStorageData) {
      await session.clearStorageData({ storages: ['shadercache'] });
    }
  } catch {}

  const acc = { removed: 0, failed: 0 };
  for (const g of GROUPS) {
    for (const d of g.dirs) await wipe(path.join(base, d), acc);
  }

  const after = await stats(base);
  return {
    freed: Math.max(0, before.total - after.total),
    beforeTotal: before.total,
    removed: acc.removed,
    failed: acc.failed,
    after,
  };
}

module.exports = { stats, clear, GROUPS, KEEP };
