/* Dynamic ADE prototype — chat, new chat, task detail. Loaded as a classic script; shares globals with core.js. */
/* ------------------------------------------------------------------ chat */
function stepsFor(m) {
  const t = taskById(m.task);
  return m.steps.map(([label, st]) => {
    let s = st;
    if (t && t.status === 'done') s = 'done';
    if (t && t.id === 'T-139' && S.approvals['ap-128'].state === 'rejected' && st === 'wait') s = 'run';
    const icon = s === 'done' ? ic('check', 'sm') : s === 'run' ? '<span class="spinner"></span>' : s === 'wait' ? `<span style="color:var(--warn)">${ic('clock', 'sm')}</span>` : '';
    return `<div class="step ${s}"><span class="si">${icon}</span>${esc(label)}</div>`;
  }).join('');
}
function taskCard(m) {
  const t = taskById(m.task); if (!t) return '';
  const btns = t.id === 'T-139'
    ? `<button class="btn" data-go="#/proto/p/login">${ic('eye', 'sm')}查看原型</button><button class="btn ghost" data-go="#/task/${t.id}">查看线程${ic('right', 'xs')}</button>`
    : `<button class="btn" data-go="#/task/${t.id}">${ic('fork', 'sm')}查看线程</button>`;
  return `<div class="card task-card">
    <div class="tc-head"><div class="tile">${ic(t.status === 'done' ? 'okCircle' : 'fileCode')}</div>
      <div class="col grow"><span class="card-title ellipsis">${t.id} ${esc(t.title)}</span><span class="muted ellipsis">${threadWho(t)} · ${esc(threadNow(t.id))}</span></div>
      ${status(t.status)}</div>
    <div class="steps">${stepsFor(m)}</div>
    <div class="tc-foot">${btns}<div class="grow"></div><div style="width:120px">${meter(t.progress, t.status === 'run' ? 'accent' : t.status === 'done' ? 'done' : '')}</div></div>
  </div>`;
}
function approvalCard(m) {
  const a = S.approvals[m.id];
  if (a.state === 'approved') return `<div class="resolved">${ic('okCircle', 'sm')}你在 ${a.time} 批准了合并，PR #128 已合并到 main</div>`;
  if (a.state === 'rejected') return `<div class="resolved no">${ic('xCircle', 'sm')}你在 ${a.time} 拒绝了合并，T-139 回到修改中</div>`;
  return `<div class="card approval">
    <div class="ap-head"><span style="color:var(--warn)">${ic('shield')}</span><span class="card-title grow">${esc(m.title)}</span><span class="tag">L2 · 需要你批准</span></div>
    <div class="ap-body">${esc(m.body)}</div>
    <div class="ap-foot">${m.id === 'ap-128' ? ciChip(128) + reviewChip(128) : ''}<button class="btn primary" data-act="approve" data-id="${m.id}">批准合并</button><button class="btn" data-go="#/proto/p/login">先看改动</button><div class="grow"></div><button class="btn ghost danger" data-act="reject" data-id="${m.id}">拒绝</button></div>
  </div>`;
}
function message(m) {
  switch (m.k) {
    case 'day': return `<div class="day">${m.text}</div>`;
    case 'user': return `<div class="msg-user">${esc(m.text)}</div>`;
    case 'bot': return `<div class="msg-bot"><div class="msg-meta"><span class="av bot sm">${ic('bot')}</span><b>主 Bot</b><span class="faint num">${m.time}</span></div><div class="msg-text">${esc(m.text)}</div></div>`;
    case 'task': return taskCard(m);
    case 'approval': return approvalCard(m);
    case 'dispatch': return dispatchCard(m);
    case 'fork': return `<button class="fork" data-go="#/task/${m.task}">${ic('fork', 'sm')}${esc(m.text)}${ic('right', 'xs')}</button>`;
    default: return '';
  }
}
function composer(key, placeholder, barLeft, opts = {}) {
  const v = S.drafts[key] || '';
  return `<div class="composer-wrap"><div class="composer">
    <textarea id="cmp-${key}" data-draft="${key}" rows="${opts.rows || 1}" placeholder="${placeholder}">${esc(v)}</textarea>
    <div class="bar">${barLeft}<div class="grow"></div>${opts.right || ''}<button class="send ${v.trim() ? '' : 'off'}" data-act="send" data-key="${key}" data-tip="发送 Enter">${ic('arrowUp', 'sm')}</button></div>
  </div></div>`;
}
const chatModelLabel = () => (S.chatModel === 'auto' ? '自动选择模型' : modelName(S.chatModel));
/* ------------------------------------------------------------ needs you
   Anything only you can do — approve, sign in, hand over a secret, make a call — is pulled out of the task list.
   The same card shows here (all of them) and inline in the session that is waiting on it. */
