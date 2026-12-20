'use strict';

/* ============================================================
   remote-server.js — 局域网遥控
   起一个只读状态 + 命令回传的小 HTTP 服务，手机浏览器打开 /?k=<token>。
   页面不依赖外网资源；命令通过 onCommand 回给主窗口，播放状态仍只有一份。
   ============================================================ */

const http = require('node:http');
const os = require('node:os');
const { URL } = require('node:url');

const PAGE = `<!DOCTYPE html>
<html lang="zh-CN"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
<meta name="theme-color" content="#0e0e15"/>
<title>Muonify 遥控</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:radial-gradient(120% 80% at 50% 0%,#1b1b2a 0%,#0b0b11 62%);color:#f4f5fa;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;display:flex;align-items:center;justify-content:center;padding:24px 18px}
.card{width:100%;max-width:420px;background:rgba(255,255,255,.055);border:1px solid rgba(255,255,255,.1);border-radius:26px;padding:24px;backdrop-filter:blur(22px);box-shadow:0 30px 80px -40px #000}
.cover{width:100%;aspect-ratio:1;border-radius:18px;object-fit:cover;background:#1c1c26;display:block}
.title{margin:18px 0 4px;font-size:20px;font-weight:650;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.artist{font-size:13px;color:rgba(255,255,255,.55);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bar{position:relative;height:6px;border-radius:3px;background:rgba(255,255,255,.12);margin:20px 0 6px;overflow:hidden}
.bar i{position:absolute;inset:0 auto 0 0;width:0;border-radius:3px;background:#8f7bff;transition:width .4s linear}
.time{display:flex;justify-content:space-between;font-size:11px;color:rgba(255,255,255,.4);font-variant-numeric:tabular-nums}
.controls{display:flex;align-items:center;justify-content:center;gap:26px;margin:22px 0 6px}
button{border:0;background:none;color:#f4f5fa;cursor:pointer;padding:6px;display:flex;align-items:center;justify-content:center}
button svg{width:30px;height:30px;fill:currentColor}
.play{width:64px;height:64px;border-radius:50%;background:#8f7bff;color:#12121a}
.play svg{width:26px;height:26px}
.vol{display:flex;align-items:center;gap:10px;margin-top:18px}
.vol input{flex:1;accent-color:#8f7bff}
.seek{width:100%;accent-color:#8f7bff;margin-top:4px}
.queue{margin-top:18px;border-top:1px solid rgba(255,255,255,.08);padding-top:14px}
.queue div{font-size:12px;color:rgba(255,255,255,.5);padding:5px 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.queue div.now{color:#c9bfff}
.empty{color:rgba(255,255,255,.35);font-size:13px;text-align:center;padding:40px 0}
.hint{margin-top:18px;text-align:center;font-size:11px;color:rgba(255,255,255,.28)}
</style></head>
<body>
<div class="card">
  <img class="cover" id="cover" alt=""/>
  <div class="title" id="title">未在播放</div>
  <div class="artist" id="artist">Muonify</div>
  <div class="bar"><i id="fill"></i></div>
  <input class="seek" id="seek" type="range" min="0" max="1000" value="0"/>
  <div class="time"><span id="cur">0:00</span><span id="dur">0:00</span></div>
  <div class="controls">
    <button id="prev" aria-label="上一首"><svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zm12.5.6v12.8a.8.8 0 0 1-1.2.7L8.7 13.3a.8.8 0 0 1 0-1.3l8.6-5.8a.8.8 0 0 1 1.2.7z"/></svg></button>
    <button class="play" id="toggle" aria-label="播放/暂停"><svg id="icon" viewBox="0 0 24 24"><path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.4-6.9a.8.8 0 0 0 0-1.3L9.2 4.5A.8.8 0 0 0 8 5.2z"/></svg></button>
    <button id="next" aria-label="下一首"><svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM5.5 5.6v12.8a.8.8 0 0 0 1.2.7l8.6-5.8a.8.8 0 0 0 0-1.3L6.7 4.9a.8.8 0 0 0-1.2.7z"/></svg></button>
  </div>
  <div class="vol">
    <span>音量</span>
    <input id="vol" type="range" min="0" max="100" value="80"/>
    <span id="volpct">80%</span>
  </div>
  <div class="queue" id="queue"></div>
  <div class="hint">同一 Wi-Fi 下 · Muonify 遥控</div>
</div>
<script>
(function(){
  var k = new URLSearchParams(location.search).get('k') || '';
  var q = function(p){ return p + (p.indexOf('?') >= 0 ? '&' : '?') + 'k=' + encodeURIComponent(k); };
  var el = function(id){ return document.getElementById(id); };
  var iconPlay = '<path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.4-6.9a.8.8 0 0 0 0-1.3L9.2 4.5A.8.8 0 0 0 8 5.2z"/>';
  var iconPause = '<rect x="6.4" y="5" width="4" height="14" rx="1.4"/><rect x="13.6" y="5" width="4" height="14" rx="1.4"/>';
  var dragging = false, volDragging = false, last = null;
  function fmt(s){ s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function paint(s){
    last = s;
    el('title').textContent = s.title || '未在播放';
    el('artist').textContent = [s.artist, s.album].filter(Boolean).join(' · ') || 'Muonify';
    if (s.cover) { el('cover').src = s.cover; el('cover').style.display = 'block'; }
    else { el('cover').removeAttribute('src'); el('cover').style.display = 'none'; }
    var dur = s.duration || 0, pos = s.position || 0;
    el('dur').textContent = fmt(dur);
    if (!dragging) {
      el('cur').textContent = fmt(pos);
      el('fill').style.width = (dur ? (pos / dur) * 100 : 0) + '%';
      el('seek').value = String(dur ? Math.round((pos / dur) * 1000) : 0);
    }
    el('icon').innerHTML = s.playing ? iconPause : iconPlay;
    if (!volDragging) {
      var v = Math.round((s.volume == null ? 0.8 : s.volume) * 100);
      el('vol').value = String(s.muted ? 0 : v);
      el('volpct').textContent = (s.muted ? 0 : v) + '%';
    }
    var box = el('queue');
    box.innerHTML = '';
    var list = s.queue || [];
    var start = Math.max(0, (s.index || 0));
    for (var i = start; i < Math.min(list.length, start + 4); i++) {
      var d = document.createElement('div');
      if (i === start) d.className = 'now';
      d.textContent = (i === start ? '正在播放 · ' : '') + [list[i].title, list[i].artist].filter(Boolean).join(' - ');
      box.appendChild(d);
    }
  }
  function tick(){
    fetch(q('/api/state'), { cache: 'no-store' })
      .then(function(r){ return r.json(); })
      .then(function(d){ if (d && d.ok) paint(d.state || {}); })
      .catch(function(){});
  }
  function cmd(name, value){
    fetch(q('/api/cmd'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd: name, value: value })
    }).catch(function(){});
  }
  el('toggle').onclick = function(){ cmd('toggle'); };
  el('prev').onclick = function(){ cmd('prev'); };
  el('next').onclick = function(){ cmd('next'); };
  el('seek').addEventListener('pointerdown', function(){ dragging = true; });
  el('seek').addEventListener('pointerup', function(){
    dragging = false;
    cmd('seek', Number(el('seek').value) / 1000);
  });
  el('seek').addEventListener('change', function(){
    dragging = false;
    cmd('seek', Number(el('seek').value) / 1000);
  });
  el('vol').addEventListener('pointerdown', function(){ volDragging = true; });
  el('vol').addEventListener('pointerup', function(){ volDragging = false; });
  el('vol').addEventListener('input', function(){
    var v = Number(el('vol').value) / 100;
    el('volpct').textContent = Math.round(v * 100) + '%';
    cmd('volume', v);
  });
  tick();
  setInterval(tick, 1200);
})();
</script>
</body></html>`;

