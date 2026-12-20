/* Dynamic ADE prototype — annotate mode + live reload.
   Only active when the page is served by dev/server.js (http://localhost:5173), never from file:// or in screenshots.
   F (or the rail button) toggles annotate mode: hover outlines an element, click it to write a note.
   Notes are appended to Prototype/feedback.md by the dev server. */
// not inside the overview's iframes: 50 live-reload connections would starve the browser's connection pool
const FB = { on: false, dev: location.protocol.startsWith('http') && !STATIC && window.top === window, list: [], target: null, pop: null, listOpen: false };

if (FB.dev) {
  // live reload: the hash route survives, in-memory demo data starts fresh
  const es = new EventSource('/__reload');
  es.onmessage = () => location.reload();

  const loadFb = () => fetch('/__feedback').then((r) => r.json()).then((x) => { FB.list = x; render(); }).catch(() => {});
  loadFb();

  // a rail button above Settings, so it never covers app content
  POST_RENDER.push(() => {
    const rail = document.querySelector('.rail'); if (!rail || rail.querySelector('.fb-btn')) return;
    const open = FB.list.filter((x) => !x.done).length;
    const b = document.createElement('button');
    b.className = 'rail-btn fb-btn' + (FB.on ? ' on' : '');
    b.dataset.tip = FB.on ? '退出批注 F' : '批注 F';
    b.innerHTML = ic('comment', 'lg') + (open ? `<span class="dot-badge fb">${open}</span>` : '');
    b.addEventListener('click', (e) => { e.stopPropagation(); fbToggle(); });
    rail.insertBefore(b, rail.querySelector('.rail-spacer').nextSibling);
    fbBar();
  });

  const hl = document.createElement('div'); hl.className = 'fb-hl'; document.body.appendChild(hl);
  const pickable = (el) => el && el.closest && !el.closest('.fb-pop, .fb-bar, .fb-btn') && el.closest('#app') && el !== document.getElementById('app');
  // pick the meaningful element: something clickable, else the nearest box with its own class
  const targetOf = (el) => el.closest('[data-go],[data-act],button,input,textarea,.card,.item,.r,.cv-card,.iss-row,.b-card,.tr-user,.tr-think,.change') || el;

  document.addEventListener('mousemove', (e) => {
    if (!FB.on || FB.pop) return;
    const el = pickable(e.target) ? targetOf(e.target) : null; FB.target = el;
    if (!el) { hl.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    Object.assign(hl.style, { display: 'block', left: r.left - 2 + 'px', top: r.top - 2 + 'px', width: r.width + 4 + 'px', height: r.height + 4 + 'px' });
  }, true);
  // capture phase: while annotating, clicks never reach the app
  document.addEventListener('click', (e) => {
    if (!FB.on || !pickable(e.target)) return;
    e.preventDefault(); e.stopPropagation();
    if (!FB.pop) fbOpen(targetOf(e.target));
  }, true);
  document.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA/.test(e.target.tagName) || e.target.isContentEditable;
    if (e.key === 'Escape' && (FB.on || FB.pop)) { e.stopPropagation(); if (FB.pop) fbClose(); else fbToggle(false); return; }
    if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'f' || e.key === 'F') && !S.modal) { e.preventDefault(); fbToggle(); }
  }, true);

  function fbToggle(v) { FB.on = v ?? !FB.on; document.body.classList.toggle('fb-on', FB.on); hl.style.display = 'none'; if (!FB.on) fbClose(); render(); }
  function fbPath(el) {
    const parts = [];
    for (let x = el; x && x.id !== 'app' && parts.length < 4; x = x.parentElement) {
      const c = [...x.classList].filter((k) => !/^(on|open|show|grow|row|col|scroll|ellipsis|muted)$/.test(k)).slice(0, 2);
      parts.unshift(x.tagName.toLowerCase() + (c.length ? '.' + c.join('.') : '') + (x.dataset.act ? `[${x.dataset.act}]` : '') + (x.dataset.go ? `[→${x.dataset.go}]` : ''));
    }
    return parts.join(' > ');
  }
  function fbOpen(el) {
    const r = el.getBoundingClientRect();
    const pop = document.createElement('div'); pop.className = 'fb-pop';
    const text = (el.innerText || el.value || el.placeholder || el.dataset.tip || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    pop.innerHTML = `<div class="fb-pop-el">${esc(text || fbPath(el).split(' > ').pop())}</div>
      <textarea rows="3" placeholder="这里哪里不对？想改成什么样？"></textarea>
      <div class="fb-pop-foot"><span class="kbd">Ctrl</span><span class="kbd">Enter</span><div class="grow"></div><button class="btn ghost" data-fb="cancel">取消</button><button class="btn primary" data-fb="save">记下</button></div>`;
    document.body.appendChild(pop);
    const w = 320, h = pop.offsetHeight || 170;
    let x = Math.min(Math.max(12, r.left), innerWidth - w - 12); let y = r.bottom + 8; if (y + h > innerHeight - 12) y = Math.max(12, r.top - h - 8);
    Object.assign(pop.style, { left: x + 'px', top: y + 'px' });
    const ta = pop.querySelector('textarea'); ta.focus();
    const save = () => {
      const note = ta.value.trim(); if (!note) { ta.focus(); return; }
      fetch('/__feedback', { method: 'POST', body: JSON.stringify({ route: location.hash || '#/', where: fbPath(el), text, note }) })
        .then((r) => r.json()).then(({ n }) => { fbClose(); toast(`已记下 #${n}，写进 feedback.md`); loadFb(); })
        .catch(() => toast('没连上原型服务，意见没保存'));
    };
    pop.addEventListener('click', (e) => { e.stopPropagation(); const a = e.target.closest('[data-fb]'); if (!a) return; if (a.dataset.fb === 'save') save(); else fbClose(); });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } });
    FB.pop = pop; hl.classList.add('locked');
  }
  function fbClose() { if (FB.pop) FB.pop.remove(); FB.pop = null; hl.classList.remove('locked'); hl.style.display = 'none'; }
  // mode bar: lives in the bottom-left corner next to the rail, lists this page's open notes
  function fbBar() {
    let bar = document.querySelector('.fb-bar');
    if (!FB.on) { if (bar) bar.remove(); return; }
    if (!bar) { bar = document.createElement('div'); bar.className = 'fb-bar'; document.body.appendChild(bar); bar.addEventListener('click', (e) => { e.stopPropagation(); const a = e.target.closest('[data-fb]'); if (!a) return; if (a.dataset.fb === 'list') { FB.listOpen = !FB.listOpen; fbBar(); } if (a.dataset.fb === 'exit') fbToggle(false); }); }
    const here = FB.list.filter((x) => !x.done && x.route === (location.hash || '#/'));
    bar.innerHTML = `${FB.listOpen && here.length ? `<div class="fb-list">${here.map((x) => `<div class="fb-li"><span class="num muted">#${x.n}</span><span>${esc(x.note)}</span></div>`).join('')}</div>` : ''}
      <div class="fb-bar-row"><span class="fb-dot"></span><b>批注中</b><button class="text-btn" data-fb="list">本页 ${here.length} 条</button><button class="text-btn" data-fb="exit">退出 <span class="kbd">Esc</span></button></div>`;
  }
}
