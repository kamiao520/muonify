/* 把 UTF-8 母本 update-muonify.txt 编译成 cmd 能正确解析的 GBK 版 update-muonify.bat。
   用法：node tools/build-update-bat.js */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const iconv = require('iconv-lite');

const dir = __dirname;
const srcPath = path.join(dir, 'update-muonify.txt');
const outPath = path.join(dir, 'update-muonify.bat');

let text = fs.readFileSync(srcPath, 'utf8');
text = text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
if (!text.endsWith('\r\n')) text += '\r\n';

const buf = iconv.encode(text, 'gbk');
// 两个问号说明有字符在 GBK 里不存在，宁可报错也别悄悄写成 '?'
if (buf.toString('binary').includes('??')) {
  const bad = [...text].filter((ch) => iconv.encode(ch, 'gbk').toString('utf8') === '?');
  throw new Error('GBK 编码不了的字符: ' + JSON.stringify(bad.slice(0, 10)));
}

fs.writeFileSync(outPath, buf);
console.log(`built ${path.basename(outPath)} ${buf.length} bytes (gbk, crlf)`);