function lanAddress() {
  try {
    const candidates = [];
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        if (net.family !== 'IPv4' || net.internal) continue;
        candidates.push(net.address);
      }
    }
    return (
      candidates.find((a) => /^192\.168\./.test(a)) ||
      candidates.find((a) => /^10\./.test(a)) ||
      candidates.find((a) => /^172\.(1[6-9]|2\d|3[01])\./.test(a)) ||
      candidates[0] ||
      '127.0.0.1'
    );
  } catch {
    return '127.0.0.1';
  }
}

class RemoteServer {
  constructor(onCommand) {
    this.onCommand = typeof onCommand === 'function' ? onCommand : () => {};
    this.server = null;
    this.port = 0;
    this.token = '';
    this.state = {};
  }

  info() {
    const ip = lanAddress();
    return {
      running: !!this.server,
      port: this.port,
      token: this.token,
      ip,
      url: this.server ? `http://${ip}:${this.port}/?k=${encodeURIComponent(this.token)}` : '',
    };
  }

  setState(state) {
    this.state = state && typeof state === 'object' ? state : {};
  }

  start(cfg) {
    const nextPort = Number(cfg && cfg.port) || 47800;
    const token = String((cfg && cfg.token) || '');
    if (!token || token.length < 8) return Promise.reject(new Error('遥控 token 无效'));
    return new Promise((resolve, reject) => {
      this.stop();
      const server = http.createServer((req, res) => this.handle(req, res));
      server.on('error', (err) => {
        this.server = null;
        reject(new Error(err.code === 'EADDRINUSE' ? `端口 ${nextPort} 被占用` : err.message));
      });
      server.listen(nextPort, '0.0.0.0', () => {
        this.server = server;
        this.port = nextPort;
        this.token = token;
        resolve(this.info());
      });
    });
  }

  stop() {
    if (this.server) {
      try {
        this.server.close();
      } catch {}
    }
    this.server = null;
    this.port = 0;
    this.token = '';
  }

  authorized(url) {
    const token = url.searchParams.get('k') || '';
    if (!this.token || token.length !== this.token.length) return false;
    let diff = 0;
    for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ this.token.charCodeAt(i);
    return diff === 0;
  }

  json(res, code, data) {
    const body = JSON.stringify(data);
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(body);
  }

  handle(req, res) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      return this.json(res, 400, { ok: false, error: 'bad url' });
    }
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }
    if (!this.authorized(url)) {
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('遥控链接已失效，请在 Muonify 设置里重新复制');
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(PAGE);
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      return this.json(res, 200, { ok: true, state: this.state });
    }
    if (req.method === 'POST' && url.pathname === '/api/cmd') {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > 64 * 1024) req.destroy();
        else chunks.push(c);
      });
      req.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch {}
        const cmd = String(body.cmd || '');
        if (!cmd) return this.json(res, 400, { ok: false, error: 'missing cmd' });
        try {
          this.onCommand(cmd, body.value);
        } catch {}
        this.json(res, 200, { ok: true });
      });
      return;
    }
    this.json(res, 404, { ok: false, error: 'not found' });
  }
}

module.exports = { RemoteServer };