const ASK_KIND = { approve: ['shield', '批准', '批准'], login: ['login', '登录', '登录'], secret: ['key', '密钥', '提供密钥'], decide: ['flag', '决策', '做决定'] };
const askById = (id) => S.asks.find((a) => a.id === id);
const askPending = (a) => (a.kind === 'approve' ? S.approvals[a.id] && S.approvals[a.id].state === 'pending' : !a.done);
const pendingAsks = () => S.asks.filter(askPending);
const asksOf = (id) => pendingAsks().filter((a) => a.task === id || a.session === id);
// a thread or session that is waiting on you shows why, instead of a generic "running"
function waitLabel(id) { const a = asksOf(id); return a.length > 1 ? `等你处理 ${a.length} 件事` : a.length ? `等你${ASK_KIND[a[0].kind][2]}` : ''; }
function askBody(a, where) {
  const sfx = where === 'panel' ? '' : '-' + where[0];
  const gate = mergeGate(a);
  if (a.kind === 'approve') return `${a.ci || a.review ? `<div class="ask-ci">${a.ci ? ciChip(a.ci) : ''}${a.review ? reviewChip(a.review) : ''}</div>` : ''}<div class="ask-acts">${gate.ok ? `<button class="btn primary" data-act="approve" data-id="${a.id}">批准合并</button>` : `<button class="btn primary" disabled data-tip="CI 和审查都通过后才能合并">${gate.label}</button>`}<button class="btn" data-go="#/proto/p/login">先看改动</button><div class="grow"></div><button class="btn ghost danger" data-act="reject" data-id="${a.id}">拒绝</button></div>`;
  if (a.kind === 'login') return a.opening
    ? `<div class="ask-acts"><span class="spinner"></span><span class="grow muted">已在 ${a.where} 打开登录页</span><button class="btn primary" data-act="askLoginDone" data-id="${a.id}">我登录好了</button></div>`
    : `<div class="ask-acts"><button class="btn primary" data-act="askLogin" data-id="${a.id}">${ic('login', 'sm')}在 ${a.where} 上登录</button><div class="grow"></div><button class="btn ghost" data-act="askSkip" data-id="${a.id}">先跳过</button></div>`;
  if (a.kind === 'secret') return `<div class="ask-secret"><span class="mono ask-key">${a.key}</span><input class="input mono" type="password" id="sec-${a.id}${sfx}" data-secret="${a.id}" placeholder="粘贴值" autocomplete="off" spellcheck="false"><button class="btn primary" data-act="askSecret" data-id="${a.id}">保存</button></div>
    <div class="ask-note">${ic('shield', 'xs')}只存进「${esc(projById(a.project).name)}」的密钥库</div>`;
  if (a.kind === 'decide') return `<div class="ask-opts">${a.options.map(([k, l, d]) => `<button class="ask-opt ${k === a.rec ? 'rec' : ''}" data-act="askDecide" data-id="${a.id}" data-v="${k}"><span class="grow"><b>${esc(l)}</b><span class="muted">${esc(d)}</span></span>${ic('right', 'xs')}</button>`).join('')}</div>
    <div class="ask-acts"><button class="btn ghost" data-act="askTalk" data-id="${a.id}">都不对，我来说</button></div>`;
  return '';
}
/* One shape everywhere, built for a glance: kind · thread → the question → three one-line facts → the action.
   Whatever doesn't fit in a line sits one click away: 看背景 (the Bot's fuller account), the thread, the raw session.
   where: 'panel' (right column) | 'thread' (inline in the thread page) | 'session' (inline in the raw run) */
