/* ============================================================
   library.js — folder import, metadata hydration, track model
   Electron: fs scan via IPC | Web: File System Access / webkitdirectory
   ============================================================ */
(function () {
  'use strict';

  const MU = window.MU;
  const U = MU.util;
  const api = window.muonium;

  const AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.opus', '.wma', '.aiff', '.ape']);
  const HEAD_BYTES = 1024 * 1024;      // 1MB covers ID3 + FLAC comments + most PICTURE blocks
  const TAIL_BYTES = 256;

  const lib = {
    tracks: [],
    byId: new Map(),
    scanning: false,
    scanned: 0,
    total: 0,
    webFiles: new Map(),   // path -> File (web mode only)
  };

  function trackIdForPath(p) {
    // stable short id from path string
    let h = 2166136261;
    for (let i = 0; i < p.length; i++) {
      h ^= p.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'tr' + (h >>> 0).toString(36) + '_' + U.baseName(p).length.toString(36);
  }

  function extOf(name) {
    const i = name.lastIndexOf('.');
    return i < 0 ? '' : name.slice(i).toLowerCase();
  }

  function makeTrack(path, name, file) {
    const ext = extOf(name);
    const stem = name.slice(0, name.length - ext.length);
    const guess = MU.lyricParser.guessFromName(stem);
    const track = {
      id: trackIdForPath(path),
      path,
      name,
      ext,
      title: guess.title || stem,
      artist: guess.artist || '',
      album: '',
      albumArtist: '',
      trackNo: '',
      year: '',
      genre: '',
      cover: null,
      lyricsRaw: '',
      lyricsSource: '',
      duration: 0,
      url: '',
      file: null,
      parsed: false,
    };
    if (file) {
      track.file = file;
      try {
        track.url = URL.createObjectURL(file);
      } catch {}
    } else if (api && api.mediaUrl) {
      track.url = api.mediaUrl(path);
    }
    return track;
  }

  async function readHead(track) {
    try {
      if (api && api.readRange) {
        const buf = await api.readRange(track.path, 0, HEAD_BYTES);
        let tail = null;
        if (api.stat) {
          const st = await api.stat(track.path);
          if (st && st.size > HEAD_BYTES) {
            tail = await api.readRange(track.path, Math.max(0, st.size - TAIL_BYTES), TAIL_BYTES);
          }
        }
        return { head: buf, tail };
      }
      if (track.file) {
        const head = await track.file.slice(0, HEAD_BYTES).arrayBuffer();
        const tail = await track.file.slice(Math.max(0, track.file.size - TAIL_BYTES)).arrayBuffer();
        return { head, tail };
      }
    } catch (err) {
      console.warn('[library] read failed', track.path, err);
    }
    return { head: new ArrayBuffer(0), tail: null };
  }

  async function readLrc(track) {
    const sep = track.path.includes('\\') ? '\\' : '/';
    const base = track.path.slice(0, track.path.lastIndexOf(sep) + 1);
    const stem = track.name.slice(0, track.name.length - track.ext.length);
    const candidates = [base + stem + '.lrc', base + stem + '.LRC', base + stem + '.txt'];

    if (api && api.readText) {
      for (const c of candidates) {
        try {
          const text = await api.readText(c);
          if (text && text.trim()) {
            track.lyricsRaw = text;
            track.lyricsSource = 'lrc';
            return;
          }
        } catch {}
      }
    }
  }

  async function hydrate(track) {
    const { head, tail } = await readHead(track);
    if (head && head.byteLength > 0) {
      const tags = MU.tags.parse(head, track.ext, tail);
      if (tags.title) track.title = tags.title;
      if (tags.artist) track.artist = tags.artist;
      if (tags.album) track.album = tags.album;
      if (tags.albumArtist) track.albumArtist = tags.albumArtist;
      if (tags.track) track.trackNo = tags.track;
      if (tags.year) track.year = tags.year;
      if (tags.genre) track.genre = tags.genre;
      if (tags.cover) track.cover = { mime: tags.cover.mime, data: tags.cover.data };
      if (tags.lyrics) {
        track.lyricsRaw = tags.lyrics;
        track.lyricsSource = 'embedded';
      }
    }
    // sidecar .lrc wins over embedded
    await readLrc(track);
    track.parsed = true;
  }

  /** bounded-concurrency hydration so the UI stays responsive */
  async function hydrateAll(tracks, onProgress) {
    const CONCURRENCY = 6;
    let cursor = 0;
    let done = 0;
    const total = tracks.length;
    let lastTick = 0;

    async function worker() {
      while (cursor < total) {
        const i = cursor++;
        const t = tracks[i];
        try {
          await hydrate(t);
        } catch {}
        done++;
        const now = performance.now();
        if (now - lastTick > 120 || done === total) {
          lastTick = now;
          if (onProgress) onProgress(done, total, t);
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, worker));
  }

  /* ---------------- Electron path ---------------- */
  async function addFolderElectron() {
    const dir = await api.pickFolder();
    if (!dir) return { added: 0 };
    return importPaths([dir]);
  }

  async function importPaths(dirs) {
    if (!api || !api.scan) return { added: 0 };
    lib.scanning = true;
    MU.bus.emit('library:scanstart', {});
    const files = await api.scan(dirs);
    const known = new Set(lib.tracks.map((t) => t.path));
    const fresh = files.filter((f) => !known.has(f) && AUDIO_EXT.has(extOf(f)));
    const newTracks = fresh.map((f) => makeTrack(f, U.baseName(f)));
    lib.tracks = lib.tracks.concat(newTracks);
    for (const t of newTracks) lib.byId.set(t.id, t);

    // record folder entries
    for (const d of dirs) {
      if (!MU.state.folders.some((f) => f.path === d)) {
        MU.state.folders.push({ id: U.uid('fd'), path: d, name: U.baseName(d) || d, count: files.filter((x) => U.dirName(x) === d).length });
      }
    }
    MU.store.save();

    MU.bus.emit('library:changed', lib.tracks);
    await hydrateAll(newTracks, (done, total) => {
      MU.bus.emit('library:progress', { done, total });
      MU.bus.emit('library:hydrated', { track: newTracks[done - 1], done, total });
    });
    lib.scanning = false;
    MU.bus.emit('library:scanend', { added: newTracks.length });
    return { added: newTracks.length };
  }

  async function restore() {
    const folders = MU.state.folders || [];
    if (!folders.length || !api || !api.scan) return;
    const paths = folders.map((f) => f.path).filter(Boolean);
    if (!paths.length) return;
    lib.scanning = true;
    MU.bus.emit('library:scanstart', {});
    const files = await api.scan(paths);
    const tracks = files.filter((f) => AUDIO_EXT.has(extOf(f))).map((f) => makeTrack(f, U.baseName(f)));
    lib.tracks = tracks;
    lib.byId = new Map(tracks.map((t) => [t.id, t]));
    MU.bus.emit('library:changed', lib.tracks);
    await hydrateAll(tracks, (done, total) => {
      MU.bus.emit('library:progress', { done, total });
      if (done % 12 === 0 || done === total) MU.bus.emit('library:hydrated', { track: tracks[done - 1], done, total });
    });
    lib.scanning = false;
    MU.bus.emit('library:scanend', { added: tracks.length });
  }

  /* ---------------- Web / drag & drop path ---------------- */
  function walkEntry(entry, out, depth) {
    return new Promise((resolve) => {
      if (!entry || depth > 8) return resolve();
      if (entry.isFile) {
        entry.file(
          (file) => {
            const ext = extOf(file.name);
            if (AUDIO_EXT.has(ext)) out.push({ file, path: entry.fullPath || file.name });
            resolve();
          },
          () => resolve()
        );
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const all = [];
        const readBatch = () => {
          reader.readEntries(async (entries) => {
            if (!entries.length) {
              for (const e of all) await walkEntry(e, out, depth + 1);
              return resolve();
            }
            all.push(...entries);
            readBatch();
          }, () => resolve());
        };
        readBatch();
      } else resolve();
    });
  }

  async function importDropped(items) {
    const collected = [];
    const entries = [];
    for (const item of items) {
      if (item.kind !== 'file') continue;
      const entry = item.webkitGetAsEntry && item.webkitGetAsEntry();
      if (entry) entries.push(entry);
      else {
        const f = item.getAsFile();
        if (f && AUDIO_EXT.has(extOf(f.name))) collected.push({ file: f, path: f.name });
      }
    }
    for (const e of entries) await walkEntry(e, collected, 0);
    if (!collected.length) return { added: 0 };

    lib.scanning = true;
    MU.bus.emit('library:scanstart', {});
    const known = new Set(lib.tracks.map((t) => t.path));
    const fresh = collected.filter((c) => !known.has(c.path));
    const newTracks = fresh.map((c) => makeTrack(c.path, c.file.name, c.file));
    newTracks.forEach((t, i) => {
      t.file = fresh[i].file;
      lib.webFiles.set(t.path, fresh[i].file);
    });
    lib.tracks = lib.tracks.concat(newTracks);
    for (const t of newTracks) lib.byId.set(t.id, t);
    MU.bus.emit('library:changed', lib.tracks);
    await hydrateAll(newTracks, (done, total) => {
      MU.bus.emit('library:progress', { done, total });
      MU.bus.emit('library:hydrated', { track: newTracks[done - 1], done, total });
    });
    lib.scanning = false;
    MU.bus.emit('library:scanend', { added: newTracks.length });
    return { added: newTracks.length };
  }

  async function importFromInput(fileList) {
    const files = Array.from(fileList || []);
    const collected = files
      .filter((f) => AUDIO_EXT.has(extOf(f.name)))
      .map((f) => ({ file: f, path: f.webkitRelativePath || f.name }));
    if (!collected.length) return { added: 0 };
    const known = new Set(lib.tracks.map((t) => t.path));
    const fresh = collected.filter((c) => !known.has(c.path));
    const newTracks = fresh.map((c) => makeTrack(c.path, c.file.name, c.file));
    lib.tracks = lib.tracks.concat(newTracks);
    for (const t of newTracks) lib.byId.set(t.id, t);
    MU.bus.emit('library:changed', lib.tracks);
    await hydrateAll(newTracks, (done, total) => {
      MU.bus.emit('library:progress', { done, total });
      MU.bus.emit('library:hydrated', { track: newTracks[done - 1], done, total });
    });
    MU.bus.emit('library:scanend', { added: newTracks.length });
    return { added: newTracks.length };
  }

  /* ---------------- demo tracks ---------------- */
  function loadDemo() {
    if (!MU.demoTracks || !MU.demoTracks.length) return 0;
    const known = new Set(lib.tracks.map((t) => t.path));
    const added = [];
    MU.demoTracks.forEach((d) => {
      const path = 'demo/' + d.file;
      if (known.has(path)) return;
      const t = makeTrack(path, d.file);
      t.url = 'demo/' + encodeURIComponent(d.file);
      t.title = d.title;
      t.artist = d.artist;
      t.album = d.album;
      t.duration = d.duration;
      t.lyricsRaw = d.lrc;
      t.lyricsSource = 'demo';
      t.parsed = true;
      t.isDemo = true;
      added.push(t);
    });
    lib.tracks = lib.tracks.concat(added);
    for (const t of added) lib.byId.set(t.id, t);
    if (added.length) MU.bus.emit('library:changed', lib.tracks);
    return added.length;
  }

  /* ---------------- queries ---------------- */
  function sortedTracks() {
    return lib.tracks.slice().sort((a, b) => {
      const ca = (a.artist || '').toLowerCase();
      const cb = (b.artist || '').toLowerCase();
      if (ca !== cb) return ca < cb ? -1 : 1;
      const aa = (a.album || '').toLowerCase();
      const ab = (b.album || '').toLowerCase();
      if (aa !== ab) return aa < ab ? -1 : 1;
      const ta = parseInt(a.trackNo, 10) || 0;
      const tb = parseInt(b.trackNo, 10) || 0;
      if (ta !== tb) return ta - tb;
      return (a.title || '').localeCompare(b.title || '', 'zh');
    });
  }

  function albums() {
    const map = new Map();
    for (const t of lib.tracks) {
      const key = (t.album || '未知专辑') + '\u0000' + (t.albumArtist || t.artist || '未知歌手');
      if (!map.has(key)) {
        map.set(key, {
          id: key,
          title: t.album || '未知专辑',
          artist: t.albumArtist || t.artist || '未知歌手',
          cover: t.cover,
          tracks: [],
          year: t.year,
        });
      }
      map.get(key).tracks.push(t);
    }
    return Array.from(map.values()).sort((a, b) => a.title.localeCompare(b.title, 'zh'));
  }

  function artists() {
    const map = new Map();
    for (const t of lib.tracks) {
      const name = t.artist || '未知歌手';
      if (!map.has(name)) map.set(name, { name, tracks: [], cover: t.cover });
      map.get(name).tracks.push(t);
      if (!map.get(name).cover && t.cover) map.get(name).cover = t.cover;
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  }

  function search(q) {
    const needle = (q || '').trim().toLowerCase();
    if (!needle) return [];
    return lib.tracks
      .map((t) => {
        const hay = [t.title, t.artist, t.album, t.name].join(' ').toLowerCase();
        if (!hay.includes(needle)) return null;
        let score = 0;
        if ((t.title || '').toLowerCase().startsWith(needle)) score += 100;
        if ((t.title || '').toLowerCase().includes(needle)) score += 40;
        if ((t.artist || '').toLowerCase().includes(needle)) score += 20;
        if ((t.album || '').toLowerCase().includes(needle)) score += 8;
        return { t, score };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)
      .slice(0, 300)
      .map((x) => x.t);
  }

  /* ---------------- remote snapshots ----------------
     最近播放 / 我喜欢的只存 id，本地曲库能查到就查到。在线歌曲播完、点了心形，
     那个 id 在 lib.byId 里根本没有，就被静默丢掉了。这里给在线曲目留一份精简
     快照（够取流、够显示封面就行），两个列表才对本地和在线一视同仁。 */
  const REMOTE_LIMIT = 400;

  /** 丢掉快照里的大字段，只留取流和展示需要的标量 */
  function slimRaw(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const k of Object.keys(raw)) {
      const v = raw[k];
      if (v == null) continue;
      if (typeof v === 'string') {
        if (v.length <= 300) out[k] = v;
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        out[k] = v;
      }
    }
    return out;
  }

  function rememberRemote(track) {
    if (!track || !track.isRemote || !track.id) return;
    if (!MU.state.remoteTracks || typeof MU.state.remoteTracks !== 'object') MU.state.remoteTracks = {};
    MU.state.remoteTracks[track.id] = {
      id: track.id,
      sourceId: track.sourceId || '',
      title: track.title || track.name || '',
      artist: track.artist || '',
      album: track.album || '',
      duration: track.duration || 0,
      coverUrl: track.coverUrl || '',
      language: track.language || '',
      raw: slimRaw(track.raw),
      savedAt: Date.now(),
    };
    pruneRemote();
  }

  function reviveRemote(snap) {
    return {
      id: snap.id,
      path: snap.id,
      name: snap.title,
      ext: '.mp3',
      title: snap.title,
      artist: snap.artist,
      album: snap.album,
      duration: snap.duration || 0,
      cover: null,
      coverUrl: snap.coverUrl || '',
      language: snap.language || '',
      lyricsRaw: '',
      isRemote: true,
      sourceId: snap.sourceId,
      raw: snap.raw || {},
      parsed: true,
      url: '',
    };
  }

  /** 本地优先，其次是在线快照 —— 重启后还能找回在线歌曲 */
  function findTrack(id) {
    if (!id) return null;
    const local = lib.byId.get(id);
    if (local) return local;
    const snap = MU.state.remoteTracks && MU.state.remoteTracks[id];
    return snap ? reviveRemote(snap) : null;
  }

  /** 快照上限：只淘汰既不在喜欢也不在最近播放里的旧条目 */
  function pruneRemote() {
    const map = MU.state.remoteTracks;
    if (!map) return;
    const keys = Object.keys(map);
    if (keys.length <= REMOTE_LIMIT) return;
    const keep = new Set([...(MU.state.liked || []), ...(MU.state.recent || [])]);
    const drop = keys
      .filter((id) => !keep.has(id))
      .sort((a, b) => (map[a].savedAt || 0) - (map[b].savedAt || 0));
    for (const id of drop.slice(0, keys.length - REMOTE_LIMIT)) delete map[id];
  }

  function likedTracks() {
    const out = [];
    // 按 liked 自己的顺序走：后喜欢的排前面，和界面上「已加入」的语感一致
    for (const id of MU.state.liked || []) {
      const t = findTrack(id);
      if (t) out.push(t);
    }
    return out;
  }

  function recentTracks() {
    const out = [];
    for (const id of MU.state.recent || []) {
      const t = findTrack(id);
      if (t) out.push(t);
    }
    return out;
  }

  function isLiked(id) {
    return (MU.state.liked || []).includes(id);
  }

  /**
   * 旧版本只往 recent / liked 里塞 id，没存快照。这些 id 本地库查不到，
   * 在列表里占着位置却显示不出来（「最近播放只有一条」就是这么来的）。
   * 只清「src: 开头且没有快照」的，不会误伤任何本地曲目。
   */
  function dropOrphanRemote() {
    const map = MU.state.remoteTracks || {};
    const orphan = (id) => typeof id === 'string' && id.startsWith('src:') && !map[id];
    let dropped = 0;
    const keep = (id) => {
      if (orphan(id)) {
        dropped++;
        return false;
      }
      return true;
    };
    MU.state.recent = (MU.state.recent || []).filter(keep);
    MU.state.liked = (MU.state.liked || []).filter(keep);
    if (dropped) MU.store.save();
    return dropped;
  }

  function toggleLike(idOrTrack, maybeTrack) {
    // 兼容 toggleLike(id) 与 toggleLike(track)：只有拿到 track 对象才能存快照
    const track = maybeTrack || (idOrTrack && typeof idOrTrack === 'object' ? idOrTrack : null);
    const id = track ? track.id : idOrTrack;
    if (!id) return false;
    const list = MU.state.liked || [];
    const i = list.indexOf(id);
    if (i >= 0) {
      list.splice(i, 1);
      MU.island.notify('已取消喜欢', 'info');
      // 不在最近播放里的在线快照，取消喜欢后就没用了
      const map = MU.state.remoteTracks;
      if (map && map[id] && !(MU.state.recent || []).includes(id)) delete map[id];
    } else {
      list.unshift(id);
      if (track) rememberRemote(track);
      MU.island.notify('已加入我喜欢的音乐', 'like');
    }
    MU.state.liked = list;
    MU.store.save();
    MU.bus.emit('library:like', { id, liked: i < 0 });
    return i < 0;
  }

  function removeFolder(folderPath) {
    MU.state.folders = (MU.state.folders || []).filter((f) => f.path !== folderPath);
    MU.store.save();
    lib.tracks = lib.tracks.filter((t) => !t.path.startsWith(folderPath + (folderPath.includes('\\') ? '\\' : '/')));
    lib.byId = new Map(lib.tracks.map((t) => [t.id, t]));
    MU.bus.emit('library:changed', lib.tracks);
  }

  MU.library = {
    lib,
    addFolderElectron,
    importPaths,
    importDropped,
    importFromInput,
    restore,
    loadDemo,
    sortedTracks,
    albums,
    artists,
    search,
    likedTracks,
    recentTracks,
    findTrack,
    rememberRemote,
    pruneRemote,
    dropOrphanRemote,
    isLiked,
    toggleLike,
    removeFolder,
    hydrate,
  };
})();
