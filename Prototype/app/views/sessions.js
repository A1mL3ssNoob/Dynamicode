/* Dynamic ADE prototype — sessions: raw transcript (thinking, plan, tool calls), input jump bar,
   unread-first list with right-click menu (rename / read / pin / archive / delete). */

const sessRank = (x) => (x.status === 'wait' || asksOf(x.id).length ? 0 : x.status === 'run' ? 1 : 2);
const isUnreadish = (x) => x.unread || x.justRead;
function sessGroups() {
  const order = (a, b) => sessRank(a) - sessRank(b) || S.sessions.indexOf(a) - S.sessions.indexOf(b);
  const live = S.sessions.filter((x) => !x.archived);
  return {
    pinned: live.filter((x) => x.pinned).sort(order),
    unread: live.filter((x) => !x.pinned && isUnreadish(x)).sort(order),
    read: live.filter((x) => !x.pinned && !isUnreadish(x)).sort(order),
    archived: S.sessions.filter((x) => x.archived),
  };
}
function defaultSession() { const g = sessGroups(); return (g.unread[0] || g.pinned[0] || g.read[0] || g.archived[0] || {}).id; }

// Opening a session marks it read, but it keeps its place in the list until you leave it, so nothing jumps under the cursor.
ROUTE_CHANGE.push((r) => {
  const cur = r.a === 'sessions' ? (r.b && sessById(r.b) ? r.b : defaultSession()) : null;
  S.sessions.forEach((x) => { if (x.id !== cur) x.justRead = false; });
  const s = cur && sessById(cur);
  if (s && s.unread && !STATIC) { s.unread = false; s.justRead = true; }
});

function sessItem(x, sid) {
  const paused = S.paused[x.id];
  const w = x.status !== 'done' && waitLabel(x.id);
  const st = paused ? 'pause' : w ? 'wait' : x.status;
  const name = S.renaming === x.id
    ? `<input class="rename-input" id="rename-input" data-id="${x.id}" value="${esc(x.title)}" spellcheck="false">`
    : `<span class="grow ellipsis sess-title ${x.unread ? 'b' : ''}">${esc(x.title)}</span>`;
  return `<div class="item tall sess-item ${x.id === sid ? 'on' : ''}" data-go="#/sessions/${x.id}" data-ctx="sessCtx" data-id="${x.id}">
    <span class="unread-dot ${x.unread ? 'on' : ''}"></span>
    <div class="col grow" style="gap:2px">
      <div class="row">${name}<span class="tail num">${x.time}</span></div>
      <div class="row">${status(st, paused ? '已暂停' : w || x.state)}<span class="grow"></span><span class="muted ellipsis sess-model">${modelName(x.model)}</span></div>
    </div>
    <button class="item-more" data-act="menu" data-menu="sessCtx" data-id="${x.id}" data-tip="更多">${ic('more', 'sm')}</button>
  </div>`;
}
function sessList(sid) {
  const g = sessGroups();
  const sec = (label, arr, extra = '') => (arr.length ? `<div class="list-section">${label}${extra}</div>${arr.map((x) => sessItem(x, sid)).join('')}` : '');
  const arch = g.archived.length
    ? `<button class="list-section toggle" data-act="toggleArchived" data-key="sessions">已归档 ${g.archived.length}${ic(S.showArchived.sessions ? 'up' : 'down', 'xs')}</button>${S.showArchived.sessions ? g.archived.map((x) => sessItem(x, sid)).join('') : ''}`
    : '';
  return `<div class="list-head"><div class="list-title">会话</div><button class="icon-btn" data-go="#/sessions/new" data-tip="新建会话">${ic('plus')}</button></div>
    <div class="list-body scroll" data-scroll="sess-list">
      ${sec('置顶', g.pinned)}
      ${sec('未读', g.unread, `<span class="count">${g.unread.length}</span>`)}
      ${sec('已读', g.read)}
      ${arch}
    </div>`;
}

