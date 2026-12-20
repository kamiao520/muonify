'use strict';

/* ============================================================
   discord-rpc.js — Discord Rich Presence（零依赖）
   Discord 桌面端在本机开了一条命名管道，协议是「4 字节 LE 操作码 +
   4 字节 LE 长度 + JSON」。这里只做握手 + SET_ACTIVITY，不引第三方包。
   需要用户自己填 Discord Application 的 Client ID（Discord 侧要求）。
   ============================================================ */

const net = require('node:net');
const crypto = require('node:crypto');

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;

class DiscordRPC {
  constructor(onStatus) {
    this.onStatus = typeof onStatus === 'function' ? onStatus : () => {};
    this.clientId = '';
    this.enabled = false;
    this.sock = null;
    this.ready = false;
    this.buf = Buffer.alloc(0);
    this.activity = null;
    this.retryTimer = 0;
    this.retryDelay = 4000;
    this.connecting = false;
    this.lastError = '';
  }

  status() {
    return {
      enabled: this.enabled,
      clientId: this.clientId,
      connected: this.ready,
      error: this.lastError,
    };
  }

  configure(cfg) {
    const next = cfg || {};
    const nextId = String(next.clientId || '').trim();
    const nextOn = !!next.on;
    const changed = nextId !== this.clientId || nextOn !== this.enabled;
    this.clientId = nextId;
    this.enabled = nextOn;
    if (!changed) return this.status();

    this.teardown();
    this.lastError = '';
    if (!this.enabled) {
      this.emit();
      return this.status();
    }
    if (!/^\d{5,25}$/.test(this.clientId)) {
      this.lastError = 'Client ID 还没填或格式不对';
      this.emit();
      return this.status();
    }
    this.connect(0);
    return this.status();
  }

  setActivity(activity) {
    this.activity = activity && typeof activity === 'object' ? activity : null;
    if (this.ready) this.sendActivity();
  }

  emit() {
    try {
      this.onStatus(this.status());
    } catch {}
  }

  connect(pipeIndex) {
    if (!this.enabled || !this.clientId) return;
    if (pipeIndex > 9) {
      this.lastError = '没找到 Discord 客户端（确认它正在运行）';
      this.emit();
      this.scheduleRetry();
      return;
    }
    this.connecting = true;
    const pipe = `\\\\.\\pipe\\discord-ipc-${pipeIndex}`;
    const sock = net.connect(pipe);
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      this.connecting = false;
      try {
        sock.destroy();
      } catch {}
      if (pipeIndex < 9) {
        this.connect(pipeIndex + 1);
      } else {
        this.lastError = err ? '连接 Discord 失败：' + (err.code || err.message || err) : '没找到 Discord 客户端';
        this.emit();
        this.scheduleRetry();
      }
    };

    sock.once('connect', () => {
      if (settled) return;
      settled = true;
      this.connecting = false;
      this.sock = sock;
      this.buf = Buffer.alloc(0);
      this.lastError = '';
      this.retryDelay = 4000;
      sock.on('data', (d) => this.onData(d));
      sock.on('close', () => this.onClose());
      sock.on('error', () => {});
      this.frame(OP_HANDSHAKE, { v: 1, client_id: this.clientId });
    });
    sock.once('error', fail);
  }

  scheduleRetry() {
    clearTimeout(this.retryTimer);
    if (!this.enabled || !this.clientId) return;
    this.retryTimer = setTimeout(() => {
      if (this.enabled && !this.ready) this.connect(0);
    }, this.retryDelay);
    this.retryDelay = Math.min(60000, this.retryDelay * 2);
  }

  onClose() {
    const wasReady = this.ready;
    this.ready = false;
    this.sock = null;
    this.buf = Buffer.alloc(0);
    if (wasReady) {
      this.lastError = 'Discord 连接已断开';
      this.emit();
    }
    if (this.enabled && this.clientId && !this.connecting) this.scheduleRetry();
  }

  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 8) {
      const op = this.buf.readInt32LE(0);
      const len = this.buf.readInt32LE(4);
      if (len < 0 || len > 1024 * 512) {
        this.teardown();
        this.lastError = 'Discord 返回了异常数据';
        this.emit();
        return;
      }
      if (this.buf.length < 8 + len) return;
      const payload = this.buf.slice(8, 8 + len).toString('utf8');
      this.buf = this.buf.slice(8 + len);
      let data = null;
      try {
        data = JSON.parse(payload);
      } catch {}
      if (op === OP_FRAME && data) {
        if (data.evt === 'READY') {
          this.ready = true;
          this.lastError = '';
          this.emit();
          if (this.activity) this.sendActivity();
        } else if (data.evt === 'ERROR') {
          this.lastError = (data.data && data.data.message) || 'Discord 拒绝了活动';
          this.emit();
        }
      }
    }
  }

  frame(op, obj) {
    if (!this.sock || this.sock.destroyed) return;
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    const head = Buffer.alloc(8);
    head.writeInt32LE(op, 0);
    head.writeInt32LE(body.length, 4);
    try {
      this.sock.write(Buffer.concat([head, body]));
    } catch {}
  }

  sendActivity() {
    const activity = this.activity;
    const args = { pid: process.pid };
    if (activity) {
      args.activity = {
        type: 2, // Listening
        details: String(activity.details || '').slice(0, 128) || undefined,
        state: String(activity.state || '').slice(0, 128) || undefined,
        timestamps: activity.timestamps || undefined,
        instance: false,
      };
    } else {
      args.activity = null;
    }
    this.frame(OP_FRAME, {
      cmd: 'SET_ACTIVITY',
      args,
      nonce: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    });
  }

  teardown() {
    clearTimeout(this.retryTimer);
    this.retryTimer = 0;
    this.ready = false;
    if (this.sock) {
      try {
        this.sock.destroy();
      } catch {}
    }
    this.sock = null;
    this.buf = Buffer.alloc(0);
  }

  destroy() {
    this.enabled = false;
    this.teardown();
  }
}

module.exports = { DiscordRPC };
