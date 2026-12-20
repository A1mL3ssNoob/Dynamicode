// Dynamic ADE prototype — local dev server. No dependencies: `node dev/server.js`
//  - serves Prototype/ at http://localhost:5173
//  - live reload: pages reload by themselves when anything under app/ or overview.html changes
//  - feedback: notes written in the app's annotate mode are appended to Prototype/feedback.md
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FEEDBACK = path.join(ROOT, 'feedback.md');
const PORT = +process.env.PORT || 5173;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/markdown', '.json': 'application/json' };

/* ---------------------------------------------------------------- feedback.md */
// Format (one entry per block, easy to read and to tick off by hand):
// ## [ ] #3 · 2026-12-20 14:02 · #/sessions/T-140
// - 位置：.scrub-panel > .scrub-item
// - 元素：「把分页改成每页 20 条」
// - 意见：悬浮列表太窄，长输入被截断
const HEAD = '# 原型反馈\n\n在原型里按 F（或点左栏的批注按钮）进入批注模式，点任意元素写意见，会追加到这里。\n处理完把 `[ ]` 改成 `[x]`。\n';
function readFeedback() {
  if (!fs.existsSync(FEEDBACK)) return [];
  const out = [];
  for (const block of fs.readFileSync(FEEDBACK, 'utf8').split(/\n(?=## \[)/)) {
    const m = block.match(/^## \[( |x)\] #(\d+) · ([^·]+) · (.+)$/m); if (!m) continue;
    const field = (k) => ((block.match(new RegExp(`^- ${k}：(.*)$`, 'm')) || [])[1] || '').trim();
    out.push({ done: m[1] === 'x', n: +m[2], time: m[3].trim(), route: m[4].trim(), where: field('位置'), text: field('元素'), note: field('意见') });
  }
  return out;
}
function addFeedback(f) {
  const list = readFeedback();
  const n = list.reduce((a, x) => Math.max(a, x.n), 0) + 1;
  const d = new Date(); const p = (x) => String(x).padStart(2, '0');
  const time = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  const one = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const entry = `\n## [ ] #${n} · ${time} · ${one(f.route) || '#/'}\n- 位置：${one(f.where)}\n- 元素：「${one(f.text).slice(0, 80)}」\n- 意见：${one(f.note)}\n`;
  if (!fs.existsSync(FEEDBACK)) fs.writeFileSync(FEEDBACK, HEAD);
  fs.appendFileSync(FEEDBACK, entry);
  return n;
}

/* ---------------------------------------------------------------- live reload */
const clients = new Set();
let timer = null;
function changed(file) {
  if (!file || /feedback\.md$|~$|\.swp$/.test(file)) return;
  clearTimeout(timer);
  timer = setTimeout(() => { for (const res of clients) res.write(`data: ${file}\n\n`); console.log('  reload ·', file); }, 120);
}
fs.watch(path.join(ROOT, 'app'), { recursive: true }, (e, f) => changed('app/' + f));
fs.watch(path.join(ROOT, 'overview.html'), () => changed('overview.html'));

/* ---------------------------------------------------------------- server */
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__reload') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 1000\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return;
  }
  if (url.pathname === '/__feedback') {
    if (req.method === 'POST') {
      const chunks = []; req.on('data', (c) => chunks.push(c));
      req.on('end', () => { try { const n = addFeedback(JSON.parse(Buffer.concat(chunks).toString('utf8'))); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ n })); } catch (e) { res.writeHead(400); res.end(String(e)); } });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(readFeedback())); return;
  }
  let p = decodeURIComponent(url.pathname); if (p === '/') p = '/app/index.html';
  const file = path.join(ROOT, path.normalize(p));
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.stat(file, (err, st) => {
    const f = !err && st.isDirectory() ? path.join(file, 'index.html') : file;
    fs.readFile(f, (e, data) => {
      if (e) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': (TYPES[path.extname(f)] || 'application/octet-stream') + '; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(data);
    });
  });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Dynamic ADE 原型已启动`);
  console.log(`  应用      http://localhost:${PORT}/app/`);
  console.log(`  平铺总览  http://localhost:${PORT}/overview.html`);
  console.log(`  反馈记录  ${FEEDBACK}\n`);
  console.log('  改动 app/ 下的文件后页面会自动刷新。Ctrl+C 停止。\n');
});