const PLAN_IC = { done: () => ic('check', 'xs'), run: () => '<span class="plan-run"></span>', todo: () => '<span class="plan-todo"></span>' };
/* How much of a session's work to show. People differ, and so does the moment:
   auto — finished rounds fold to one line, the round still running stays open so you can watch it
   io   — only what you sent and what came back; the work in between is always one line
   full — everything open, thinking and tool output included
   A session can override the default from its header; any single round can be opened or folded by hand. */
const SESS_VIEW = [['auto', '自动'], ['io', '只看输入和输出'], ['full', '全部展开']];
const sessViewOf = (sid) => S.sessView[sid] || S.set.sessView || 'auto';
function trItem(x, i, sid, mode, paused) {
  const key = `tr-${sid}-${i}`;
  switch (x.k) {
    case 'text': return `<div class="tr-text">${esc(x.text)}</div>`;
    case 'ask': { const a = askById(x.id); return a ? `<div class="ask-anchor ${S.located === a.id ? 'located' : ''}" id="anchor-${a.id}">${askCard(a, true)}</div>` : ''; }
    case 'switch': return `<div class="tr-switch">${ic('refresh', 'xs')}${esc(x.text)}</div>`;
    case 'think': {
      const open = S.open[key] ?? mode === 'full';
      return `<div class="tr-think ${open ? 'open' : ''}"><button class="tr-think-head" data-act="toggle" data-key="${key}" data-open="${open ? 1 : 0}">${ic('sparkles', 'xs')}<span>思考了 ${x.secs} 秒</span>${ic(open ? 'up' : 'down', 'xs')}</button><div class="tr-think-body">${esc(x.text)}</div></div>`;
    }
    case 'plan': return `<div class="tr-plan"><div class="tr-plan-head">${ic('list', 'xs')}更新计划</div>${x.items.map(([t, st]) => `<div class="plan-item ${st}"><span class="pi">${PLAN_IC[st]()}</span>${esc(t)}</div>`).join('')}</div>`;
    case 'tool': {
      const has = x.out || x.diff;
      const open = S.open[key] ?? (mode === 'full' ? !!has : !!x.diff);
      const run = x.running && !paused;
      let out = '';
      if (open && x.diff) out = `<div class="tr-tool-out"><div class="diff"><div class="diff-head">${ic('fileCode', 'xs')}<span class="grow ellipsis">${esc(x.arg)}</span><span class="muted">${x.meta || ''}</span></div>${x.diff.map(([k, n, code]) => `<div class="diff-line ${k}"><span class="ln">${n}</span><span class="sg">${k === 'add' ? '+' : '−'}</span><span>${esc(code)}</span></div>`).join('')}</div></div>`;
      else if (open && x.out) out = `<div class="tr-tool-out"><div class="code">${esc(x.out)}</div></div>`;
      return `<div class="tr-tool"><button class="tr-tool-head" ${has ? `data-act="toggle" data-key="${key}" data-open="${open ? 1 : 0}"` : ''}>
        <span class="bullet ${run ? 'run' : ''}" ${x.running && paused ? 'style="background:var(--text-400)"' : ''}></span><span class="verb">${x.verb}</span><span class="grow ellipsis">${esc(x.arg)}</span>
        ${run ? '<span class="spinner"></span><span class="muted">运行中</span>' : x.meta ? `<span class="muted">${esc(x.meta)}</span>` : ''}${has ? ic(open ? 'up' : 'down', 'xs') : ''}</button>${out}</div>`;
    }
    default: return '';
  }
}
// one line that stands for all the work in a round: how much thinking, how many tool calls, which files changed
function procSummary(steps, live, paused) {
  const n = (f) => steps.filter(f).length;
  const think = n(([x]) => x.k === 'think'); const tools = n(([x]) => x.k === 'tool');
  const files = new Set(steps.filter(([x]) => x.k === 'tool' && /Edit|Write/.test(x.verb)).map(([x]) => x.arg)).size;
  const parts = [think && `思考 ${think} 次`, tools && `工具 ${tools} 次`, files && `改了 ${files} 个文件`, n(([x]) => x.k === 'switch') && '换了模型'].filter(Boolean);
  const cur = live && [...steps].reverse().find(([x]) => x.k === 'tool' && x.running);
  if (live && !paused) return `<span class="spinner"></span><span class="tr-proc-t">正在工作${cur ? ` · ${cur[0].verb} ${esc(cur[0].arg)}` : ''}</span><span class="muted">${parts.join(' · ')}</span>`;
  return `<span class="tr-proc-ic">${ic('layers', 'xs')}</span><span class="tr-proc-t">工作过程</span><span class="muted">${parts.join(' · ') || '无'}</span>`;
}
function transcriptHtml(sid, paused) {
  const tr = S.transcripts[sid] || [];
  const mode = sessViewOf(sid); const s = sessById(sid) || {};
  // split into rounds: one thing you sent, then everything until the next
  const rounds = [];
  tr.forEach((x, i) => { if (x.k === 'user' || !rounds.length) rounds.push({ input: x.k === 'user' ? [x, i] : null, rest: [] }); if (x.k !== 'user') rounds[rounds.length - 1].rest.push([x, i]); });
  let u = 0;
  return rounds.map((r, ri) => {
    let input = '';
    if (r.input) { const [x] = r.input; input = `${x.via ? `<div class="tr-via">${ic('fork', 'xs')}主 Bot 转来你的原话</div>` : ''}<div class="tr-user" data-u="${u++}" id="u-${sid}-${u - 1}">${esc(x.text)}</div>`; }
    // the Bot's brief travels with your words; folded unless everything is open
    const brief = r.rest.find(([x]) => x.k === 'brief');
    if (brief) {
      const d = S.dispatch[brief[0].task]; const bk = `brief-${sid}`; const bo = S.open[bk] ?? mode === 'full';
      if (d) input += `<div class="tr-brief ask-anchor ${S.located === 'brief' ? 'located' : ''} ${bo ? '' : 'folded'}" id="anchor-brief"><button class="tr-brief-head" data-act="toggle" data-key="${bk}" data-open="${bo ? 1 : 0}">${ic('bot', 'xs')}主 Bot 的交接摘要<span class="muted"> · ${esc(d.reason)}</span><span class="grow"></span>${ic(bo ? 'up' : 'down', 'xs')}</button>${bo ? `<ul>${d.summary.map((y) => `<li>${esc(y)}</li>`).join('')}</ul>` : ''}</div>`;
    }
    const body = r.rest.filter(([x]) => x.k !== 'brief');
    // what came back: the last thing it said, and anything it needs from you. Everything else is the work.
    const lastText = [...body].reverse().find(([x]) => x.k === 'text');
    const isOut = ([x, i]) => x.k === 'ask' || (lastText && i === lastText[1]);
    const steps = body.filter((e) => !isOut(e));
    const outs = body.filter(isOut);
    const live = ri === rounds.length - 1 && s.status !== 'done' && steps.some(([x]) => x.k === 'tool' && x.running);
    let proc = '';
    if (steps.length) {
      const pk = `proc-${sid}-${ri}`;
      const open = S.open[pk] ?? (mode === 'full' || (mode === 'auto' && live));
      proc = `<div class="tr-proc ${open ? 'open' : ''}"><button class="tr-proc-head" data-act="toggle" data-key="${pk}" data-open="${open ? 1 : 0}">${procSummary(steps, live, paused)}<span class="grow"></span>${ic(open ? 'up' : 'down', 'xs')}</button>
        ${open ? `<div class="tr-proc-body">${steps.map(([x, i]) => trItem(x, i, sid, mode, paused)).join('')}</div>` : ''}</div>`;
    }
    return input + proc + outs.map(([x, i]) => trItem(x, i, sid, mode, paused)).join('');
  }).join('');
}
// Codex-style jump bar: one tick per thing you typed. Hover shows the list; click jumps there.
function scrubberHtml(sid) {
  const inputs = (S.transcripts[sid] || []).filter((x) => x.k === 'user');
  if (inputs.length < 2) return '';
  return `<div class="scrub ${qs.get('scrub') ? 'show' : ''}" data-sid="${sid}">
    <div class="scrub-ticks">${inputs.map((_, i) => `<i data-u="${i}"></i>`).join('')}</div>
    <div class="scrub-panel">${inputs.map((x, i) => `<button class="scrub-item" data-act="scrubGo" data-u="${i}"><span class="n">${i + 1}</span><span class="t">${esc(x.text)}</span></button>`).join('')}</div>
  </div>`;
}
ROUTE_CHANGE.push(() => { S.located = null; });
// 在线程中查看 / 会话原文: land on the exact card, with what led up to it visible above
POST_RENDER.push(() => {
  if (!S.jumpTo) return;
  const el = document.getElementById('anchor-' + S.jumpTo); const sc = el && el.closest('.scroll'); S.located = S.jumpTo; S.jumpTo = null;
  if (!el || !sc) return;
  el.classList.add('located');
  sc.scrollTop = Math.max(0, sc.scrollTop + el.getBoundingClientRect().top - sc.getBoundingClientRect().top - sc.clientHeight * 0.3);
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
});
POST_RENDER.push((r) => {
  const box = document.querySelector('.scrub'); if (!box) return;
  const sc = document.querySelector('[data-scroll^="tr-"]'); if (!sc) return;
  const ticks = [...box.querySelectorAll('.scrub-ticks i')];
  const msgs = [...sc.querySelectorAll('.tr-user[data-u]')];
  const H = box.querySelector('.scrub-ticks').clientHeight;
  const total = Math.max(1, sc.scrollHeight - 1);
  msgs.forEach((m, i) => { if (ticks[i]) ticks[i].style.top = Math.round((m.offsetTop / total) * (H - 4)) + 'px'; });
  const mark = () => {
    let cur = 0; msgs.forEach((m, i) => { if (m.offsetTop <= sc.scrollTop + 80) cur = i; });
    ticks.forEach((t, i) => t.classList.toggle('on', i === cur));
    box.querySelectorAll('.scrub-item').forEach((t, i) => t.classList.toggle('on', i === cur));
  };
  mark(); sc.onscroll = mark;
});

