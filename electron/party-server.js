'use strict';

/* ============================================================
   party-server.js — minimal RFC6455 WebSocket room server
   No dependencies. Broadcast relay + last-known state cache.
   ============================================================ */

const http = require('node:http');
const crypto = require('node:crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeFrame(str) {
  const payload = Buffer.from(str, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  return Buffer.concat([header, payload]);
}

/** decode one client frame from a buffer; returns {opcode, payload, rest} or null */
function decodeFrame(buf) {
  if (buf.length < 2) return null;
  const b0 = buf[0];
  const b1 = buf[1];
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    const hi = buf.readUInt32BE(2);
    const lo = buf.readUInt32BE(6);
    len = hi * 4294967296 + lo;
    offset = 10;
  }
  let mask = null;
  if (masked) {
    if (buf.length < offset + 4) return null;
    mask = buf.subarray(offset, offset + 4);
    offset += 4;
  }
  if (buf.length < offset + len) return null;
  const payload = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    payload[i] = masked ? buf[offset + i] ^ mask[i % 4] : buf[offset + i];
  }
  return { opcode, payload, rest: buf.subarray(offset + len) };
}

class PartyServer {
  constructor() {
    this.server = null;
    this.port = 0;
    this.clients = new Set();
    this.state = null;   // last broadcast playback state
    this.roomName = 'Muonify 房间';
  }

  start(port) {
    return new Promise((resolve, reject) => {
      if (this.server) {
        resolve({ port: this.port, room: this.roomName });
        return;
      }
      this.server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Muonify party room is running.\n');
      });

      this.server.on('upgrade', (req, socket) => this.handleUpgrade(req, socket));

      this.server.on('error', (err) => {
        reject(err);
      });

      const listenPort = port || 0;
      this.server.listen(listenPort, '0.0.0.0', () => {
        this.port = this.server.address().port;
        resolve({ port: this.port, room: this.roomName });
      });
    });
  }

  handleUpgrade(req, socket) {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
    );

    const client = { socket, buffer: Buffer.alloc(0), alive: true };
    this.clients.add(client);

    socket.on('data', (chunk) => {
      client.buffer = Buffer.concat([client.buffer, chunk]);
      let guard = 0;
      while (guard++ < 64) {
        const frame = decodeFrame(client.buffer);
        if (!frame) break;
        client.buffer = frame.rest;
        if (frame.opcode === 0x8) {
          this.dropClient(client);
          return;
        }
        if (frame.opcode === 0x9) {
          // ping -> pong
          try {
            socket.write(Buffer.from([0x8a, 0x00]));
          } catch {}
          continue;
        }
        if (frame.opcode === 0x1) {
          this.handleMessage(client, frame.payload.toString('utf8'));
        }
      }
    });

    socket.on('close', () => this.dropClient(client));
    socket.on('error', () => this.dropClient(client));

    this.send(client, { type: 'hello', room: this.roomName, port: this.port, members: this.clients.size, state: this.state });
    this.broadcast({ type: 'members', count: this.clients.size });
  }

  handleMessage(client, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'state') {
      this.state = { type: 'state', data: msg.data, from: msg.from || '', at: Date.now() };
      this.broadcast(this.state, client);
    } else if (msg.type === 'chat') {
      this.broadcast({ type: 'chat', text: String(msg.text || '').slice(0, 200), from: msg.from || '匿名', at: Date.now() });
    } else if (msg.type === 'ping') {
      this.send(client, { type: 'pong', at: Date.now() });
    }
  }

  send(client, obj) {
    if (!client.alive) return;
    try {
      client.socket.write(encodeFrame(JSON.stringify(obj)));
    } catch {
      this.dropClient(client);
    }
  }

  broadcast(obj, except) {
    const frame = encodeFrame(JSON.stringify(obj));
    for (const c of this.clients) {
      if (c === except) continue;
      try {
        c.socket.write(frame);
      } catch {
        this.dropClient(c);
      }
    }
  }

  dropClient(client) {
    if (!client.alive) return;
    client.alive = false;
    this.clients.delete(client);
    try {
      client.socket.destroy();
    } catch {}
    this.broadcast({ type: 'members', count: this.clients.size });
  }

  stop() {
    for (const c of this.clients) this.dropClient(c);
    this.clients.clear();
    if (this.server) {
      try {
        this.server.close();
      } catch {}
      this.server = null;
    }
    this.port = 0;
    this.state = null;
  }
}

module.exports = { PartyServer };