function askCard(a, where, collapsed) {
  where = where === true ? 'session' : where || 'panel';
  const [icon, label] = ASK_KIND[a.kind];
  const t = taskById(a.task) || {};
  if (!askPending(a)) {
    const done = a.kind === 'approve' ? (S.approvals[a.id].state === 'approved' ? `你在 ${S.approvals[a.id].time} 批准了合并` : `你在 ${S.approvals[a.id].time} 拒绝了合并`) : a.result;
    return where === 'panel' ? '' : `<div class="resolved">${ic('okCircle', 'sm')}${esc(done)}</div>`;
  }
  if (collapsed) return `<button class="ask-card ask-mini ${a.kind}" data-act="askOpen" data-id="${a.id}">
    <div class="ask-head"><span class="ask-ic">${ic(icon, 'sm')}</span><span class="ask-kind">${label}</span><span class="ask-task ellipsis">${a.task} ${esc(t.title || '')}</span><span class="grow"></span><span class="muted num">${a.time}</span></div>
    <div class="ask-mini-title"><span class="ellipsis grow">${esc(a.title)}</span>${ic('down', 'xs')}</div>
  </button>`;
  const head = where === 'panel'
    ? `<div class="ask-head"><span class="ask-ic">${ic(icon, 'sm')}</span><span class="ask-kind">${label}</span><button class="ask-task ellipsis" data-act="askTrace" data-id="${a.id}" data-tip="在线程中查看">${a.task} ${esc(t.title || '')}</button><span class="grow"></span><span class="muted num">${a.time}</span></div>`
    : `<div class="ask-head"><span class="ask-ic">${ic(icon, 'sm')}</span><span class="ask-kind">需要你${label}</span><span class="grow"></span><span class="muted num">${a.time}</span></div>`;
  const facts = where === 'session' ? `<div class="ask-why">${esc(a.detail || a.why)}</div>`
    : `<div class="ask-sum">${[['进展', a.doing], ['原因', a.why], ['之后', a.after]].filter((x) => x[1]).map(([k, v]) => `<div class="ask-fact"><b>${k}</b><span>${esc(v)}</span></div>`).join('')}</div>`;
  const open = !!S.open['ctx-' + a.id];
  const more = (l1, l2) => `<button class="text-btn" data-act="toggle" data-key="ctx-${a.id}" data-open="${open ? 1 : 0}">${ic(open ? 'up' : 'down', 'xs')}${open ? l2 : l1}</button>`;
  let foot = '';
  if (where === 'panel') foot = `<div class="ask-trace">${more('看背景', '收起背景')}<div class="grow"></div><button class="text-btn" data-act="askTrace" data-id="${a.id}">在线程中查看${ic('arrowRight', 'xs')}</button></div>${open ? background(a) : ''}`;
  if (where === 'thread') foot = `<div class="ask-trace">${more('看细节', '收起细节')}<div class="grow"></div>${a.session ? `<button class="text-btn" data-act="askRaw" data-id="${a.id}">${ic('sessions', 'xs')}会话原文</button>` : ''}</div>${open ? `<div class="lead-up"><p class="ask-detail">${esc(a.detail)}</p></div>` : ''}`;
  return `<div class="ask-card ${a.kind}">${head}<div class="ask-title">${esc(a.title)}</div>${facts}${askBody(a, where)}${foot}</div>`;
}
// 看背景: the Bot's fuller account, then the last few things the thread did before it stopped to ask
function background(a) {
  const tl = timelineFor(taskById(a.task)); let i = tl.findIndex((x) => x.ask === a.id); if (i < 0) i = tl.length;
  const prev = tl.slice(0, i).filter((x) => !x.ask).slice(-3);
  return `<div class="lead-up"><p class="ask-detail">${esc(a.detail || a.why)}</p>${prev.map((x) => `<div class="lu"><span class="lu-k lu-time num">${x.time}</span><span class="lu-t">${esc(x.title)}</span></div>`).join('')}</div>`;
}
// what a thread is doing right now, in plain words (never a raw tool call — that's what sessions are for)
function threadNow(id) {
  const t = taskById(id) || {}; const w = waitLabel(id);
  if (w) return w;
  if (S.paused[id]) return '已暂停';
  if (t.status === 'done') return t.pr ? `已合并 PR #${t.pr}` : '已完成';
  const tl = timelineFor(t).filter((x) => !x.ask); const last = tl[tl.length - 1];
  return last ? last.title : '';
}
const threadDot = (id) => { const t = taskById(id) || {}; return S.paused[id] ? 'pause' : waitLabel(id) ? 'wait' : t.status === 'done' ? 'done' : 'run'; };
const threadWho = (t) => ((t.sessions || []).length ? modelName((activeSession(t.id) || t).model) : '主 Bot');
function threadRow(t) {
  const d = threadDot(t.id);
  return `<button class="th-row" data-go="#/task/${t.id}">
    <span class="th-dot ${d}"></span>
    <span class="col grow" style="gap:1px"><span class="row"><span class="th-title ellipsis grow">${t.id} ${esc(t.title)}</span><span class="th-model">${threadWho(t)}</span></span>
    <span class="th-now ellipsis ${d}">${esc(threadNow(t.id))}</span></span>
  </button>`;
}
// Mira / Orca style: one line per thread, small, always somewhere on screen
function threadList() {
  const live = S.tasks.filter((t) => t.status !== 'done').sort((a, b) => (waitLabel(b.id) ? 1 : 0) - (waitLabel(a.id) ? 1 : 0));
  const done = S.tasks.filter((t) => t.status === 'done' && !t.archived);
  const open = !!S.open['th-done'];
  return `<div class="needs-head" style="margin-top:22px"><span>线程</span><span class="muted" style="font-weight:400">${live.length} 个在跑</span></div>
    <div class="threads">${live.map(threadRow).join('') || '<div class="needs-empty">没有在跑的线程</div>'}
      ${done.length ? `<button class="th-more" data-act="toggle" data-key="th-done" data-open="${open ? 1 : 0}">已完成 ${done.length}${ic(open ? 'up' : 'down', 'xs')}</button>${open ? done.map(threadRow).join('') : ''}` : ''}
    </div>`;
}
// when the side panel is closed, threads collapse into a strip above the composer
function threadStrip() {
  const asks = pendingAsks().length; const live = S.tasks.filter((t) => t.status !== 'done');
  if (!asks && !live.length) return '';
  return `<div class="th-strip">${asks ? `<button class="th-chip need" data-act="togglePanel" data-view="chat">${ic('target', 'xs')}需要你 ${asks}</button>` : ''}${live.slice(0, 4).map((t) => `<button class="th-chip" data-go="#/task/${t.id}" data-tip="${esc(threadNow(t.id))}"><span class="th-dot ${threadDot(t.id)}"></span>${t.id}<span class="muted ellipsis">${esc(threadNow(t.id))}</span></button>`).join('')}${live.length > 4 ? `<button class="th-chip" data-act="togglePanel" data-view="chat">+${live.length - 4}</button>` : ''}</div>`;
}
function dispatchCard(m) {
  const t = taskById(m.task) || {}; const d = S.dispatch[m.task] || {};
  const open = !!S.open['dp-' + m.task]; const dot = threadDot(m.task);
  const pj = taskProject(t);
  const who = `${pj ? esc(pj.name) + ' · ' : ''}${(t.sessions || []).length ? `${modelName(t.model)} · ${t.device}` : '主 Bot 直接处理'}`;
  return `<div class="dispatch">
    <div class="dp-head"><span class="dp-ic">${ic('fork', 'sm')}</span>
      <div class="col grow" style="gap:1px"><span class="dp-title ellipsis">新线程 ${m.task} ${esc(t.title || '')}</span><span class="muted ellipsis">${who}${d.reason ? ` · ${esc(d.reason)}` : ''}</span></div>
      <button class="btn" data-go="#/task/${m.task}">打开</button></div>
    <div class="dp-quote">${esc(m.quote)}</div>
    ${open && d.summary ? `<ul class="dp-brief">${d.summary.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    <div class="dp-foot"><button class="text-btn" data-act="toggle" data-key="dp-${m.task}" data-open="${open ? 1 : 0}">${ic(open ? 'up' : 'down', 'xs')}交接摘要</button><div class="grow"></div><span class="th-dot ${dot}"></span><span class="th-now ellipsis ${dot}">${esc(threadNow(m.task))}</span></div>
  </div>`;
}
function taskBoard() {
  const asks = pendingAsks();
  const openId = asks.some((a) => a.id === S.askOpen) ? S.askOpen : asks[0] && asks[0].id;
  return rightHead('进展', 'chat') + `<div class="right-body scroll">
    <div class="needs-head"><span>需要你</span>${asks.length ? `<span class="need-n">${asks.length}</span>` : ''}</div>
    <div class="col" style="gap:8px">${asks.map((a) => askCard(a, false, a.id !== openId)).join('') || `<div class="needs-empty">${ic('okCircle', 'sm')}现在没有要你处理的事</div>`}</div>
    ${threadList()}
    </div>`;
}
function resolveAsk(a, result, msg) {
  a.done = true; a.result = result;
  const s = sessById(a.session); const t = taskById(a.task);
  if (s && !asksOf(s.id).length && s.status !== 'done') { s.status = 'run'; s.state = '继续执行'; }
  if (t && !asksOf(t.id).length) {
    if (t.status === 'wait') t.status = 'run';
    const tl = S.timeline[t.id] = S.timeline[t.id] || timelineFor(t).slice();
    if (a.next) { a.next.forEach((x) => tl.push({ time: now(), ...x })); if (a.pr) t.pr = a.pr; }
    else tl.push({ time: now(), icon: 'refresh', title: '继续执行', running: true, session: a.session });
  }
  toast(msg, { label: '查看线程', go: '#/task/' + a.task });
}
Object.assign(ACT, {
  askOpen(el) { S.askOpen = el.dataset.id; render(); },
  askLogin(el) { const a = askById(el.dataset.id); a.opening = true; render(); },
  askLoginDone(el) { const a = askById(el.dataset.id); resolveAsk(a, `你在 ${now()} 登录了，线程已继续`, `已登录，${a.task} 继续执行`); },
  askSkip(el) { const a = askById(el.dataset.id); resolveAsk(a, `你跳过了登录，${threadWho(taskById(a.task) || {})} 会先做不需要登录的部分`, '已跳过，AI 会先做不需要登录的部分'); },
  askSecret(el) {
    const a = askById(el.dataset.id); const inp = el.parentElement.querySelector('input');
    if (!inp || !inp.value.trim()) { if (inp) inp.focus(); return; }
    inp.value = ''; resolveAsk(a, `你在 ${now()} 提供了 ${a.key}，已存入密钥库`, `${a.key} 已保存，${a.task} 继续跑集成测试`);
  },
  askDecide(el) { const a = askById(el.dataset.id); const o = a.options.find((x) => x[0] === el.dataset.v); resolveAsk(a, `你选了「${o[1]}」`, `已转告 ${a.task}：${o[1]}`); },
  // 在线程中查看: the thread page, scrolled to this card, with the plain-language story above it
  askTrace(el) { const a = askById(el.dataset.id); S.jumpTo = a.id; go('#/task/' + a.task); },
  // 会话原文: the raw run, for when the story isn't enough
  askRaw(el) { const a = askById(el.dataset.id); S.jumpTo = a.id; go('#/sessions/' + a.session); },
  askTalk(el) { go('#/task/' + askById(el.dataset.id).task); setTimeout(() => { const t = document.querySelector('textarea[data-draft^="thr-"]'); if (t) t.focus(); }, 30); },
});
// Enter in a secret field saves it
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset && e.target.dataset.secret) { e.preventDefault(); const b = e.target.parentElement.querySelector('[data-act="askSecret"]'); if (b) ACT.askSecret(b); } });
function viewChat(r) {
  const id = r.b && chById(r.b) ? r.b : 'main';
  const c = chById(id);
  if (c.unread && !STATIC) { c.unread = 0; }
  const msgs = (S.threads[id] || []).map(message).join('') + (S.typing === id ? `<div class="msg-bot"><div class="msg-meta"><span class="av bot sm">${ic('bot')}</span><b>主 Bot</b></div><div class="typing"><i></i><i></i><i></i></div></div>` : '');
  const main = `<div class="main-head">
      <button class="head-title-btn" data-act="menu" data-menu="chatTitle" data-id="${c.id}">${avatar(c, true)}<span class="head-title">${esc(c.name)}</span>${ic('down', 'xs')}</button>
      ${chProject(c) ? `<button class="tag outline" data-act="menu" data-menu="projCtx" data-id="${c.project}" style="cursor:pointer">${ic('folder', 'xs')}${esc(chProject(c).name)}</button>` : ''}
      <div class="grow"></div><button class="icon-btn" data-go="#/bot/${c.id}" data-tip="Bot 设置">${ic('settings')}</button>${panelBtn('chat')}</div>
    <div class="main-body scroll thread" data-scroll="th-${id}" data-stick><div class="thread-inner">${msgs}</div></div>
    ${S.right.chat ? '' : threadStrip()}
    ${composer('chat-' + id, id === 'main' ? '给主 Bot 发消息' : `在「${c.name}」里发消息`,
      `<button class="tool" data-act="menu" data-menu="attach" data-tip="添加">${ic('plus', 'sm')}</button>`,
      { right: sel('chatModel', chatModelLabel()) })}`;
  return { rail: 'chat', list: chatList(id), main, right: S.right.chat ? taskBoard() : '' };
}

/* ---------------------------------------------------------------- thread
   A thread is what you asked for, told in plain words: your request, the Bot's brief, milestones, what it needs from you.
   Sessions (raw CLI runs) are inside, for devs; you can use the app without ever opening one. */
function timelineFor(t) {
  if (!t) return [];
  if (S.timeline[t.id]) return S.timeline[t.id];
  const items = [];
  threadSessions(t.id).forEach((s) => {
    items.push({ time: s.time, icon: 'fork', title: `开了会话 ${s.id}，交给 ${s.device} 上的 ${modelName(s.model)}`, session: s.id });
    const said = (S.transcripts[s.id] || []).filter((x) => x.k === 'text');
    said.forEach((x) => items.push({ time: s.time, icon: 'bot', title: x.text, session: s.id }));
    if (s.status === 'done' && !said.length) items.push({ time: s.time, icon: 'check', title: s.state, session: s.id });
  });
  return items;
}
const threadQuote = (t) => (S.dispatch[t.id] || {}).quote || (((S.transcripts[(t.sessions || [])[0]] || []).find((x) => x.k === 'user') || {}).text) || t.title;
function viewTask(r) {
  const t = taskById(r.b) || taskById('T-139');
  const pending = t.id === 'T-139' && S.approvals['ap-128'].state === 'pending';
  const d = S.dispatch[t.id] || {}; const bOpen = !!S.open['tb-' + t.id];
  const origin = `<div class="tl-item"><div class="tl-time num">${t.started}</div><div class="tl-ic">${ic('user', 'xs')}</div><div class="tl-body">
      <div class="dp-quote th-quote">${esc(threadQuote(t))}</div>
      ${d.summary ? `<div class="th-brief-row"><button class="text-btn" data-act="toggle" data-key="tb-${t.id}" data-open="${bOpen ? 1 : 0}">${ic(bOpen ? 'up' : 'down', 'xs')}主 Bot 的交接摘要</button>${d.reason ? `<span class="muted ellipsis">${esc(d.reason)}</span>` : ''}</div>${bOpen ? `<ul class="dp-brief">${d.summary.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}` : ''}
    </div></div>`;
  const items = timelineFor(t).map((x) => {
    if (x.ask) {
      const a = askById(x.ask); if (!a) return '';
      const p = askPending(a);
      return `<div class="tl-item"><div class="tl-time num">${x.time}</div><div class="tl-ic ${p ? 'wait' : 'ok'}">${ic(p ? ASK_KIND[a.kind][0] : 'check', 'xs')}</div><div class="tl-body"><div class="ask-anchor ${S.located === a.id ? 'located' : ''}" id="anchor-${a.id}">${askCard(a, 'thread')}</div></div></div>`;
    }
    let sub = '';
    if (x.tools) {
      const open = S.open['tl-tools'];
      sub = `<div class="tl-sub"><button class="collapse-btn" data-act="toggle" data-key="tl-tools" data-open="${open ? 1 : 0}">${x.tools} 次工具调用${ic(open ? 'up' : 'down', 'xs')}</button>
        ${open ? `<div class="code" style="margin-top:8px">${TOOL_CALLS.map((c) => esc(c)).join('\n')}\n<span class="c">… 还有 ${x.tools - TOOL_CALLS.length} 条</span></div>` : ''}</div>`;
    }
    if (x.link) sub = `<div class="tl-sub"><button class="text-btn" data-go="${x.link[1]}">${x.link[0]}${ic('right', 'xs')}</button></div>`;
    if (x.code) sub = `<div class="tl-sub"><div class="code">${esc(x.code).replace(/&lt;ok&gt;(.*?)&lt;\/ok&gt;/g, '<span class="ok">$1</span>')}</div></div>`;
    if (x.ci) sub = ciSub(x.ci[0], x.ci[1]);
    if (x.review) sub = reviewSub(x.review);
    const icon = x.running ? '<span class="spinner"></span>' : ic(x.icon, 'xs');
    const raw = x.session ? `<button class="tl-sess" data-go="#/sessions/${x.session}" data-tip="看会话原文">${x.session}</button>` : '';
    return `<div class="tl-item"><div class="tl-time num">${x.time}</div><div class="tl-ic ${x.bad ? 'bad' : ''}">${icon}</div><div class="tl-body"><div class="tl-title row"><span class="grow">${esc(x.title)}</span>${raw}</div>${sub}</div></div>`;
  }).join('');
  const w = waitLabel(t.id);
  const main = `<div class="main-head bordered">
      <button class="icon-btn" data-go="#/chat/main" data-tip="回到主 Bot">${ic('left')}</button>
      <span class="head-title ellipsis">${t.id} ${esc(t.title)}</span>${status(S.paused[t.id] ? 'pause' : w ? 'wait' : t.status, S.paused[t.id] ? '已暂停' : w || undefined)}
      <div class="grow"></div>
      ${t.pr ? `<button class="btn" data-act="openPR" data-pr="${t.pr}">${ic('pr', 'sm')}PR #${t.pr}</button>` : ''}
      ${pending ? `<button class="btn primary" data-act="approve" data-id="ap-128">批准合并</button>` : ''}
      ${panelBtn('task')}</div>
    <div class="main-body scroll" data-scroll="task-${t.id}" data-stick><div class="timeline">${origin}${items}</div></div>
    ${composer('thr-' + t.id, t.status === 'done' ? '对结果有意见？说给主 Bot，它会接着处理' : '补充或修改要求，主 Bot 会转给这个线程', `<button class="tool" data-act="menu" data-menu="attach" data-tip="添加">${ic('plus', 'sm')}</button>`)}`;
  const ss = threadSessions(t.id);
  const right = S.right.task ? rightHead('详情', 'task') + `<div class="right-body scroll col" style="gap:12px">
      <div class="card" style="padding:8px 8px"><div class="row" style="padding:6px 10px 4px"><span class="card-title grow">会话</span><span class="muted num">${ss.length}</span></div>
        ${ss.length ? ss.map((s) => `<button class="item" data-go="#/sessions/${s.id}"><span class="th-dot ${s.status === 'done' ? 'done' : asksOf(s.id).length ? 'wait' : 'run'}"></span><span class="grow ellipsis">${esc(s.title)}</span><span class="muted">${modelName(s.model)}</span></button>`).join('')
          : `<div class="muted" style="padding:2px 10px 10px;font-size:13.5px;line-height:1.55">${esc(t.direct || '主 Bot 直接处理，没有开会话')}</div>`}</div>
      ${ciCard(t)}
      ${reviewCard(t)}
      ${t.id === 'T-139' || t.pr ? `<div class="card" style="padding:8px 8px"><div class="card-title" style="padding:6px 10px 4px">产物</div>
        ${t.id === 'T-139' ? `<button class="item" data-go="#/proto/p/login"><span class="ic">${ic('proto', 'sm')}</span><span class="grow ellipsis">登录页 v4 原型</span></button>` : ''}
        ${t.pr ? `<button class="item" data-act="openPR" data-pr="${t.pr}"><span class="ic">${ic('pr', 'sm')}</span><span class="grow ellipsis">PR #${t.pr}</span>${ic('external', 'xs')}</button>` : ''}
        ${t.id === 'T-139' ? `<button class="item" data-act="modal" data-modal="report"><span class="ic">${ic('okCircle', 'sm')}</span><span class="grow ellipsis">测试报告 · 38 / 38</span></button>` : ''}</div>` : ''}
      ${ss.length ? `<div class="card pad"><div class="row" style="margin-bottom:6px"><span class="card-title grow">交接包</span><button class="text-btn" data-act="modal" data-modal="handoff" data-id="${t.id}">查看${ic('right', 'xs')}</button></div>
        <div class="kv"><span class="k">已定决策</span><span>3 条</span></div><div class="kv"><span class="k">已证伪方案</span><span>1 条</span></div><div class="kv"><span class="k">事实指针</span><span>4 个</span></div></div>` : ''}
      <div class="grid c2">
        <div class="card stat" style="min-height:92px"><span class="k">Tokens</span><span class="v num">${t.tokens}</span></div>
        <div class="card stat" style="min-height:92px"><span class="k">缓存命中</span><span class="v num">${t.cache}</span></div>
      </div>
    </div>` : '';
  return { rail: 'chat', list: chatList('main'), main, right };
}
// talking inside a thread goes through the main Bot to whichever session is doing the work
SEND_EXT['thr-'] = (key, text) => {
  const tid = key.slice(4); const t = taskById(tid); if (!t) return;
  S.drafts[key] = '';
  const s = activeSession(tid);
  const tl = S.timeline[tid] = S.timeline[tid] || timelineFor(t).slice();
  tl.push({ time: now(), icon: 'user', title: `你补充：${text}` });
  if (s) { (S.transcripts[s.id] = S.transcripts[s.id] || []).push({ k: 'user', via: 1, text }); s.state = '收到你的补充'; s.time = now(); if (s.status === 'done') s.status = 'run'; }
  if (t.status === 'done') t.status = 'run';
  S.stick = 'task-' + tid;
  toast(s ? `已转给 ${s.id}，做完手头这一步就按你说的改` : '主 Bot 收到了，会接着处理');
};

VIEWS.chat = viewChat;
VIEWS.new = () => viewNewSession();
VIEWS.task = viewTask;