function viewSessions(r) {
  const sid = r.b && sessById(r.b) ? r.b : defaultSession();
  const s = sessById(sid);
  const paused = S.paused[sid];
  const w = s.status !== 'done' && waitLabel(sid);
  const st = paused ? 'pause' : w ? 'wait' : s.status;
  const head = `<div class="main-head bordered">
      <span class="head-title ellipsis" style="max-width:340px">${esc(s.title)}</span>${status(st, paused ? '已暂停' : w || (s.status === 'run' ? '运行中' : s.status === 'wait' ? '等你处理' : '已结束'))}
      ${s.archived ? `<span class="tag">已归档</span>` : ''}
      ${s.thread ? `<button class="tag outline" data-go="#/task/${s.thread}" data-tip="这个会话属于的线程" style="cursor:pointer">${ic('fork', 'xs')}${s.thread} ${esc((taskById(s.thread) || {}).title || '')}</button>` : ''}
      <button class="tag outline" data-go="#/devices/${s.device}" style="cursor:pointer">${ic(s.device === 'win-desk' ? 'monitor' : 'server', 'xs')}${s.device}</button>
      <div class="grow"></div>
      ${sel('sessView', (SESS_VIEW.find((v) => v[0] === sessViewOf(sid)) || SESS_VIEW[0])[1], `data-id="${sid}" data-tip="这个会话显示多少过程"`, 'ghost')}
      ${s.archived ? `<button class="btn" data-act="sessArchive" data-id="${sid}">移出归档</button>` : ''}
      ${s.status !== 'done' ? `<button class="icon-btn" data-act="pause" data-id="${sid}" data-tip="${paused ? '继续' : '暂停'}">${ic(paused ? 'play' : 'pause')}</button><button class="icon-btn" data-act="modal" data-modal="stop" data-id="${sid}" data-tip="结束会话">${ic('stop')}</button>` : ''}
      <button class="icon-btn" data-act="menu" data-menu="sessCtx" data-id="${sid}" data-tip="更多">${ic('more')}</button></div>`;
  const banner = paused ? `<div style="max-width:820px;margin:0 auto 10px;padding:0 28px;width:100%"><div class="card row" style="padding:10px 14px"><span style="color:var(--text-300)">${ic('pause', 'sm')}</span><span class="grow">会话已暂停，正在执行的命令已挂起。</span><button class="btn primary" data-act="pause" data-id="${sid}">继续</button></div></div>` : '';
  const main = `${head}
    <div class="main-body scroll" data-scroll="tr-${sid}" data-stick><div class="transcript">${transcriptHtml(sid, paused)}${S.typing === 'sess-' + sid ? '<div class="tr-think"><div class="tr-think-head live"><span class="spinner"></span><span>正在思考</span></div></div>' : ''}</div></div>
    ${scrubberHtml(sid)}
    ${banner}
    <div style="padding:0 4px">${composer('sess-' + sid, s.status === 'done' ? '会话已结束，发消息会重新打开' : '继续这个会话', sel('sessModel', modelName(s.model), `data-id="${sid}"`, 'boxed') + sel('sessDevice', s.device, `data-id="${sid}"`, 'boxed'))}</div>`;
  return { rail: 'sessions', list: sessList(sid), main };
}
// 会话 + : start a raw CLI run yourself — pick model, device and project, say what to do. (Requests for the Bot go in 对话.)
function viewNewSession() {
  const n = S.ns; const h = new Date().getHours();
  const hello = h < 6 ? '夜深了' : h < 12 ? '早上好' : h < 18 ? '下午好' : '晚上好';
  const main = `<div class="main-head"><div class="grow"></div></div>
    <div class="greet">
      <h1><span class="logo" style="margin:0;width:40px;height:40px;border-radius:11px">${LOGO}</span>${hello}，今天想做什么？</h1>
      ${composer('newsess', '描述要做的事，会直接开一个会话', `<button class="tool" data-act="menu" data-menu="attach">${ic('plus', 'sm')}</button>${sel('nsProj', esc(projById(n.project).name))}`, { rows: 2, right: sel('nsDev', n.device) + sel('nsModel', modelName(n.model)) })}
      <div class="quick">${[['code', '开发新功能'], ['alert', '修一个 bug'], ['okCircle', '补测试'], ['refresh', '重构']].map(([i, l]) => `<button class="btn" data-act="nsQuick" data-v="${l}">${ic(i, 'sm')}${l}</button>`).join('')}</div>
    </div>`;
  return { rail: 'sessions', list: sessList(null), main };
}
VIEWS.sessions = (r) => (r.b === 'new' ? viewNewSession(r) : viewSessions(r));
MENU_EXT.nsModel = { items: (m, item) => MODELS.map((x) => item(x.id, x.name, { check: S.ns.model === x.id })).join(''), pick(val) { S.ns.model = val; } };
MENU_EXT.nsDev = { items: (m, item) => S.devices.filter((d) => d.status !== 'offline').map((d) => item(d.id, d.name, { check: S.ns.device === d.id })).join(''), pick(val) { S.ns.device = val; } };
MENU_EXT.nsProj = { items: (m, item) => S.projects.map((p) => item(p.id, p.name, { check: S.ns.project === p.id })).join(''), pick(val) { S.ns.project = val; } };
SEND_EXT.newsess = (key, text) => {
  const n = S.ns; const sid = 'S-' + S.nextSess++; S.drafts[key] = '';
  S.sessions.unshift({ id: sid, title: `${sid} ${text.replace(/\s+/g, ' ').slice(0, 14)}`, model: n.model, device: n.device, project: n.project, status: 'run', time: now(), state: '刚开始' });
  S.transcripts[sid] = [{ k: 'user', text }, { k: 'think', secs: 2, text: `先看「${projById(n.project).name}」的代码结构，再动手。` }, { k: 'tool', verb: 'Read', arg: 'README.md', running: true }];
  go('#/sessions/' + sid);
};
Object.assign(ACT, { nsQuick(el) { S.drafts.newsess = { 开发新功能: '给订单列表加一个按状态筛选的功能', '修一个 bug': '订单详情页偶尔白屏，查一下原因', 补测试: '给订单服务补上分页相关的单元测试', 重构: '把 OrderList 里的数据请求抽成 hook' }[el.dataset.v]; render(); const t = document.getElementById('cmp-newsess'); if (t) { t.focus(); t.selectionStart = t.value.length; } } });

