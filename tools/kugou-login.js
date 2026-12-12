'use strict';

/* ============================================================
   酷狗扫码登录（仅本地）

   用途：把你自己账号的 token 存到本机，让 Muonify 的酷狗音源
   能读你的歌单、播会员歌曲。

   - token 只写到 %APPDATA%\Muonify\sources\.kugou-session.json
   - 不上传，不埋点，不发任何第三方
   - 想撤销：删掉那个文件，或在酷狗客户端里退出登录

   用法：双击「登录酷狗.bat」，或用 node tools/kugou-login.js
   ============================================================ */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { exec } = require('node:child_process');
const { createRequire } = require('node:module');

const SRC_DIR = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Muonify', 'sources');
const SESSION_FILE = path.join(SRC_DIR, '.kugou-session.json');

// 库装在 sources 目录里，从那里解析依赖
const requireFromSources = createRequire(path.join(SRC_DIR, 'package.json'));

let api;
try {
  api = requireFromSources('kugoumusicapi');
} catch {
  console.error('\n  [x] 没找到 kugoumusicapi。');
  console.error('      先运行「安装酷狗音源.bat」，或在这个目录执行 npm install：');
  console.error('      ' + SRC_DIR + '\n');
  process.exit(1);
}

process.env.platform = 'lite';

const { calculateMid } = requireFromSources('kugoumusicapi/util/util');

const hex = (n) => crypto.randomBytes(n).toString('hex').toUpperCase();

function deviceCookie() {
  const file = path.join(SRC_DIR, '.kugou-device.json');
  let saved = null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && raw.guid && raw.mid) saved = raw;
  } catch {}
  if (!saved) {
    const guid = crypto.randomUUID();
    saved = {
      guid,
      mid: calculateMid(guid),
      dev: hex(5),
      mac: Array.from(crypto.randomBytes(6))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join(':')
        .toUpperCase(),
      webgl: BigInt('0x' + hex(8)).toString(10),
    };
    try {
      fs.writeFileSync(file, JSON.stringify(saved, null, 2), 'utf8');
    } catch {}
  }
  return {
    dfid: '-',
    KUGOU_API_PLATFORM: 'lite',
    KUGOU_API_GUID: saved.guid,
    KUGOU_API_MID: saved.mid,
    KUGOU_API_DEV: saved.dev,
    KUGOU_API_MAC: saved.mac,
    KUGOU_API_WEBGL: saved.webgl,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function openFile(p) {
  // Windows 用 start；其他平台尽力而为
  const cmd = process.platform === 'win32' ? `start "" "${p}"` : process.platform === 'darwin' ? `open "${p}"` : `xdg-open "${p}"`;
  exec(cmd, () => {});
}

(async () => {
  console.log('\n  酷狗扫码登录');
  console.log('  ' + '-'.repeat(34));

  const cookie = deviceCookie();

  let key = null;
  try {
    const res = await api.login_qr_key({ cookie });
    const data = (res && res.body && res.body.data) || {};
    key = data.qrcode || data.key || null;
    if (key && data.qrcode_img) {
      const png = Buffer.from(String(data.qrcode_img).split(',')[1], 'base64');
      const file = path.join(os.tmpdir(), 'muonium-kugou-qr.png');
      fs.writeFileSync(file, png);
      console.log('\n  二维码已生成，正在打开...');
      console.log('  如果没自动弹出，手动打开这个文件：');
      console.log('  ' + file + '\n');
      openFile(file);
    }
  } catch (err) {
    console.error('\n  [x] 获取二维码失败：', (err && err.message) || err);
    console.error('      检查网络后重试。\n');
    process.exit(1);
  }

  if (!key) {
    console.error('\n  [x] 接口没有返回二维码 key。\n');
    process.exit(1);
  }

  console.log('  用手机酷狗 App 扫码，然后在手机上点「确认登录」。');
  console.log('  等待中...（3 分钟内有效，Ctrl+C 取消）\n');

  let lastHint = '';
  for (let i = 0; i < 90; i++) {
    await sleep(2000);
    let body = null;
    try {
      const res = await api.login_qr_check({ key, cookie });
      body = (res && res.body) || null;
    } catch {
      continue;
    }
    const status = body && body.data && body.data.status;

    if (status === 2 && lastHint !== 'confirm') {
      lastHint = 'confirm';
      console.log('  已扫码，请在手机上点「确认登录」…');
    } else if (status === 0) {
      console.log('\n  [x] 二维码已过期。重新运行本工具即可。\n');
      process.exit(1);
    } else if (status === 4) {
      const data = body.data || {};
      const token = data.token;
      const userid = data.userid;
      if (!token || !userid) {
        console.log('\n  [x] 登录返回成功，但没拿到 token/userid。\n');
        process.exit(1);
      }

      const session = {
        token,
        userid: String(userid),
        nickname: data.nickname || data.username || '',
        savedAt: new Date().toISOString(),
      };
      fs.writeFileSync(SESSION_FILE, JSON.stringify(session, null, 2), 'utf8');

      console.log('\n  [√] 登录成功');
      if (session.nickname) console.log('      昵称: ' + session.nickname);
      console.log('      用户 ID: ' + session.userid);
      console.log('      已写入: ' + SESSION_FILE);

      // 顺手验一下会员状态，让你知道能不能播 VIP 歌
      try {
        const cookie2 = { ...cookie, token, userid: String(userid) };
        const detail = await api.user_detail({ cookie: cookie2 });
        const d = (detail && detail.body && detail.body.data) || {};
        const vip = d.vip_type ?? d.vipType;
        const isVip = d.is_vip ?? (Number(vip) > 0);
        console.log('      会员: ' + (isVip ? '是' : '否（VIP 歌仍会取不到流）'));
      } catch {}

      console.log('\n  回到 Muonify 重新搜索即可。\n');
      process.exit(0);
    }
  }

  console.log('\n  [x] 等待超时。重新运行本工具即可。\n');
  process.exit(1);
})();
