/* Dynamic ADE prototype — built-in task board (Linear-like).
   #/tasks/inbox      requests the AI has tidied into draft tasks; you accept, edit or ignore
   #/tasks[/mine|/ai|/proj/:id]   list (grouped by status) or board (drag between columns)
   #/tasks/i/:id      task detail */

const STATUS_NAME = Object.fromEntries(ISSUE_STATUS);
const PRI_NAME = Object.fromEntries(PRIORITY);
const WHO = () => [['me', '我'], ...MODELS.map((m) => [m.id, m.name])];
const whoName = (w) => (w ? (WHO().find((x) => x[0] === w) || [w, w])[1] : '未指派');

function statusIcon(st) {
  const c = { backlog: 'var(--text-400)', todo: 'var(--text-300)', progress: 'var(--accent)', review: '#ff9500', done: '#5e5ce6', canceled: 'var(--text-400)' }[st];
  const ring = `<circle cx="7" cy="7" r="5.6" fill="none" stroke="${c}" stroke-width="1.5" ${st === 'backlog' ? 'stroke-dasharray="1.6 1.9"' : ''}/>`;
  const inner = {
    progress: `<path d="M7 3.6A3.4 3.4 0 0 1 7 10.4Z" fill="${c}"/>`,
    review: `<path d="M7 3.6A3.4 3.4 0 1 1 3.6 7H7Z" fill="${c}"/>`,
    done: `<circle cx="7" cy="7" r="6.3" fill="${c}"/><path d="M4.5 7.2l1.7 1.7 3.4-3.6" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
    canceled: `<circle cx="7" cy="7" r="6.3" fill="${c}"/><path d="M5 5l4 4M9 5l-4 4" stroke="#fff" stroke-width="1.4" stroke-linecap="round"/>`,
  }[st] || '';
  return `<svg class="st-ic" viewBox="0 0 14 14">${st === 'done' || st === 'canceled' ? '' : ring}${inner}</svg>`;
}
function priIcon(p) {
  if (p === 1) return `<svg class="pri-ic" viewBox="0 0 14 14"><rect x="1" y="1" width="12" height="12" rx="3" fill="#ff453a"/><path d="M7 3.8v4" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/><circle cx="7" cy="10.2" r=".95" fill="#fff"/></svg>`;
  if (!p) return `<svg class="pri-ic" viewBox="0 0 14 14"><g fill="var(--text-400)"><rect x="1.5" y="6.2" width="2.6" height="1.6" rx=".8"/><rect x="5.7" y="6.2" width="2.6" height="1.6" rx=".8"/><rect x="9.9" y="6.2" width="2.6" height="1.6" rx=".8"/></g></svg>`;
  const on = { 2: 3, 3: 2, 4: 1 }[p];
  return `<svg class="pri-ic" viewBox="0 0 14 14">${[0, 1, 2].map((i) => `<rect x="${1.5 + i * 4.2}" y="${9 - i * 3}" width="2.8" height="${3 + i * 3}" rx=".8" fill="${i < on ? 'var(--text-200)' : 'var(--bg-500)'}"/>`).join('')}</svg>`;
}
const whoAv = (w) => (w ? (w === 'me' ? '<span class="who me">我</span>' : `<span class="who ai" data-tip="${whoName(w)}">${ic('sparkles', 'xs')}</span>`) : '<span class="who none"></span>');
const labelChips = (ls) => ls.map((l) => `<span class="lbl-chip"><i style="background:${LABELS[l][1]}"></i>${LABELS[l][0]}</span>`).join('');

function scopeIssues(scope, pid) {
  let xs = S.issues;
  if (scope === 'mine') xs = xs.filter((i) => i.who === 'me');
  if (scope === 'ai') xs = xs.filter((i) => i.who && i.who !== 'me' && i.status !== 'done' && i.status !== 'canceled');
  if (scope === 'proj') xs = xs.filter((i) => i.project === pid);
  const f = S.board.filter || {};
  if (f.pri != null) xs = xs.filter((i) => i.pri === f.pri);
  if (f.label) xs = xs.filter((i) => i.labels.includes(f.label));
  return xs;
}

/* ------------------------------------------------------------ list column */
function tasksList(active) {
  const cnt = (s) => scopeIssues(s).filter((i) => i.status !== 'done' && i.status !== 'canceled').length;
  const it = (key, href, icon, label, n, strong) => `<button class="item ${active === key ? 'on' : ''}" data-go="${href}"><span class="ic">${ic(icon, 'sm')}</span><span class="grow">${label}</span>${n ? `<span class="${strong ? 'need-n' : 'tail'}">${n}</span>` : ''}</button>`;
  return `<div class="list-head"><div class="list-title">任务</div><button class="icon-btn" data-act="modal" data-modal="newIssue" data-tip="新建任务 C">${ic('edit')}</button></div>
    <div class="list-body scroll">
      ${it('inbox', '#/tasks/inbox', 'inbox', '收件箱', S.triage.length, true)}
      ${it('mine', '#/tasks/mine', 'user', '我的任务', cnt('mine'))}
      ${it('all', '#/tasks', 'kanban', '全部任务', cnt('all'))}
      ${it('ai', '#/tasks/ai', 'sparkles', 'AI 正在做', cnt('ai'))}
      <div class="list-section">项目</div>
      ${S.projects.map((p) => it('proj-' + p.id, '#/tasks/proj/' + p.id, 'folder', esc(p.name), S.issues.filter((i) => i.project === p.id && i.status !== 'done' && i.status !== 'canceled').length)).join('')}
    </div>`;
}

/* ------------------------------------------------------------ list / board */
function issueRow(i, showProj) {
  const live = i.thread && taskById(i.thread) && taskById(i.thread).status === 'run';
  return `<div class="iss-row" data-go="#/tasks/i/${i.id}" data-ctx="issueCtx" data-id="${i.id}" draggable="true" data-drag="${i.id}">
    <button class="iss-pri" data-act="menu" data-menu="issuePri" data-id="${i.id}" data-tip="优先级：${PRI_NAME[i.pri]}">${priIcon(i.pri)}</button>
    <span class="iss-id num">${i.id}</span>
    <button class="iss-st" data-act="menu" data-menu="issueStatus" data-id="${i.id}" data-tip="${STATUS_NAME[i.status]}">${statusIcon(i.status)}</button>
    <span class="iss-title ellipsis">${esc(i.title)}</span>
    <span class="grow"></span>
    ${live ? `<span class="iss-live" data-tip="${whoName(i.who)} 正在执行 ${i.session}"><span class="spinner"></span></span>` : ''}
    <span class="iss-labels">${labelChips(i.labels)}</span>
    ${showProj ? `<span class="iss-proj ellipsis">${esc(projById(i.project).name)}</span>` : ''}
    <span class="iss-date muted">${i.updated}</span>
    ${whoAv(i.who)}
  </div>`;
}
function listView(xs, showProj) {
  return ISSUE_STATUS.map(([st, name]) => {
    const g = xs.filter((i) => i.status === st).sort((a, b) => (a.pri || 9) - (b.pri || 9));
    if (!g.length) return '';
    const key = 'grp-' + st; const folded = S.open[key] ?? (st === 'done' || st === 'canceled');
    return `<div class="iss-group" data-drop="${st}">
      <button class="iss-group-head" data-act="toggle" data-key="${key}" data-open="${folded ? 0 : 1}">${ic(folded ? 'right' : 'down', 'xs')}${statusIcon(st)}<b>${name}</b><span class="muted">${g.length}</span><span class="grow"></span><span class="icon-btn sm" data-act="modal" data-modal="newIssue" data-id="${st}" data-tip="在「${name}」里新建">${ic('plus', 'sm')}</span></button>
      ${folded ? '' : g.map((i) => issueRow(i, showProj)).join('')}
    </div>`;
  }).join('') || `<div class="empty">这里没有任务</div>`;
}
function boardView(xs, showProj) {
  return `<div class="board">${ISSUE_STATUS.filter(([st]) => st !== 'canceled').map(([st, name]) => {
    const g = xs.filter((i) => i.status === st).sort((a, b) => (a.pri || 9) - (b.pri || 9));
    return `<div class="b-col" data-drop="${st}"><div class="b-col-head">${statusIcon(st)}<b>${name}</b><span class="muted">${g.length}</span><span class="grow"></span><button class="icon-btn sm" data-act="modal" data-modal="newIssue" data-id="${st}" data-tip="新建">${ic('plus', 'sm')}</button></div>
      <div class="b-cards">${g.map((i) => `<div class="b-card" data-go="#/tasks/i/${i.id}" data-ctx="issueCtx" data-id="${i.id}" draggable="true" data-drag="${i.id}">
        <div class="row"><span class="iss-id num">${i.id}</span><span class="grow"></span>${i.thread && taskById(i.thread) && taskById(i.thread).status === 'run' ? '<span class="spinner"></span>' : ''}${whoAv(i.who)}</div>
        <div class="b-title">${esc(i.title)}</div>
        <div class="row" style="gap:6px;flex-wrap:wrap">${priIcon(i.pri)}${labelChips(i.labels)}${showProj ? `<span class="lbl-chip">${esc(projById(i.project).name)}</span>` : ''}</div>
      </div>`).join('')}</div></div>`;
  }).join('')}</div>`;
}
function viewIssues(scope, pid) {
  const titles = { all: '全部任务', mine: '我的任务', ai: 'AI 正在做', proj: pid && projById(pid) ? projById(pid).name : '' };
  const xs = scopeIssues(scope, pid);
  const f = S.board.filter || {};
  const fl = [f.pri != null && PRI_NAME[f.pri], f.label && LABELS[f.label][0]].filter(Boolean).join(' · ');
  const showProj = scope !== 'proj';
  const main = `<div class="main-head">
      <span class="head-title">${esc(titles[scope])}</span>
      <div class="seg" style="margin-left:8px"><button class="${S.board.view === 'list' ? 'on' : ''}" data-act="boardView" data-v="list">${ic('list', 'xs')}列表</button><button class="${S.board.view === 'board' ? 'on' : ''}" data-act="boardView" data-v="board">${ic('kanban', 'xs')}看板</button></div>
      ${sel('taskFilter', fl ? `筛选：${fl}` : '筛选', '', fl ? 'boxed on-filter' : '')}
      <div class="grow"></div>
      <button class="btn primary" data-act="modal" data-modal="newIssue" data-tip="新建任务 C">${ic('plus', 'sm')}新建任务</button>
    </div>
    <div class="main-body scroll ${S.board.view === 'board' ? 'board-wrap' : ''}" data-scroll="issues-${scope}-${pid || ''}">${S.board.view === 'board' ? boardView(xs, showProj) : `<div class="iss-list">${listView(xs, showProj)}</div>`}</div>`;
  return { rail: 'tasks', list: tasksList(scope === 'proj' ? 'proj-' + pid : scope), main };
}

/* ------------------------------------------------------------ inbox (AI triage) */
function triageCard(t) {
  if (t.busy) return `<div class="card triage"><div class="tri-raw"><span class="who me">我</span><span class="grow">${esc(t.raw)}</span></div><div class="tri-busy"><span class="spinner"></span>主 Bot 正在整理成任务</div></div>`;
  const d = t.draft; const pr = projById(d.project);
  return `<div class="card triage">
    <div class="tri-raw"><span class="who me">我</span><span class="grow">「${esc(t.raw)}」</span><span class="muted">${esc(t.source)}</span></div>
    <div class="tri-draft">
      <input class="tri-title" data-tri="${t.id}" value="${esc(d.title)}" spellcheck="false">
      <div class="tri-props">
        <button class="prop-btn" data-act="menu" data-menu="triProj" data-id="${t.id}">${ic('folder', 'xs')}${esc(pr.name)}</button>
        <button class="prop-btn" data-act="menu" data-menu="triPri" data-id="${t.id}">${priIcon(d.pri)}${PRI_NAME[d.pri]}</button>
        ${labelChips(d.labels)}
      </div>
      <div class="tri-desc">${esc(d.desc)}</div>
      ${d.subs && d.subs.length ? `<div class="tri-subs">${d.subs.map((s) => `<div>${statusIcon('todo')}${esc(s)}</div>`).join('')}</div>` : ''}
      ${d.dup ? `<div class="tri-dup">${ic('alert', 'sm')}<span class="grow">和 <button class="text-btn" data-go="#/tasks/i/${d.dup}">${d.dup} ${esc((issueById(d.dup) || {}).title || '')}</button> 可能是同一件事</span><button class="btn" data-act="triMerge" data-id="${t.id}">合并进去</button></div>` : ''}
    </div>
    <div class="tri-foot"><button class="btn ghost" data-act="triIgnore" data-id="${t.id}">忽略</button><div class="grow"></div><button class="btn" data-act="triAccept" data-id="${t.id}" data-st="backlog">放进待规划</button><button class="btn primary" data-act="triAccept" data-id="${t.id}" data-st="todo">接受，放进待办</button></div>
  </div>`;
}
function viewInbox() {
  const main = `<div class="main-head"><span class="head-title">收件箱</span><div class="grow"></div>${S.triage.length > 1 ? `<button class="btn" data-act="triAcceptAll">全部接受</button>` : ''}</div>
    <div class="main-body scroll" data-scroll="inbox"><div class="page narrow" style="padding-top:4px">
      <div class="inbox-ask">${composer('ask', '提需求：说说你想要什么，AI 会整理成任务放进这里', '', { rows: 2 })}</div>
      <div class="col" style="gap:14px;margin-top:18px">${S.triage.map(triageCard).join('') || `<div class="empty"><div class="serif">收件箱是空的</div>新需求会先在这里，由你决定要不要做</div>`}</div>
    </div></div>`;
  return { rail: 'tasks', list: tasksList('inbox'), main };
}
SEND_EXT.ask = (key, text) => {
  S.drafts.ask = '';
  const t = { id: 'tr' + Math.random().toString(36).slice(2, 6), raw: text, source: '刚刚', busy: true };
  S.triage.unshift(t); render();
  setTimeout(() => { delete t.busy; t.draft = draftFrom(text); render(); }, 1300);
};
function draftFrom(text) {
  const has = (re) => re.test(text);
  const project = has(/后台|运营|导出|管理端/) ? 'admin' : has(/ADE|会话|任务板|原型工作台/) ? 'ade' : 'shop';
  const pri = has(/崩|紧急|收不到|不能用|线上|挂了/) ? 1 : has(/慢|卡|报错|失败/) ? 2 : 3;
  const labels = [has(/崩|报错|失败|收不到|不能用|bug|Bug/) ? 'bug' : has(/慢|卡|性能/) ? 'perf' : has(/样式|设计|好看|颜色|页面/) ? 'design' : 'feat'];
  const title = text.replace(/[，。,.!！?？]+$/, '').replace(/^(帮我|能不能|我想|想要|希望)/, '').slice(0, 26);
  return { title, project, pri, labels, desc: `来自你的原话：「${text}」。AI 判断这是${labels[0] === 'bug' ? '一个问题修复' : labels[0] === 'perf' ? '一个性能问题' : '一个新需求'}，放在「${projById(project).name}」。`, subs: [] };
}

/* ------------------------------------------------------------ issue detail */
function viewIssue(id) {
  const i = issueById(id); if (!i) return viewIssues('all');
  const pr = projById(i.project);
  const s = i.thread && taskById(i.thread);
  const subs = i.subs || [];
  const done = subs.filter((x) => x[1]).length;
  const acts = i.activity || [
    [i.from === '你' ? '我' : '主 Bot', i.from === '你' ? '创建了任务' : `从「${i.from}」整理出这个任务`, i.created],
    ...(i.who && i.who !== 'me' ? [[whoName(i.who), s ? `开始执行，会话 ${i.session}` : '被指派', i.created]] : []),
    ...(i.status === 'review' ? [[whoName(i.who), '做完了，等你审查', i.updated]] : []),
  ];
  const prop = (label, html) => `<div class="prop"><span class="muted">${label}</span>${html}</div>`;
  const main = `<div class="main-head bordered">
      <button class="icon-btn" data-act="back" data-tip="返回">${ic('left')}</button>
      <button class="text-btn" data-go="#/tasks/proj/${pr.id}">${esc(pr.name)}</button><span class="muted">›</span><span class="num muted">${i.id}</span>
      <div class="grow"></div>
      <button class="icon-btn" data-act="copy" data-v="${i.id}" data-tip="复制 ID">${ic('copy')}</button>
      <button class="icon-btn" data-act="menu" data-menu="issueCtx" data-id="${i.id}" data-tip="更多">${ic('more')}</button>
    </div>
    <div class="main-body scroll" data-scroll="issue-${i.id}"><div class="issue-page">
      <div class="issue-main">
        <input class="issue-title" data-issue="${i.id}" value="${esc(i.title)}" spellcheck="false">
        <textarea class="issue-desc" data-issue-desc="${i.id}" rows="1" placeholder="补充描述">${esc(i.desc || '')}</textarea>
        <div class="issue-sec"><div class="issue-sec-h">子任务${subs.length ? `<span class="muted">${done} / ${subs.length}</span>` : ''}</div>
          ${subs.map(([t, d], k) => `<button class="sub-row ${d ? 'done' : ''}" data-act="subToggle" data-id="${i.id}" data-k="${k}">${statusIcon(d ? 'done' : 'todo')}<span>${esc(t)}</span></button>`).join('')}
          <input class="sub-add" data-sub-add="${i.id}" placeholder="添加子任务，回车确认"></div>
        ${s || i.pr || i.proto ? `<div class="issue-sec"><div class="issue-sec-h">关联</div><div class="links">
          ${s ? `<button class="link-card" data-go="#/task/${s.id}">${ic('fork', 'sm')}<span class="grow ellipsis">线程 ${s.id} ${esc(s.title)}</span>${status(threadDot(s.id), waitLabel(s.id) || undefined)}</button>` : ''}
          ${i.pr ? `<button class="link-card" data-act="openPR" data-pr="${i.pr}">${ic('pr', 'sm')}<span class="grow">PR #${i.pr}</span>${ic('external', 'xs')}</button>` : ''}
          ${i.proto && pageById(i.proto) ? `<button class="link-card" data-go="#/proto/p/${i.proto}">${ic('proto', 'sm')}<span class="grow">原型 · ${esc(pageById(i.proto).name)}</span>${needsYou(pageById(i.proto)) ? `<span class="cv-state ${pageById(i.proto).state}">${NEEDS[pageById(i.proto).state]}</span>` : ''}</button>` : ''}
        </div></div>` : ''}
        <div class="issue-sec"><div class="issue-sec-h">动态</div>
          <div class="acts">${acts.map(([who, what, when]) => `<div class="act-row"><span class="act-dot"></span><b>${esc(who)}</b><span>${esc(what)}</span><span class="muted">${when}</span></div>`).join('')}</div>
          <div style="margin-top:12px">${composer('cmt-' + i.id, '写评论，或者 @ 一个模型让它处理', '', { rows: 1 })}</div>
        </div>
      </div>
      <div class="issue-side">
        ${prop('状态', `<button class="prop-btn" data-act="menu" data-menu="issueStatus" data-id="${i.id}">${statusIcon(i.status)}${STATUS_NAME[i.status]}</button>`)}
        ${prop('优先级', `<button class="prop-btn" data-act="menu" data-menu="issuePri" data-id="${i.id}">${priIcon(i.pri)}${PRI_NAME[i.pri]}</button>`)}
        ${prop('负责人', `<button class="prop-btn" data-act="menu" data-menu="issueWho" data-id="${i.id}">${whoAv(i.who)}${whoName(i.who)}</button>`)}
        ${prop('标签', `<button class="prop-btn wrap" data-act="menu" data-menu="issueLabel" data-id="${i.id}">${i.labels.length ? labelChips(i.labels) : '<span class="muted">添加标签</span>'}</button>`)}
        ${prop('项目', `<button class="prop-btn" data-act="menu" data-menu="issueProj" data-id="${i.id}">${ic('folder', 'xs')}${esc(pr.name)}</button>`)}
        ${prop('来源', `<span class="prop-v">${esc(i.from)}</span>`)}
        ${prop('创建于', `<span class="prop-v">${i.created}</span>`)}
        <div class="side-cta">${s && s.status !== 'done' ? `<button class="btn block" data-go="#/task/${s.id}">${ic('fork', 'sm')}查看线程 ${s.id}</button>` : i.status === 'done' || i.status === 'canceled' ? '' : `<button class="btn primary block" data-act="issueRun" data-id="${i.id}">${ic('play', 'sm')}交给 AI 执行</button>`}</div>
      </div>
    </div></div>`;
  return { rail: 'tasks', list: tasksList(null), main };
}
SEND_EXT['cmt-'] = (key, text) => {
  const i = issueById(key.slice(4)); S.drafts[key] = '';
  i.activity = (i.activity || viewIssueActs(i)); i.activity.push(['我', `评论：${text}`, now()]); render();
};
function viewIssueActs(i) { return [[i.from === '你' ? '我' : '主 Bot', i.from === '你' ? '创建了任务' : `从「${i.from}」整理出这个任务`, i.created]]; }

POST_RENDER.push(() => document.querySelectorAll('.issue-desc').forEach(autosize));
document.addEventListener('input', (e) => { if (e.target.classList && e.target.classList.contains('issue-desc')) autosize(e.target); });
VIEWS.tasks = (r) => {
  if (r.b === 'inbox') return viewInbox();
  if (r.b === 'i') return viewIssue(r.c);
  if (r.b === 'mine' || r.b === 'ai') return viewIssues(r.b);
  if (r.b === 'proj') return viewIssues('proj', r.c);
  return viewIssues('all');
};

/* ------------------------------------------------------------ menus, modals, actions */
function logAct(i, what) { i.activity = i.activity || viewIssueActs(i); i.activity.push(['我', what, now()]); i.updated = '刚刚'; }
function reopenMenu(m, kind) { setTimeout(() => { S.menu = { ...m, kind, anim: true }; render(); placeMenu(); }, 0); }
MENU_EXT.issueStatus = {
  items(m, item) { const i = issueById(m.id); return ISSUE_STATUS.map(([k, n]) => `<button class="menu-item" data-act="pick" data-val="${k}">${statusIcon(k)}<span class="grow">${n}</span>${i.status === k ? `<span class="check">${ic('check', 'sm')}</span>` : ''}</button>`).join(''); },
  pick(val, m) { const i = issueById(m.id); if (i.status !== val) { i.status = val; logAct(i, `把状态改为「${STATUS_NAME[val]}」`); toast(`${i.id} → ${STATUS_NAME[val]}`); } },
};
MENU_EXT.issuePri = {
  items(m, item) { const i = issueById(m.id); return PRIORITY.map(([k, n]) => `<button class="menu-item" data-act="pick" data-val="${k}">${priIcon(k)}<span class="grow">${n}</span>${i.pri === k ? `<span class="check">${ic('check', 'sm')}</span>` : ''}</button>`).join(''); },
  pick(val, m) { const i = issueById(m.id); i.pri = +val; logAct(i, `把优先级改为「${PRI_NAME[+val]}」`); },
};
MENU_EXT.issueWho = {
  items(m, item) { const i = issueById(m.id); return item('__none', '未指派', { check: !i.who }) + WHO().map(([k, n]) => item(k, n, { check: i.who === k, sub: k === 'me' ? '' : 'AI' })).join(''); },
  pick(val, m) { const i = issueById(m.id); i.who = val === '__none' ? null : val; logAct(i, `指派给 ${whoName(i.who)}`); },
};
MENU_EXT.issueProj = {
  items(m, item) { const i = issueById(m.id); return S.projects.map((p) => item(p.id, esc(p.name), { check: i.project === p.id })).join(''); },
  pick(val, m) { const i = issueById(m.id); i.project = val; logAct(i, `移到「${projById(val).name}」`); },
};
MENU_EXT.issueLabel = {
  items(m, item) { const i = issueById(m.id); return Object.entries(LABELS).map(([k, [n, c]]) => `<button class="menu-item" data-act="pick" data-val="${k}"><i class="lbl-dot" style="background:${c}"></i><span class="grow">${n}</span>${i.labels.includes(k) ? `<span class="check">${ic('check', 'sm')}</span>` : ''}</button>`).join(''); },
  pick(val, m) { const i = issueById(m.id); i.labels = i.labels.includes(val) ? i.labels.filter((x) => x !== val) : [...i.labels, val]; reopenMenu(m, 'issueLabel'); },
};
MENU_EXT.issueCtx = {
  items(m, item) {
    const i = issueById(m.id); if (!i) return '';
    return item('open', '打开', { icon: 'external' }) + item('status', '设置状态…', { icon: 'target' }) + item('pri', '设置优先级…', { icon: 'flag' }) + item('who', '指派给…', { icon: 'user' }) + item('label', '标签…', { icon: 'tag' })
      + (i.session || i.status === 'done' ? '' : item('run', '交给 AI 执行', { icon: 'play' }))
      + '<div class="menu-sep"></div>' + item('copy', '复制 ID', { icon: 'copy' }) + item('delete', '删除', { icon: 'trash', danger: true });
  },
  pick(val, m) {
    const i = issueById(m.id);
    const sub = { status: 'issueStatus', pri: 'issuePri', who: 'issueWho', label: 'issueLabel' }[val];
    if (sub) return reopenMenu(m, sub);
    if (val === 'open') return go('#/tasks/i/' + i.id);
    if (val === 'run') return runIssue(i);
    if (val === 'copy') { navigator.clipboard?.writeText(i.id).catch(() => {}); return toast(`已复制 ${i.id}`); }
    if (val === 'delete') { S.issues = S.issues.filter((x) => x !== i); if (route().c === i.id) go('#/tasks'); toast(`${i.id} 已删除`, { label: '撤销', fn: () => { S.issues.push(i); render(); } }); }
  },
};
MENU_EXT.triPri = {
  items(m) { const d = S.triage.find((t) => t.id === m.id).draft; return PRIORITY.map(([k, n]) => `<button class="menu-item" data-act="pick" data-val="${k}">${priIcon(k)}<span class="grow">${n}</span>${d.pri === k ? `<span class="check">${ic('check', 'sm')}</span>` : ''}</button>`).join(''); },
  pick(val, m) { S.triage.find((t) => t.id === m.id).draft.pri = +val; },
};
MENU_EXT.triProj = {
  items(m, item) { const d = S.triage.find((t) => t.id === m.id).draft; return S.projects.map((p) => item(p.id, esc(p.name), { check: d.project === p.id })).join(''); },
  pick(val, m) { S.triage.find((t) => t.id === m.id).draft.project = val; },
};
MENU_EXT.taskFilter = {
  items(m, item) {
    const f = S.board.filter || {};
    return `<div class="menu-label">优先级</div>` + PRIORITY.map(([k, n]) => `<button class="menu-item" data-act="pick" data-val="p:${k}">${priIcon(k)}<span class="grow">${n}</span>${f.pri === k ? `<span class="check">${ic('check', 'sm')}</span>` : ''}</button>`).join('')
      + `<div class="menu-sep"></div><div class="menu-label">标签</div>` + Object.entries(LABELS).map(([k, [n, c]]) => `<button class="menu-item" data-act="pick" data-val="l:${k}"><i class="lbl-dot" style="background:${c}"></i><span class="grow">${n}</span>${f.label === k ? `<span class="check">${ic('check', 'sm')}</span>` : ''}</button>`).join('')
      + (f.pri != null || f.label ? '<div class="menu-sep"></div>' + item('clear', '清除筛选', { icon: 'x' }) : '');
  },
  pick(val) {
    const f = (S.board.filter = S.board.filter || {});
    if (val === 'clear') { S.board.filter = {}; return; }
    const [k, v] = val.split(':');
    if (k === 'p') f.pri = f.pri === +v ? null : +v; else f.label = f.label === v ? null : v;
  },
};
MODAL_EXT.newIssue = (m, wrap) => {
  const st = m.st || (STATUS_NAME[m.id] ? m.id : 'todo'); const pri = m.pri ?? 3; const proj = m.proj || (route().b === 'proj' ? route().c : S.project);
  return wrap('新建任务', `<div class="field"><input class="input big" id="ni-title" autofocus placeholder="任务标题" value="${esc(m.title || '')}"></div>
    <div class="field"><textarea class="input" id="ni-desc" rows="3" placeholder="描述（可选）">${esc(m.desc || '')}</textarea></div>
    <div class="field"><label>项目</label><div class="seg wrap">${S.projects.map((p) => `<button class="${proj === p.id ? 'on' : ''}" data-act="niSet" data-k="proj" data-v="${p.id}">${esc(p.name)}</button>`).join('')}</div></div>
    <div class="field"><label>状态</label><div class="seg wrap">${ISSUE_STATUS.slice(0, 4).map(([k, n]) => `<button class="${st === k ? 'on' : ''}" data-act="niSet" data-k="st" data-v="${k}">${n}</button>`).join('')}</div></div>
    <div class="field"><label>优先级</label><div class="seg wrap">${PRIORITY.map(([k, n]) => `<button class="${pri === k ? 'on' : ''}" data-act="niSet" data-k="pri" data-v="${k}">${n}</button>`).join('')}</div></div>`,
    `<button class="btn" data-act="closeModal">取消</button><button class="btn primary" data-act="createIssue">创建</button>`);
};
function newIssueId() { return 'DYN-' + S.nextIssue++; }
function runIssue(i) {
  const model = i.who && i.who !== 'me' ? i.who : 'sonnet';
  const text = `${i.id} ${i.title}${i.desc ? '\n' + i.desc : ''}`;
  const [tid, sid] = openThread({ title: i.title.slice(0, 14), channel: 'main', model, device: 'win-desk', text, state: '读代码中', firstUser: { k: 'user', text } });
  S.dispatch[tid] = { quote: text, reason: `从任务板 ${i.id} 交给 AI`, summary: briefFor(i.title, i.project) };
  S.timeline[tid] = [{ time: now(), icon: 'fork', title: `开了会话 ${sid}，交给 win-desk 上的 ${modelName(model)}`, session: sid }, { time: now(), icon: 'search', title: '在读相关代码', running: true, session: sid }];
  i.thread = tid; i.who = model; i.status = 'progress'; logAct(i, `交给 ${modelName(model)} 执行，线程 ${tid}`);
  toast(`${modelName(model)} 开始执行 ${i.id}`, { label: '查看线程', go: '#/task/' + tid });
}
function acceptTriage(t, st) {
  const d = t.draft; const id = newIssueId();
  S.issues.unshift({ id, title: (document.querySelector(`[data-tri="${t.id}"]`) || {}).value || d.title, project: d.project, status: st, pri: d.pri, who: null, labels: d.labels, created: '刚刚', updated: '刚刚', from: t.source.split(' · ')[0], desc: d.desc, subs: (d.subs || []).map((x) => [x, 0]) });
  S.triage = S.triage.filter((x) => x !== t);
  return id;
}
Object.assign(ACT, {
  boardView(el) { S.board.view = el.dataset.v; render(); },
  back() { history.length > 1 ? history.back() : go('#/tasks'); },
  subToggle(el) { const i = issueById(el.dataset.id); const s = i.subs[+el.dataset.k]; s[1] = s[1] ? 0 : 1; render(); },
  issueRun(el) { runIssue(issueById(el.dataset.id)); },
  triAccept(el) { const t = S.triage.find((x) => x.id === el.dataset.id); const id = acceptTriage(t, el.dataset.st); toast(`已创建 ${id}，放进${STATUS_NAME[el.dataset.st]}`, { label: '查看', go: '#/tasks/i/' + id }); },
  triAcceptAll() { const n = S.triage.filter((t) => !t.busy).length; S.triage.filter((t) => !t.busy).forEach((t) => acceptTriage(t, 'todo')); toast(`已接受 ${n} 个需求，放进待办`); },
  triIgnore(el) { const t = S.triage.find((x) => x.id === el.dataset.id); S.triage = S.triage.filter((x) => x !== t); toast('已忽略', { label: '撤销', fn: () => { S.triage.unshift(t); render(); } }); },
  triMerge(el) { const t = S.triage.find((x) => x.id === el.dataset.id); const i = issueById(t.draft.dup); i.subs = [...(i.subs || []), ...t.draft.subs.map((x) => [x, 0])]; logAct(i, `合并了需求「${t.raw.slice(0, 18)}」`); S.triage = S.triage.filter((x) => x !== t); toast(`已合并到 ${i.id}`, { label: '查看', go: '#/tasks/i/' + i.id }); },
  niSet(el) { const m = S.modal; m.title = document.getElementById('ni-title').value; m.desc = document.getElementById('ni-desc').value; m[el.dataset.k] = el.dataset.k === 'pri' ? +el.dataset.v : el.dataset.v; render(); },
  createIssue() {
    const m = S.modal; const title = document.getElementById('ni-title').value.trim(); if (!title) { document.getElementById('ni-title').focus(); return; }
    const id = newIssueId();
    S.issues.unshift({ id, title, desc: document.getElementById('ni-desc').value.trim(), project: m.proj || (route().b === 'proj' ? route().c : S.project), status: m.st || (STATUS_NAME[m.id] ? m.id : 'todo'), pri: m.pri ?? 3, who: null, labels: [], created: '刚刚', updated: '刚刚', from: '你' });
    S.modal = null; toast(`已创建 ${id}`, { label: '打开', go: '#/tasks/i/' + id });
  },
});
// inline edits: title, description, add sub-task
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.issue) { const i = issueById(t.dataset.issue); if (t.value.trim() && t.value !== i.title) { i.title = t.value.trim(); logAct(i, '改了标题'); render(); } }
  if (t.dataset.issueDesc) { issueById(t.dataset.issueDesc).desc = t.value; }
  if (t.dataset.tri) { const x = S.triage.find((y) => y.id === t.dataset.tri); if (x) x.draft.title = t.value; }
});
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t.dataset && t.dataset.subAdd && e.key === 'Enter' && t.value.trim()) { const i = issueById(t.dataset.subAdd); i.subs = [...(i.subs || []), [t.value.trim(), 0]]; render(); setTimeout(() => { const n = document.querySelector('[data-sub-add]'); if (n) n.focus(); }, 0); }
  if (t.dataset && (t.dataset.issue || t.dataset.tri) && e.key === 'Enter') t.blur();
});
// drag a task between status groups / columns
document.addEventListener('dragstart', (e) => { const d = e.target.closest && e.target.closest('[data-drag]'); if (!d) return; S.board.drag = d.dataset.drag; e.dataTransfer.effectAllowed = 'move'; d.classList.add('dragging'); });
document.addEventListener('dragend', () => { S.board.drag = null; document.querySelectorAll('.drop-on, .dragging').forEach((x) => x.classList.remove('drop-on', 'dragging')); });
document.addEventListener('dragover', (e) => { const z = e.target.closest && e.target.closest('[data-drop]'); if (!z || !S.board.drag) return; e.preventDefault(); document.querySelectorAll('.drop-on').forEach((x) => x !== z && x.classList.remove('drop-on')); z.classList.add('drop-on'); });
document.addEventListener('drop', (e) => {
  const z = e.target.closest && e.target.closest('[data-drop]'); if (!z || !S.board.drag) return; e.preventDefault();
  const i = issueById(S.board.drag); const st = z.dataset.drop; S.board.drag = null;
  if (i && i.status !== st) { i.status = st; logAct(i, `把状态改为「${STATUS_NAME[st]}」`); toast(`${i.id} → ${STATUS_NAME[st]}`); } else render();
});