function sendSession(sid, text) {
  const tr = (S.transcripts[sid] = S.transcripts[sid] || []);
  const s = sessById(sid);
  tr.forEach((x) => { if (x.running) { x.running = false; x.meta = '完成'; } });
  tr.push({ k: 'user', text });
  if (s.status === 'done') { s.status = 'run'; s.state = '重新打开'; }
  s.archived = false;
  S.drafts['sess-' + sid] = ''; S.typing = 'sess-' + sid; S.stick = 'tr-' + sid; render();
  setTimeout(() => {
    S.typing = null;
    tr.push({ k: 'think', secs: 2, text: `用户要求：${text.slice(0, 40)}。先找到相关文件，改完跑一遍测试。` }, { k: 'text', text: '好的，按这个改。' }, { k: 'tool', verb: 'Edit', arg: 'apps/mobile/src/order/OrderList.tsx', running: true });
    s.time = now(); s.state = '按你的要求修改'; S.stick = 'tr-' + sid; render();
  }, 1100);
}

/* ---- right-click / more menu ---- */
MENU_EXT.sessCtx = {
  items(m, item) {
    const s = sessById(m.id); if (!s) return '';
    return item('rename', '重命名', { icon: 'edit' })
      + item('read', s.unread ? '标记为已读' : '标记为未读', { icon: 'eye' })
      + item('pin', s.pinned ? '取消置顶' : '置顶', { icon: 'pin' })
      + item('archive', s.archived ? '移出归档' : '归档', { icon: 'archive' })
      + '<div class="menu-sep"></div>'
      + item('copy', '复制会话 ID', { icon: 'copy' })
      + item('handoff', '查看交接包', { icon: 'package' })
      + (s.thread ? item('task', `查看所属线程 ${s.thread}`, { icon: 'fork' }) : '')
      + '<div class="menu-sep"></div>'
      + item('delete', '删除', { icon: 'trash', danger: true });
  },
  pick(val, m) {
    const s = sessById(m.id);
    switch (val) {
      case 'rename': S.renaming = s.id; setTimeout(() => { const el = document.getElementById('rename-input'); if (el) { el.focus(); el.select(); } }, 0); break;
      case 'read': s.unread = !s.unread; s.justRead = false; toast(s.unread ? '已标记为未读' : '已标记为已读'); break;
      case 'pin': s.pinned = !s.pinned; toast(s.pinned ? '已置顶' : '已取消置顶'); break;
      case 'archive': archiveSession(s); break;
      case 'copy': navigator.clipboard?.writeText(s.id).catch(() => {}); toast(`已复制 ${s.id}`); break;
      case 'handoff': openModal('handoff', { id: s.id }); break;
      case 'task': go('#/task/' + s.id); break;
      case 'delete': openModal('delSession', { id: s.id }); break;
    }
  },
};
function archiveSession(s) {
  s.archived = !s.archived; if (s.archived) { s.pinned = false; s.unread = false; }
  toast(s.archived ? `已归档「${s.title}」` : '已移出归档', s.archived ? { label: '撤销', fn: () => { s.archived = false; render(); } } : null);
}
MODAL_EXT.delSession = (m, wrap) => {
  const s = sessById(m.id);
  return wrap('删除这个会话？', `<p style="margin:0;color:var(--text-200)">「${esc(s.title)}」的记录会被删除，分支和 PR 不受影响。只想让它别出现在列表里，可以用归档。</p>`,
    `<button class="btn" data-act="closeModal">取消</button><button class="btn" data-act="sessArchive" data-id="${s.id}" data-close="1">改为归档</button><button class="btn danger-fill" data-act="sessDelete" data-id="${s.id}">删除</button>`);
};

