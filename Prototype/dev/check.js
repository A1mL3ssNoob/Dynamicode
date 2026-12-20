// Smoke test: `node dev/check.js` — clicks through every route in headless Chrome and reports script errors.
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const CHROME = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
if (!CHROME) { console.error('找不到 Chrome，设置环境变量 CHROME 指向 chrome 可执行文件'); process.exit(2); }
const url = 'file:///' + path.resolve(__dirname, 'clicktest.html').replace(/\\/g, '/');
console.log('正在点遍所有页面，大约一到两分钟…');
const dom = execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--allow-file-access-from-files', '--virtual-time-budget=400000', '--dump-dom', url], { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 600000 });
const out = (dom.match(/<pre id="out">([\s\S]*?)<\/pre>/) || [])[1] || 'no result';
const text = out.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
console.log(text);
process.exit(/ERRORS 0\b/.test(text) && !/=false/.test(text) ? 0 : 1);
