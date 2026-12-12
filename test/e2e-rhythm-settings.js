/* 设置里出现「纯音乐自动进入节奏画面」开关，默认开 */
'use strict';
const { openApp, out } = require('./rhythm-common');

(async () => {
  const app = await openApp(9377);
  const r = await app.ev(`(async () => {
    const btn = document.querySelector('#btn-settings');
    if (btn) btn.click();
    await new Promise(r => setTimeout(r, 600));
    const rows = [...document.querySelectorAll('.modal__row')].map((x) => x.textContent || '');
    const hit = rows.find((t) => t.indexOf('纯音乐自动进入节奏画面') >= 0);
    return { hasRow: !!hit, defaultOn: MU.state.rhythmAuto !== false };
  })()`);
  out('settings', JSON.stringify(r));
  let failed = false;
  const check = (ok, label) => { if (!ok) failed = true; out(ok ? 'PASS' : 'FAIL', label); };
  check(r && r.hasRow, '设置项存在');
  check(r && r.defaultOn, '默认开启');
  await app.close();
  process.exit(failed ? 1 : 0);
})();
