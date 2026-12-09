/* 双语歌词合并测试：验证时间戳容差、插行位置、不误配 */
const { SourceHost } = require('../electron/source-host.js');

let pass = 0;
let fail = 0;

function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  ok   ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (extra ? '  → ' + extra : ''));
  }
}

// --- 1. 完全对齐 ---
{
  const main = ['[00:01.00]hello world', '[00:04.50]second line'].join('\n');
  const trans = ['[00:01.00]你好世界', '[00:04.50]第二行'].join('\n');
  const out = SourceHost.mergeTranslation(main, trans);
  const lines = out.split('\n');
  ok('对齐：行数翻倍', lines.length === 4, lines.length);
  ok('对齐：译文紧跟原文', lines[1] === '[00:01.00]你好世界', lines[1]);
  ok('对齐：第二组正确', lines[3] === '[00:04.50]第二行', lines[3]);
}

// --- 2. 时间戳有偏移（120ms 容差内） ---
{
  const main = '[00:02.00]original';
  const trans = '[00:02.08]译文';
  const out = SourceHost.mergeTranslation(main, trans);
  ok('容差：80ms 偏移可配对', out.split('\n').length === 2, out);
}

// --- 3. 超出容差不配对 ---
{
  const main = '[00:02.00]original';
  const trans = '[00:02.50]太远了';
  const out = SourceHost.mergeTranslation(main, trans);
  ok('容差：500ms 偏移不配对', out.split('\n').length === 1, out);
}

// --- 4. 译文比原文多（有的歌多一行说明）不产生孤立行 ---
{
  const main = ['[00:01.00]a', '[00:03.00]b'].join('\n');
  const trans = ['[00:00.50]作词：某人', '[00:01.00]甲', '[00:03.00]乙'].join('\n');
  const out = SourceHost.mergeTranslation(main, trans);
  const lines = out.split('\n');
  ok('多余译文：不追加孤立行', lines.length === 4, lines.length);
  ok('多余译文：未匹配行被丢弃', !out.includes('作词'), out);
}

// --- 5. 带逐字标签的原文保留 ---
{
  const main = '[00:01.00]<00:01.00>你<00:01.40>好';
  const trans = '[00:01.00]Hello';
  const out = SourceHost.mergeTranslation(main, trans);
  const lines = out.split('\n');
  ok('逐字：原文标签保留', lines[0].includes('<00:01.40>'), lines[0]);
  ok('逐字：译文是纯文本', lines[1] === '[00:01.00]Hello', lines[1]);
}

// --- 6. 空输入不崩 ---
{
  ok('空译文：返回原文', SourceHost.mergeTranslation('[00:01.00]a', '') === '[00:01.00]a');
  ok('空原文：返回原样', SourceHost.mergeTranslation('', '[00:01.00]a') === '');
}

// --- 7. 合并结果能被播放器的解析器识别出翻译 ---
{
  const main = ['[00:01.00]The night wipes the window', '[00:05.00]I count the city lights'].join('\n');
  const trans = ['[00:01.00]夜色把窗口擦亮', '[00:05.00]我数着城市的灯'].join('\n');
  const merged = SourceHost.mergeTranslation(main, trans);

  // 用与 lyric-parser 相同的分组规则校验
  const bag = [];
  for (const line of merged.split('\n')) {
    const m = /^\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\](.*)$/.exec(line);
    if (!m) continue;
    const t = Number(m[1]) * 60 + Number(m[2].replace(':', '.'));
    bag.push({ t: Math.round(t * 1000) / 1000, body: m[3].trim() });
  }
  const byTime = new Map();
  for (const b of bag) {
    if (!byTime.has(b.t)) byTime.set(b.t, []);
    byTime.get(b.t).push(b.body);
  }
  const paired = Array.from(byTime.values()).filter((v) => v.length > 1);
  ok('解析器视角：两组都被识别为双语', paired.length === 2, JSON.stringify(paired));
  ok('解析器视角：译文内容正确', paired[0] && paired[0][1] === '夜色把窗口擦亮', paired[0] && paired[0][1]);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