function commitRename(el, save) {
  const s = sessById(el.dataset.id); if (!s) return;
  const v = el.value.trim();
  S.renaming = null;
  if (save && v && v !== s.title) { s.title = v; toast('已重命名'); } else render();
}
document.addEventListener('keydown', (e) => {
  if (e.target.id !== 'rename-input') return;
  if (e.key === 'Enter') { e.preventDefault(); commitRename(e.target, true); }
  if (e.key === 'Escape') { e.preventDefault(); commitRename(e.target, false); }
});
document.addEventListener('focusout', (e) => { if (e.target.id === 'rename-input' && S.renaming) commitRename(e.target, true); });

Object.assign(ACT, {
  toggleArchived(el) { const k = el.dataset.key; S.showArchived[k] = !S.showArchived[k]; render(); },
  sessArchive(el) { const s = sessById(el.dataset.id); if (el.dataset.close) S.modal = null; archiveSession(s); },
  sessDelete(el) {
    const id = el.dataset.id; S.sessions = S.sessions.filter((x) => x.id !== id); S.modal = null;
    if (route().b === id) go('#/sessions/' + defaultSession());
    toast('会话已删除');
  },
  scrubGo(el) {
    const sc = document.querySelector('[data-scroll^="tr-"]'); const m = sc && sc.querySelector(`.tr-user[data-u="${el.dataset.u}"]`); if (!m) return;
    sc.scrollTo({ top: m.offsetTop - 16, behavior: 'smooth' });
    m.classList.remove('flash'); void m.offsetWidth; m.classList.add('flash');
  },
  pause(el) { const id = el.dataset.id; S.paused[id] = !S.paused[id]; toast(S.paused[id] ? '会话已暂停' : '会话继续运行'); },
  stopSession(el) { const s = sessById(el.dataset.id); s.status = 'done'; s.state = '你结束了会话'; S.paused[s.id] = false; (S.transcripts[s.id] || []).forEach((x) => { if (x.running) { x.running = false; x.meta = '已中止'; } }); S.modal = null; toast('会话已结束，分支已保留'); },
});

MENU_EXT.sessView = {
  items(m, item) { const cur = sessViewOf(m.id); return SESS_VIEW.map(([k, l]) => item(k, k === 'auto' ? '自动：做完的收起，在做的展开' : l, { check: cur === k })).join('') + '<div class="menu-sep"></div>' + item('default', '把当前方式设为所有会话的默认'); },
  pick(val, m) {
    if (val === 'default') { S.set.sessView = sessViewOf(m.id); delete S.sessView[m.id]; toast(`所有会话默认「${SESS_VIEW.find((v) => v[0] === S.set.sessView)[1]}」`); return; }
    S.sessView[m.id] = val;
    // switching the mode resets hand-opened rounds in this session so the new mode shows cleanly
    Object.keys(S.open).forEach((k) => { if (k.startsWith(`proc-${m.id}-`) || k.startsWith(`tr-${m.id}-`) || k === `brief-${m.id}`) delete S.open[k]; });
  },
};
