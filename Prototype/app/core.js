/* Dynamic ADE prototype — core: state, helpers, routing, rail, menus, modals, actions, render, events.
   Views live in views/*.js and register themselves in VIEWS / MENU_EXT / MODAL_EXT / ACT. */
const $app = document.getElementById('app');
const qs = new URLSearchParams(location.search);
const STATIC = qs.has('static');
if (STATIC) document.body.classList.add('static');
const clone = (o) => JSON.parse(JSON.stringify(o));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/* ------------------------------------------------------------------ state */
const S = {
  theme: qs.get('theme') || (STATIC ? 'light' : localStorage.getItem('dade-theme')) || 'light',
  right: { chat: qs.get('panel') !== '0', task: true, proto: true, design: true, usage: false, integrations: true, review: true },
  chatFilter: 'run', sessFilter: 'all',
  asks: clone(ASKS), askDraft: {}, dispatch: clone(DISPATCH), sessView: {}, jumpTo: qs.get('jump'), located: null, askOpen: qs.get('ctx'),
  drafts: {}, chatModel: 'auto',
  threads: clone(THREADS), channels: clone(CHANNELS), tasks: clone(TASKS), sessions: clone(SESSIONS),
  transcripts: clone(TRANSCRIPTS), timeline: clone(TIMELINE), devices: clone(DEVICES), ints: clone(INTEGRATIONS),
  approvals: { 'ap-128': { state: 'pending' } },
  open: qs.get('ctx') ? { ['ctx-' + qs.get('ctx')]: true } : {}, paused: {}, typing: null, nextTask: 143, nextSess: 205,
  // prototype workbench: projects, design systems and pages (data-proto.js)
  projects: clone(PROJECTS), ci: clone(CI_RUNS), reviews: clone(REVIEWS), rel: { cur: '0.9.3', avail: '0.9.4', phase: null, kept: ['0.9.2', '0.9.1'] }, bots: clone(BOTS), ns: { model: 'sonnet', device: 'win-desk', project: 'shop' }, dss: clone(DESIGN_SYSTEMS), pages: clone(PAGES), project: 'shop',
  proto: { compare: true, dev: qs.has('protoDev'), node: null, focus: qs.get('focus') || 'need', zoom: 1, busy: null, confirmed: [], coding: false },
  // task board (data-tasks.js)
  issues: clone(ISSUES), triage: clone(TRIAGE), nextIssue: 131, board: { view: qs.get('board') ? 'board' : 'list', drag: null },
  renaming: null, showArchived: {},
  usage: { range: 'today', model: 'all', open: null, dev: qs.has('dev') },
  set: {
    'm.main': 'opus', 'm.backend': 'opus', 'm.front': 'gemini', 'm.debug': 'codex', 'm.design': 'opus',
    handoff: 'packet', autoSwitch: true, askSwitch: false, packetLimit: '3.5K',
    'dev.default': 'win-desk', 'dev.xcode': 'mac-mini', 'dev.android': 'win-desk',
    'n.system': true, 'n.mobile': true, 'n.approve': true, 'n.done': true, 'n.fail': true, 'n.every': false, 'n.quiet': '23:00 – 08:00', 'n.urgent': true,
    'q.warn': true, 'q.pause': false,
    'a.read': 'L0', 'a.commit': 'L0', 'a.push': 'L1', 'a.draft': 'L1', 'a.merge': 'L2', 'a.force': 'L2', 'a.delete': 'L2', 'a.release': 'L2',
    'review.auto': true, 'review.required': true, 'review.model': 'codex', 'review.block': 'P1', 'review.scope': 'diff', 'review.after': 'ask',
    'rel.auto': true, 'rel.idle': true, 'rel.channel': 'stable', 'rel.autoRelease': true, 'rel.ask': false,
    'ci.required': true, 'ci.autofix': true, 'ci.retries': '2', 'ci.after': 'ask',
    'net.magic': true, 'net.wake': true,
    font: 'sans', sessView: qs.get('view') || 'auto', lang: '简体中文',
    'acc.claude': true, 'acc.chatgpt': true, 'acc.gemini': true, 'acc.github': true,
  },
  menu: null, modal: null, toast: null, anim: {}, pal: { q: '', i: 0 },
};
const taskById = (id) => S.tasks.find((t) => t.id === id);
const sessById = (id) => S.sessions.find((s) => s.id === id);
// a thread (what you asked for) holds zero or more sessions (CLI runs); the newest unfinished one does the work
const threadSessions = (tid) => S.sessions.filter((s) => s.thread === tid);
const activeSession = (tid) => { const ss = threadSessions(tid); return ss.find((s) => s.status !== 'done') || ss[ss.length - 1]; };
// open a thread plus its first session, with your words and the Bot's brief at the top of the session
function openThread({ title, channel, model, device, text, state = '读交接摘要', firstUser }) {
  const tid = 'T-' + S.nextTask++; const sid = 'S-' + S.nextSess++;
  S.tasks.unshift({ id: tid, title, channel, status: 'run', model, device, progress: 0.06, tokens: '0.4K', cache: '—', started: now(), branch: `agent/${tid.toLowerCase()}`, sessions: [sid] });
  S.sessions.unshift({ id: sid, thread: tid, title: `${sid} ${title}`, model, device, status: 'run', time: now(), state, unread: true });
  S.transcripts[sid] = [firstUser || { k: 'user', via: 1, text }, { k: 'brief', task: tid }, { k: 'think', secs: 2, text: '先按交接摘要找到相关代码，列计划再动手。' }, { k: 'tool', verb: 'Glob', arg: 'apps/**/*.{ts,tsx}', running: true }];
  return [tid, sid];
}
const chById = (id) => S.channels.find((c) => c.id === id);
const projById = (id) => S.projects.find((p) => p.id === id);
const dsById = (id) => S.dss.find((d) => d.id === id);
const issueById = (id) => S.issues.find((i) => i.id === id);
const pendingCount = () => Object.values(S.approvals).filter((a) => a.state === 'pending').length;

/* ---------------------------------------------------------------- helpers */
const ST = { run: ['st-run', '进行中'], wait: ['st-wait', '等你批准'], done: ['st-done', '已完成'], fail: ['st-fail', '失败'], idle: ['st-idle', '空闲'], pause: ['st-pause', '已暂停'], online: ['st-done', '在线'], sleep: ['st-idle', '休眠'], offline: ['st-idle', '离线'] };
const status = (st, label) => { const [c, l] = ST[st] || ST.idle; return `<span class="status ${c}"><span class="d"></span>${label ?? l}</span>`; };
const dotOnly = (st) => `<span class="status ${(ST[st] || ST.idle)[0]}" style="margin-top:6px"><span class="d"></span></span>`;
const meter = (p, cls = '') => `<div class="meter ${cls}"><i style="width:${Math.round(p * 100)}%"></i></div>`;
const sw = (key, on, extra = '') => `<button class="switch ${on ? 'on' : ''}" data-act="sw" data-key="${key}" ${extra} aria-pressed="${on}"></button>`;
const avatar = (c, sm) => c.kind === 'bot'
  ? `<span class="av bot ${sm ? 'sm' : ''}">${ic('bot')}</span>`
  : `<span class="av ch ${sm ? 'sm' : ''} c-${((S.bots || {})[c.id] || {}).color || 'gray'}">${esc(c.name.slice(0, 1))}</span>`;
const sel = (menu, label, attrs = '', cls = '') => `<button class="select ${cls}" data-act="menu" data-menu="${menu}" ${attrs}>${label}${ic('down', 'xs')}</button>`;
const panelBtn = (view) => `<button class="icon-btn ${S.right[view] ? 'on' : ''}" data-act="togglePanel" data-view="${view}" data-tip="${S.right[view] ? '收起右栏' : '展开右栏'}">${ic('panelRight')}</button>`;
const rightHead = (title, view, extra = '') => `<div class="right-head"><div class="right-title">${title}</div>${extra}<button class="icon-btn" data-act="togglePanel" data-view="${view}" data-tip="收起">${ic('x', 'sm')}</button></div>`;
function toast(text, act) { S.toast = { text, act, id: Math.random(), fresh: true }; const id = S.toast.id; render(); setTimeout(() => { if (S.toast && S.toast.id === id) { S.toast = null; render(); } }, 3400); }

/* --------------------------------------------------------------- routing */
function route() { const [a = 'chat', b, c] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent); return { a: a || 'chat', b, c }; }
const go = (h) => { if (location.hash === h) render(); else location.hash = h; };

/* ------------------------------------------------------------------ rail */
const RAIL = [['chat', '对话', 'chat', '#/chat'], ['tasks', '任务', 'kanban', '#/tasks'], ['sessions', '会话', 'sessions', '#/sessions'], ['review', '审查', 'review', '#/review'], ['proto', '原型', 'proto', '#/proto']];
// 设备、集成、用量 are used less often: they live under 设置 so the rail stays short enough to scan at a glance
function rail(active) {
  const unread = S.channels.reduce((a, c) => a + c.unread, 0);
  return `<nav class="rail">
    <button class="logo" data-go="#/chat" data-tip="Dynamic">${LOGO}</button>
    ${RAIL.map(([k, l, i, h]) => `<button class="rail-btn ${active === k ? 'on' : ''}" data-go="${h}" data-tip="${l}">${ic(i, 'lg')}${k === 'chat' && unread ? `<span class="dot-badge">${unread}</span>` : ''}${k === 'tasks' && S.triage.length ? `<span class="dot-badge">${S.triage.length}</span>` : ''}${k === 'review' && reviewsNeedingYou().length ? `<span class="dot-badge">${reviewsNeedingYou().length}</span>` : ''}</button>`).join('')}
    <div class="rail-spacer"></div>
    <button class="rail-btn ${active === 'settings' ? 'on' : ''}" data-go="#/settings" data-tip="设置">${ic('settings', 'lg')}</button>
    <button class="me" data-act="menu" data-menu="me" data-tip="账号">我</button>
  </nav>`;
}

/* ------------------------------------------------------ extension points */
// Each views/*.js file registers into these, so a change to one area stays in one file.
const VIEWS = {};          // route segment -> (route) => { rail, list, main, right }
const MENU_EXT = {};       // menu kind -> { items(m, item), pick(val, m) }
const MODAL_EXT = {};      // modal type -> (m, wrap) => html
const SEND_EXT = {};       // composer key prefix -> (key, text) => void
const POST_RENDER = [];    // fns run after every render (measure DOM, position overlays)
const ROUTE_CHANGE = [];   // fns run when the hash route changes: (route, prevHash)

/* ------------------------------------------------------------ menus */
function menuItems(m) {
  const item = (val, label, { icon, check, sub, danger } = {}) => `<button class="menu-item ${danger ? 'danger' : ''}" data-act="pick" data-val="${esc(val)}">${icon ? `<span class="muted" style="display:grid">${ic(icon, 'sm')}</span>` : ''}<span class="grow ellipsis">${label}</span>${sub ? `<span class="sub">${sub}</span>` : ''}${check ? `<span class="check">${ic('check', 'sm')}</span>` : ''}</button>`;
  switch (m.kind) {
    case 'chatModel': return item('auto', '自动选择模型', { icon: 'sparkles', check: S.chatModel === 'auto' }) + '<div class="menu-sep"></div>' + MODELS.map((x) => item(x.id, x.name, { check: S.chatModel === x.id, sub: x.note })).join('');
    case 'sessModel': { const s = sessById(m.id); return `<div class="menu-label">切换后用交接包接续上下文</div>` + MODELS.map((x) => item(x.id, x.name, { check: s.model === x.id, sub: x.note })).join(''); }
    case 'sessDevice': { const s = sessById(m.id); return S.devices.map((d) => `<button class="menu-item" data-act="pick" data-val="${d.id}" ${d.status === 'offline' ? 'disabled style="opacity:.45;pointer-events:none"' : ''}><span class="muted" style="display:grid">${ic(d.icon, 'sm')}</span><span class="grow">${d.name}</span><span class="sub">${ST[d.status][1]}</span>${s.device === d.id ? `<span class="check">${ic('check', 'sm')}</span>` : ''}</button>`).join(''); }
    case 'attach': return item('file', '上传文件', { icon: 'clip' }) + item('image', '截图', { icon: 'image' }) + item('device', '从设备选文件', { icon: 'folder' }) + item('task', '引用任务', { icon: 'at' });
    case 'me': return `<div class="menu-label">本机账号 · Owner</div>` + item('account', '账号与订阅', { icon: 'user' }) + item('theme', S.theme === 'dark' ? '切到浅色' : '切到深色', { icon: S.theme === 'dark' ? 'sun' : 'moon' }) + item('keys', '快捷键', { icon: 'keyboard', sub: 'Ctrl /' }) + '<div class="menu-sep"></div>' + item('logout', '退出登录', { icon: 'logout' });
    case 'chatTitle': return item('bot', 'Bot 设置', { icon: 'bot' }) + item('mute', '静音', { icon: 'bell' }) + item('export', '导出记录', { icon: 'download' }) + (m.id !== 'main' ? '<div class="menu-sep"></div>' + item('archive', '归档', { icon: 'archive' }) + item('delete', '删除频道', { icon: 'trash', danger: true }) : '');
    case 'usageRange': return Object.entries(RANGE).map(([k, l]) => item(k, l, { check: S.usage.range === k })).join('');
    case 'usageModel': return item('all', '全部模型', { check: S.usage.model === 'all' }) + MODELS.map((x) => item(x.id, x.name, { check: S.usage.model === x.id })).join('');
    case 'setting': return (OPTS[m.opt] || []).map(([k, l]) => item(k, l, { check: S.set[m.key] === k })).join('');
    case 'sessMore': return item('copy', '复制会话 ID', { icon: 'copy' }) + item('handoff', '查看交接包', { icon: 'package' }) + item('export', '导出记录', { icon: 'download' }) + item('task', '查看任务详情', { icon: 'list' });
    case 'devMore': return item('restart', '重启 Worker', { icon: 'refresh' }) + item('logs', '查看日志', { icon: 'file' }) + '<div class="menu-sep"></div>' + item('remove', '移除设备', { icon: 'trash', danger: true });
    default: return MENU_EXT[m.kind] ? MENU_EXT[m.kind].items(m, item) : '';
  }
}
function menuHtml() {
  if (!S.menu) return '';
  const m = S.menu;
  return `<div class="layer clear" data-act="closeMenu"></div><div class="menu" id="menu" style="left:${m.x}px;top:${m.y}px;${m.anim ? '' : 'animation:none'}">${menuItems(m)}</div>`;
}
function pick(val) {
  const m = S.menu; S.menu = null;
  if (MENU_EXT[m.kind]) { MENU_EXT[m.kind].pick(val, m); render(); return; }
  switch (m.kind) {
    case 'chatModel': S.chatModel = val; break;
    case 'sessModel': {
      const s = sessById(m.id); if (s.model === val) break;
      const from = modelName(s.model); s.model = val;
      S.transcripts[m.id] = S.transcripts[m.id] || [];
      S.transcripts[m.id].push({ k: 'switch', text: `${from} 交接给 ${modelName(val)} · 交接包 2.6K tokens` }, { k: 'text', text: `已接手。我读了交接包里的 3 条已定决策和 4 个文件指针，接着做。` });
      S.stick = 'tr-' + m.id; toast(`已切换到 ${modelName(val)}，上下文用交接包接续`); return;
    }
    case 'sessDevice': { const s = sessById(m.id); if (s.device !== val) { s.device = val; toast(`会话会在 ${val} 上继续`); return; } break; }
    case 'attach': toast({ file: '已打开文件选择', image: '截图已添加', device: '正在读取 mac-mini 的文件列表…', task: '输入 @ 可以引用任务' }[val]); return;
    case 'me': if (val === 'account') return go('#/settings/account'); if (val === 'theme') return setTheme(S.theme === 'dark' ? 'light' : 'dark'); if (val === 'keys') { openModal('keys'); return; } toast('这是原型，不会真的退出'); return;
    case 'chatTitle': if (val === 'bot') return go('#/bot/' + m.id); if (val === 'archive' || val === 'delete') return MENU_EXT.chCtx.pick(val, m); toast({ mute: '已静音，需要你处理的事仍会通知你', export: '已导出为 Markdown' }[val]); return;
    case 'usageRange': S.usage.range = val; break;
    case 'usageModel': S.usage.model = val; S.usage.open = null; break;
    case 'setting': S.set[m.key] = val; toast('已保存'); return;
    case 'sessMore': if (val === 'handoff') return openModal('handoff', { id: m.id }); if (val === 'task') return go('#/task/' + ((sessById(m.id) || {}).thread || 'T-139')); toast(val === 'copy' ? `已复制 ${m.id}` : '已导出为 Markdown'); return;
    case 'devMore': toast({ restart: `${m.id} 上的 Worker 已重启`, logs: '日志已在终端打开', remove: '这是原型，设备没有被移除' }[val]); return;
  }
  render();
}

/* ------------------------------------------------------------ modals */
const HANDOFF = {
  'T-140': { head: 'Claude Opus 交接给 Gemini Pro · 2.8K tokens · 结构化交接包', packet: {
    taskGoal: '订单列表接口加分页，默认每页 20 条，前端列表也一起改', currentPhase: '后端分页完成，进入前端接入',
    completedSummary: ['order.service 改为 cursor 分页', '接口测试 24 项通过'],
    artifacts: [{ path: 'apps/api/src/order/order.service.ts', role: 'code', gitRef: 'a41c9e2' }, { path: 'docs/api/orders.yaml', role: 'api-contract' }],
    lockedDecisions: ['用 cursor 不用 offset', 'limit 上限 100', '默认 20 条'], failedAttempts: [{ approach: 'offset 分页', reason: '深翻页超过 2 秒' }],
    openQuestions: [], nextObjective: 'OrderList 接入 fetchNextPage，滚动到底自动加载，补 e2e' } },
  'T-139': { head: '主 Bot 交给 Claude Opus · 3.1K tokens · 结构化交接包', packet: {
    taskGoal: '登录页改成设计规范 v1.2，去掉「记住我」', currentPhase: '代码完成，等待合并审批',
    completedSummary: ['原型 v4 已生成并通过规范检查', 'LoginScreen 重写，测试 38 / 38 通过', 'PR #128 已创建'],
    artifacts: [{ path: 'prototype/login.v4.spec.json', role: 'prototype' }, { path: 'apps/mobile/src/auth/LoginScreen.tsx', role: 'code', gitRef: '8c2d1f0' }],
    lockedDecisions: ['验证码登录替代密码', '只保留 Apple 和微信', '按钮使用 color.primary'], failedAttempts: [],
    openQuestions: ['验证码倒计时是否显示秒数'], nextObjective: '用户批准后合并 PR #128 到 main' } },
};
function openModal(type, extra = {}) { S.modal = { type, ...extra }; S.anim.modal = true; S.menu = null; if (type === 'palette') S.pal = { q: '', i: 0 }; render(); setTimeout(() => { const el = document.querySelector('.modal [autofocus]'); if (el) el.focus(); }, 0); }
function paletteItems() {
  const items = [
    ...[['对话', '#/chat', 'chat'], ['会话', '#/sessions', 'sessions'], ['新建会话', '#/sessions/new', 'plus'], ['任务', '#/tasks', 'kanban'], ['需求收件箱', '#/tasks/inbox', 'inbox'], ['原型', '#/proto', 'proto'], ['设计规范', '#/proto/ds', 'palette'], ['设备', '#/devices', 'monitor'], ['集成', '#/integrations', 'blocks'], ['请求日志', '#/usage/log', 'list'], ['订阅额度', '#/usage/quota', 'gauge'], ['设置', '#/settings', 'settings']].map(([l, h, i]) => ({ l, h, i, g: '页面' })),
    ...S.tasks.filter((t) => !t.archived).map((t) => ({ l: `${t.id} ${t.title}`, h: '#/task/' + t.id, i: 'fork', g: '线程' })),
    ...S.sessions.map((s) => ({ l: s.title, h: '#/sessions/' + s.id, i: 'sessions', g: '会话', sub: modelName(s.model) })),
    ...S.channels.map((c) => ({ l: c.name, h: '#/chat/' + c.id, i: c.kind === 'bot' ? 'bot' : 'hash', g: '对话' })),
    ...S.devices.map((d) => ({ l: d.name, h: '#/devices/' + d.id, i: d.icon, g: '设备' })),
    { l: '新建频道', a: 'newChannel', i: 'hash', g: '操作' }, { l: '新建项目', a: 'newProject', i: 'folder', g: '操作' },
    { l: S.theme === 'dark' ? '切换到浅色模式' : '切换到深色模式', a: 'theme', i: 'moon', g: '操作' },
    { l: '新建会话', a: 'newSession', i: 'plus', g: '操作' },
    { l: '新建任务', a: 'newIssue', i: 'plus', g: '操作' },
    ...S.issues.map((x) => ({ l: x.title, h: '#/tasks/i/' + x.id, i: 'kanban', g: '任务', sub: x.id })),
  ];
  const q = S.pal.q.trim().toLowerCase();
  return q ? items.filter((x) => (x.l + (x.sub || '') + x.g).toLowerCase().includes(q)) : items;
}
function modalHtml() {
  const m = S.modal; if (!m) return '';
  const anim = S.anim.modal ? '' : 'style="animation:none"';
  const wrap = (title, body, foot = '', cls = '') => `<div class="modal-scrim" data-act="closeModal" ${anim}><div class="modal ${cls}" data-stop ${anim}><div class="modal-head"><div class="modal-title">${title}</div><button class="icon-btn" data-act="closeModal">${ic('x')}</button></div><div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div></div>`;
  switch (m.type) {
    case 'palette': {
      const items = paletteItems(); const i = Math.min(S.pal.i, Math.max(0, items.length - 1));
      let lastG = '';
      return `<div class="modal-scrim" data-act="closeModal" ${anim}><div class="modal palette" data-stop ${anim}><div class="palette-input">${ic('search')}<input id="pal-input" autofocus placeholder="搜索页面、会话、设备或操作" value="${esc(S.pal.q)}"><span class="kbd">Esc</span></div>
        <div class="palette-list">${items.map((x, k) => { const g = x.g !== lastG ? `<div class="menu-label">${x.g}</div>` : ''; lastG = x.g; return g + `<button class="menu-item ${k === i ? 'kb' : ''}" data-act="palGo" data-k="${k}"><span class="muted" style="display:grid">${ic(x.i, 'sm')}</span><span class="grow">${esc(x.l)}</span>${x.sub ? `<span class="sub">${x.sub}</span>` : ''}</button>`; }).join('') || '<div class="empty">没有找到</div>'}</div></div></div>`;
    }
    case 'handoff': {
      const th = (sessById(m.id) || {}).thread; const id = HANDOFF[m.id] ? m.id : HANDOFF[th] ? th : 'T-140'; const h = HANDOFF[id];
      return wrap(`交接包 · ${id}`, `<div class="muted" style="margin-bottom:10px">${h.head}</div><div class="code" style="white-space:pre-wrap">${esc(JSON.stringify(h.packet, null, 2))}</div>`, `<button class="btn" data-act="copy" data-v="handoff">${ic('copy', 'sm')}复制 JSON</button><button class="btn primary" data-act="closeModal">好的</button>`, 'wide');
    }
    case 'report': return wrap('测试报告', `<div class="rows">${['LoginScreen renders with tokens', 'removes RememberMe toggle', 'social login row a11y labels', 'code field sends sms once per 60s', 'login button uses color.primary'].map((t) => `<div class="r"><span style="color:var(--ok)">${ic('check', 'sm')}</span><span class="lbl mono">${t}</span><span class="muted">通过</span></div>`).join('')}<div class="r"><span class="lbl muted">还有 33 项全部通过</span></div></div>`, `<button class="btn primary" data-act="closeModal">关闭</button>`);
    case 'stop': return wrap('结束这个会话？', `<p style="margin:0;color:var(--text-200)">${esc(sessById(m.id).title)} 正在运行的命令会被中止，worktree 和分支会保留。</p>`, `<button class="btn" data-act="closeModal">取消</button><button class="btn primary" data-act="stopSession" data-id="${m.id}">结束会话</button>`);
    case 'newSession': return wrap('新建会话', `<div class="field"><label>要做什么</label><textarea class="input" id="ns-text" rows="3" autofocus placeholder="例如：给订单列表加筛选"></textarea></div>
        <div class="field"><label>模型</label><div class="seg">${MODELS.map((x, k) => `<button class="${(m.model || 'sonnet') === x.id ? 'on' : ''}" data-act="nsModel" data-v="${x.id}">${x.name}</button>`).join('')}</div></div>
        <div class="field"><label>设备</label><div class="seg">${S.devices.filter((d) => d.status !== 'offline').map((d) => `<button class="${(m.device || 'win-desk') === d.id ? 'on' : ''}" data-act="nsDevice" data-v="${d.id}">${d.name}</button>`).join('')}</div></div>`,
      `<button class="btn" data-act="closeModal">取消</button><button class="btn primary" data-act="createSession">开始</button>`);
    case 'terminal': return wrap(`终端 · ${m.id}`, `<div class="term"><span class="p">${m.id}</span> ~ % git worktree list\n/Users/dev/app            a41c9e2 [main]\n/Users/dev/wt/t-139       8c2d1f0 [agent/t-139-login]\n<span class="p">${m.id}</span> ~ % claude --version\n<span class="g">2.1.0 (Claude Code)</span>\n<span class="p">${m.id}</span> ~ % <input id="term-in" autofocus spellcheck="false"></div>`, '', 'wide');
    case 'intDetail': { const it = S.ints.find((x) => x.id === m.id); return wrap(it.name, `<div class="rows"><div class="r"><span class="lbl">状态</span>${status(it.on ? 'done' : 'idle', it.on ? '已启用' : '已停用')}</div><div class="r"><span class="lbl">范围</span><span class="row" style="gap:6px">${it.where.map((w) => `<span class="tag">${esc(w)}</span>`).join('')}</span></div><div class="r"><span class="lbl">审批级别</span><span>${it.cat === 'cli' ? '按命令判断' : 'L0 读 · L2 写'}</span></div><div class="r"><span class="lbl">今天调用</span><span class="num">${it.on ? 37 + it.name.length : 0} 次</span></div></div>`, `<button class="btn ${it.on ? 'danger ghost' : 'primary'}" data-act="sw" data-key="int:${it.id}" data-close="1">${it.on ? '停用' : '启用'}</button><button class="btn" data-act="closeModal">完成</button>`); }
    case 'connect': return wrap('添加集成', `<div class="rows">${[['App Store Connect', 'phone', 'TestFlight 与上架'], ['Google Play Console', 'phone', '内测与上架'], ['Supabase', 'package', '数据库 · 只读'], ['Cloudflare', 'zap', '部署与 DNS 回调'], ['自定义 MCP Server', 'component', '填写地址或命令']].map(([n, i, d]) => `<div class="r"><div class="tile" style="width:34px;height:34px">${ic(i, 'sm')}</div><span class="lbl">${n}</span><span class="muted">${d}</span><button class="btn" data-act="addInt" data-v="${n}">连接</button></div>`).join('')}</div>`);
    case 'addDevice': return wrap('接入新设备', `<p style="margin:0 0 12px;color:var(--text-200)">在新设备上运行这条命令。它会加入你的 Tailscale 网络，并作为 Worker 注册到 mac-mini。</p><div class="code">curl -fsSL https://hub.dynamic.local/install.sh | sh</div>`, `<button class="btn" data-act="copy" data-v="install">${ic('copy', 'sm')}复制命令</button><button class="btn primary" data-act="closeModal">完成</button>`);
    case 'keys': return wrap('快捷键', `<div class="rows">${[['搜索与跳转', 'Ctrl K'], ['发送消息', 'Enter'], ['换行', 'Shift Enter'], ['关闭弹窗或菜单', 'Esc']].map(([a, k]) => `<div class="r"><span class="lbl">${a}</span><span class="row" style="gap:4px">${k.split(' ').map((x) => `<span class="kbd">${x}</span>`).join('')}</span></div>`).join('')}</div>`);
    case 'reject': return wrap('拒绝合并', `<div class="field"><label>告诉 Bot 要改什么</label><textarea class="input" id="rej-text" rows="3" autofocus placeholder="例如：验证码按钮倒计时要显示秒数"></textarea></div>`, `<button class="btn" data-act="closeModal">取消</button><button class="btn primary" data-act="confirmReject" data-id="${m.id}">拒绝并退回修改</button>`);
    default: return MODAL_EXT[m.type] ? MODAL_EXT[m.type](m, wrap) : '';
  }
}

/* ------------------------------------------------------------- actions */
function setTheme(t) { S.theme = t; localStorage.setItem('dade-theme', t); S.menu = null; render(); }
function effectiveTheme() { return S.theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : S.theme; }
function approve(id) {
  S.approvals[id] = { state: 'approved', time: now() };
  const t = taskById('T-139'); t.status = 'done'; t.progress = 1;
  const s = sessById('S-201'); s.status = 'done'; s.state = '已合并';
  ['main', 'mobile'].forEach((c) => { const ch = chById(c); ch.preview = 'PR #128 已合并到 main'; });
  toast('PR #128 已合并到 main', { label: '查看线程', go: '#/task/T-139' });
}
// The main Bot is a dispatcher, never the worker. Every message goes one of three ways:
//   answer  — a quick unrelated question: reply right here, no thread
//   follow  — more detail for a thread that is already running: forward your words to it
//   new     — a new requirement: open a new thread, copy your words in verbatim, write a brief, pick a model
function routeIntent(text) {
  if (/天气|几点|几号|星期几|今天周几|下雨/.test(text) && !/页面|接口|代码|项目|推送/.test(text)) return { kind: 'answer' };
  const live = (id) => taskById(id) && taskById(id).status !== 'done';
  const hit = [[/分页|每页|订单列表/, 'T-140'], [/推送|通知|FCM/, 'T-142'], [/登录页|记住我|验证码/, 'T-139']].find(([re, id]) => re.test(text) && live(id));
  if (hit && /那个|再|也|顺便|改成|还有|别|加个|另外/.test(text)) return { kind: 'follow', task: hit[1] };
  return { kind: 'new' };
}
function quickAnswer(text) {
  if (/天气|下雨/.test(text)) return '今天多云，12 到 18 度，傍晚有小雨的可能，出门带把伞。';
  if (/几点/.test(text)) return `现在是 ${now()}。`;
  const d = new Date(); return `今天是 ${d.getMonth() + 1} 月 ${d.getDate()} 日，星期${'日一二三四五六'[d.getDay()]}。`;
}
function pickModel(text) {
  if (S.chatModel !== 'auto') return [S.chatModel, '你在输入框里指定了这个模型'];
  const rules = [[/崩|报错|收不到|失败|修复|bug|查一下|不对/i, 'm.debug', '排查问题'], [/原型|设计|好看|规范/, 'm.design', '设计原型'], [/页面|样式|按钮|列表|界面|交互|动画/, 'm.front', '改前端'], [/接口|数据库|服务端|导出|后端|SQL|缓存/i, 'm.backend', '写后端']];
  const r = rules.find(([re]) => re.test(text));
  return r ? [S.set[r[1]], r[2]] : ['sonnet', '一般改动，省额度'];
}
function briefFor(text, project) {
  const others = S.tasks.filter((t) => t.status !== 'done').map((t) => t.id).slice(0, 3);
  return [`目标：${text.replace(/[。！!]+$/, '')}`, `项目：${projById(project).name}`, others.length ? `边界：和正在进行的 ${others.join('、')} 无关，不要改它们的文件` : '边界：只改和这件事相关的文件', '完成标准：测试通过；合并到 main 前要你批准'];
}
function sendChat(key, text) {
  const id = key.replace(/^chat-/, '');
  const th = S.threads[id]; const ch = chById(id);
  th.push({ k: 'user', time: now(), text });
  ch.preview = text; ch.time = now();
  S.drafts[key] = ''; S.typing = id; S.stick = 'th-' + id; render();
  const route = routeIntent(text);
  setTimeout(() => {
    S.typing = null;
    if (route.kind === 'answer') {
      th.push({ k: 'bot', time: now(), text: quickAnswer(text) });
      ch.preview = '已回答';
    } else if (route.kind === 'follow') {
      const t = taskById(route.task); const s = activeSession(route.task);
      if (s) { (S.transcripts[s.id] = S.transcripts[s.id] || []).push({ k: 'user', via: 1, text }); s.state = '收到你的补充'; s.unread = true; s.time = now(); }
      (S.timeline[t.id] = S.timeline[t.id] || []).push({ time: now(), icon: 'user', title: `你补充：${text}` });
      th.push({ k: 'bot', time: now(), text: `这是对 ${t.id} 的补充，原话已经转给它，${modelName(t.model)} 做完手头这一步就按你说的改。` });
      th.push({ k: 'fork', task: t.id, text: `已转到 ${t.id} ${t.title}` });
      ch.preview = `已转给 ${t.id}`;
    } else {
      const short = text.replace(/[，。,.!！?？\s]+/g, ' ').trim().slice(0, 14);
      const [model, reason] = pickModel(text);
      const project = (chById(id) || {}).project || (typeof draftFrom === 'function' ? draftFrom(text).project : S.project);
      const device = /iOS|iPhone|Xcode|Mac/i.test(text) ? 'mac-mini' : 'win-desk';
      const [tid, sid] = openThread({ title: short, channel: id, model, device, text });
      taskById(tid).project = project;
      S.dispatch[tid] = { quote: text, reason, summary: briefFor(text, project) };
      S.timeline[tid] = [{ time: now(), icon: 'fork', title: `开了会话 ${sid}，交给 ${device} 上的 ${modelName(model)}`, session: sid }, { time: now(), icon: 'search', title: '在读相关代码', running: true, session: sid }];
      const iid = 'DYN-' + S.nextIssue++;
      S.issues.unshift({ id: iid, title: text.replace(/[，。,.!！?？]+$/, '').slice(0, 26), project, status: 'progress', pri: 3, who: model, labels: ['feat'], thread: tid, created: '刚刚', updated: '刚刚', from: '对话 · ' + ch.name, desc: text });
      th.push({ k: 'bot', time: now(), text: `这是「${projById(project).name}」的需求。我开了新线程 ${tid}，交给 ${modelName(model)}，也记到了任务板 ${iid}。有进展我在这里告诉你。` });
      th.push({ k: 'dispatch', task: tid, quote: text });
      ch.preview = `已开新线程 ${tid}`;
    }
    S.stick = 'th-' + id; render();
  }, 900);
}
function send(key) {
  const text = (S.drafts[key] || '').trim(); if (!text) return;
  if (key.startsWith('chat-')) return sendChat(key, text);
  if (key.startsWith('sess-') && typeof sendSession === 'function') return sendSession(key.slice(5), text);
  if (key === 'new') { S.drafts.new = ''; location.hash = '#/chat/main'; S.drafts['chat-main'] = text; setTimeout(() => sendChat('chat-main', text), 30); return; }
  const ext = Object.keys(SEND_EXT).find((p) => key.startsWith(p));
  if (ext) return SEND_EXT[ext](key, text);
}
const ACT = {
  menu(el) { const r = el.getBoundingClientRect(); S.menu = { kind: el.dataset.menu, id: el.dataset.id, key: el.dataset.key, opt: el.dataset.opt, x: r.left, y: r.bottom + 6, top: r.top, right: r.right, anim: true }; render(); placeMenu(); },
  closeMenu() { S.menu = null; render(); },
  pick(el) { pick(el.dataset.val); },
  palette() { openModal('palette'); },
  modal(el) { openModal(el.dataset.modal, { id: el.dataset.id, n: el.dataset.n }); },
  closeModal(el, e) { if (e && e.target.closest('[data-stop]') && !el.matches('.icon-btn, .btn')) return; S.modal = null; render(); },
  togglePanel(el) { const v = el.dataset.view; S.right[v] = !S.right[v]; if (S.right[v]) S.anim.right = true; render(); },
  chatFilter(el) { S.chatFilter = el.dataset.v; render(); },
  toggle(el) { const k = el.dataset.key; S.open[k] = el.dataset.open !== '1'; render(); },
  approve(el) { approve(el.dataset.id); },
  reject(el) { openModal('reject', { id: el.dataset.id }); },
  confirmReject(el) { const why = (document.getElementById('rej-text') || {}).value || ''; S.approvals[el.dataset.id] = { state: 'rejected', time: now() }; const t = taskById('T-139'); t.status = 'run'; t.progress = 0.75; S.modal = null; const s = sessById('S-201'); s.status = 'run'; s.state = '按你的意见修改'; if (why.trim()) S.transcripts['S-201'].push({ k: 'user', text: why.trim() }); toast('已退回 T-139，Bot 会按你的意见修改', { label: '查看线程', go: '#/task/T-139' }); },
  openPR(el) { toast(`已在浏览器打开 PR #${el.dataset.pr}`); },
  send(el) { send(el.dataset.key); },
  quick(el) { const v = el.dataset.v; if (v === '审阅原型') return go('#/proto'); if (v === '看看今天的用量') return go('#/usage/log'); S.drafts.new = v === '开发新功能' ? '帮我给订单列表加一个按状态筛选的功能' : '订单详情页偶尔白屏，帮我查一下原因'; render(); const t = document.getElementById('cmp-new'); if (t) { t.focus(); t.selectionStart = t.value.length; } },
  nsModel(el) { S.modal.model = el.dataset.v; keepNs(); render(); },
  nsDevice(el) { S.modal.device = el.dataset.v; keepNs(); render(); },
  createSession() {
    const text = (document.getElementById('ns-text') || {}).value?.trim() || '新的会话';
    const m = S.modal; const sid = 'S-' + S.nextSess++; const model = m.model || 'sonnet'; const device = m.device || 'win-desk';
    S.sessions.unshift({ id: sid, title: `${sid} ${text.slice(0, 14)}`, model, device, status: 'run', time: now(), state: '刚开始' });
    S.transcripts[sid] = [{ k: 'user', text }, { k: 'tool', verb: 'Read', arg: 'README.md', running: true }];
    S.modal = null; go('#/sessions/' + sid);
  },
  copy(el) { navigator.clipboard?.writeText(el.dataset.v).catch(() => {}); toast('已复制'); },
  toastOnly(el) { toast(el.dataset.msg); },
  sw(el) {
    const k = el.dataset.key;
    if (k === 'usageDev') { S.usage.dev = !S.usage.dev; if (S.usage.dev) go('#/usage/dev'); else if (route().b === 'dev') go('#/usage/log'); else render(); return; }
    if (k.startsWith('int:')) { const it = S.ints.find((x) => x.id === k.slice(4)); it.on = !it.on; if (el.dataset.close) S.modal = null; toast(`${it.name} 已${it.on ? '启用' : '停用'}`); return; }
    S.set[k] = !S.set[k]; render();
  },
  setv(el) { S.set[el.dataset.key] = el.dataset.v; render(); },
  theme(el) { setTheme(el.dataset.v); },
  wake(el) { const d = S.devices.find((x) => x.id === el.dataset.id); toast(`正在唤醒 ${d.name}…`); setTimeout(() => { d.status = 'online'; d.cpu = 4; d.mem = [3.1, 16]; d.latency = '11 ms'; d.uptime = '刚刚'; toast(`${d.name} 已上线`); }, 1500); },
  connectDevice(el) { const d = S.devices.find((x) => x.id === el.dataset.id); toast('正在等待设备注册…'); setTimeout(() => { d.status = 'online'; d.cpu = 2; d.mem = [5.8, 64]; d.disk = [140, 2048]; d.latency = '14 ms'; d.uptime = '刚刚'; toast(`${d.name} 已接入`); }, 1600); },
  addInt(el) { const n = el.dataset.v; S.ints.push({ id: 'x' + Math.random().toString(36).slice(2, 6), cat: n === 'Cloudflare' ? 'hook' : 'mcp', name: n, icon: /Store|Play/.test(n) ? 'phone' : n === 'Cloudflare' ? 'zap' : 'component', where: ['新添加'], on: true }); S.modal = null; toast(`${n} 已连接`); },
  reqOpen(el) { S.usage.open = S.usage.open === el.dataset.id ? null : el.dataset.id; render(); },
  palGo(el) { palGo(+el.dataset.k); },
  toastGo(el) { const a = S.toast && S.toast.act; S.toast = null; if (a && a.fn) a.fn(); else if (a && a.go) go(a.go); else render(); },
};
function keepNs() { const t = document.getElementById('ns-text'); if (t) S.modal.text = t.value; }
function palGo(k) {
  const x = paletteItems()[k]; if (!x) return; S.modal = null;
  if (x.h) return go(x.h);
  if (x.a === 'theme') return setTheme(S.theme === 'dark' ? 'light' : 'dark');
  if (x.a === 'newSession') return go('#/sessions/new');
  if (x.a === 'newChannel') return openModal('newChannel');
  if (x.a === 'newProject') return openModal('newProject', { from: 'chat' });
  if (x.a === 'newIssue') return openModal('newIssue');
}
function placeMenu() {
  const el = document.getElementById('menu'); if (!el || !S.menu) return;
  const m = S.menu; const r = el.getBoundingClientRect();
  let x = m.x, y = m.y;
  if (x + r.width > innerWidth - 8) x = Math.max(8, m.right - r.width);
  if (y + r.height > innerHeight - 8) y = Math.max(8, m.top - r.height - 6);
  el.style.left = x + 'px'; el.style.top = y + 'px'; m.x = x; m.y = y; m.anim = false;
}

/* -------------------------------------------------------------- render */
let lastRoute = '';
let rendering = false;
// render() can be re-entered from a blur/change handler fired while the old DOM is being removed; defer that one.
function render() {
  if (rendering) { setTimeout(render, 0); return; }
  rendering = true;
  try { renderNow(); } finally { rendering = false; }
}
function renderNow() {
  const theme = effectiveTheme();
  document.documentElement.dataset.theme = theme;
  document.body.classList.toggle('serif-msgs', S.set.font === 'serif');
  const r = route();
  const routeKey = location.hash;
  const routeChanged = routeKey !== lastRoute; const prevHash = lastRoute; lastRoute = routeKey;
  if (routeChanged) ROUTE_CHANGE.forEach((f) => f(r, prevHash));
  const scrolls = {};
  document.querySelectorAll('[data-scroll]').forEach((el) => { scrolls[el.dataset.scroll] = el.scrollTop; });
  const ae = document.activeElement; const focusId = ae && ae.id; const selS = ae && ae.selectionStart; const selE = ae && ae.selectionEnd;
  // text typed into a dialog survives re-renders (e.g. opening a menu inside it)
  const typed = {}; document.querySelectorAll('.modal-scrim input[id], .modal-scrim textarea[id]').forEach((el) => { typed[el.id] = el.value; });
  const v = (VIEWS[r.a] || VIEWS.chat)(r);
  const rightAnim = S.anim.right ? ' enter' : '';
  $app.innerHTML = `<div class="app">${rail(v.rail)}${v.list ? `<aside class="list">${v.list}</aside>` : ''}<main class="main">${v.main}</main>${v.right ? `<aside class="right${rightAnim}">${v.right}</aside>` : ''}</div>${menuHtml()}${modalHtml()}`;
  Object.entries(typed).forEach(([id, val]) => { const el = document.getElementById(id); if (el && !el.value && val) el.value = val; });
  placeToast();
  S.anim = {};
  if (S.toast) S.toast.fresh = false;
  if (S.menu) S.menu.anim = false;
  document.querySelectorAll('[data-scroll]').forEach((el) => {
    const k = el.dataset.scroll;
    if ((routeChanged && el.hasAttribute('data-stick')) || S.stick === k) el.scrollTop = el.scrollHeight;
    else if (scrolls[k] != null) el.scrollTop = scrolls[k];
  });
  S.stick = null;
  if (focusId) { const el = document.getElementById(focusId); if (el) { el.focus(); try { el.setSelectionRange(selS, selE); } catch (_) {} } }
  if (S.modal && S.modal.type === 'newSession' && S.modal.text) { const t = document.getElementById('ns-text'); if (t && !t.value) t.value = S.modal.text; }
  document.querySelectorAll('textarea[data-draft]').forEach(autosize);
  POST_RENDER.forEach((f) => f(r));
  hideTip();
}
// Notifications sit in the empty middle of the current header bar, so they never cover the composer
// or any control. If the header has no room, they fall back to the top-right corner below the header.
function placeToast() {
  if (!S.toast) return;
  const t = document.createElement('div');
  t.className = `toast ${S.toast.fresh ? '' : 'still'}`;
  t.innerHTML = `${ic('okCircle', 'sm')}<span class="ellipsis">${esc(S.toast.text)}</span>${S.toast.act ? `<button class="t-act" data-act="toastGo">${S.toast.act.label}</button>` : ''}`;
  const slot = [...document.querySelectorAll('.main > .main-head > .grow')].find((g) => g.clientWidth >= 240);
  if (slot) { slot.classList.add('toast-slot'); slot.appendChild(t); }
  else { t.classList.add('floating'); document.body.appendChild(t); }
}
function autosize(t) { t.style.height = 'auto'; t.style.height = Math.min(200, t.scrollHeight) + 'px'; }

/* --------------------------------------------------------------- events */
document.addEventListener('click', (e) => {
  const actEl = e.target.closest('[data-act]');
  const goEl = e.target.closest('[data-go]');
  // inner action wins over outer navigation
  if (actEl && (!goEl || goEl.contains(actEl))) {
    if (actEl.dataset.act === 'closeModal' && actEl.classList.contains('modal-scrim') && e.target.closest('[data-stop]')) return;
    if (actEl.dataset.act === 'closeMenu' || !actEl.closest('.menu')) { /* fallthrough */ }
    if (S.menu && !actEl.closest('.menu') && actEl.dataset.act !== 'closeMenu' && actEl.dataset.act !== 'menu') S.menu = null;
    e.preventDefault();
    const fn = ACT[actEl.dataset.act]; if (fn) fn(actEl, e);
    return;
  }
  if (goEl) { e.preventDefault(); S.menu = null; if (S.modal && !goEl.closest('.modal')) S.modal = null; if (goEl.closest('.modal')) S.modal = null; go(goEl.dataset.go); }
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.matches('textarea[data-draft]')) { S.drafts[t.dataset.draft] = t.value; autosize(t); const b = t.closest('.composer').querySelector('.send'); b.classList.toggle('off', !t.value.trim()); }
  if (t.id === 'pal-input') { S.pal.q = t.value; S.pal.i = 0; render(); }
});
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openModal('palette'); return; }
  if ((e.ctrlKey || e.metaKey) && e.key === '/') { e.preventDefault(); openModal('keys'); return; }
  if (e.key === 'Escape') { if (S.menu) { S.menu = null; render(); } else if (S.modal) { S.modal = null; render(); } return; }
  if (t.matches && t.matches('textarea[data-draft]') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(t.dataset.draft); return; }
  if (t.id === 'pal-input') {
    const n = paletteItems().length;
    if (e.key === 'ArrowDown') { e.preventDefault(); S.pal.i = Math.min(n - 1, S.pal.i + 1); render(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); S.pal.i = Math.max(0, S.pal.i - 1); render(); }
    if (e.key === 'Enter') { e.preventDefault(); palGo(S.pal.i); }
  }
  if (t.id === 'term-in' && e.key === 'Enter') {
    const v = t.value; const out = { ls: 'app  wt  .claude', pwd: '/Users/dev', whoami: 'dev', 'git status': 'On branch main\nnothing to commit, working tree clean' }[v.trim()] ?? (v.trim() ? `zsh: ${v.trim().split(' ')[0]}: 原型里的终端只认识 ls、pwd、whoami、git status` : '');
    const term = t.closest('.term'); t.remove();
    term.insertAdjacentHTML('beforeend', `${esc(v)}\n${out ? esc(out) + '\n' : ''}<span class="p">${S.modal.id}</span> ~ % <input id="term-in" spellcheck="false">`);
    document.getElementById('term-in').focus();
  }
});
// hover links between change list / tree and phone markers
document.addEventListener('mouseover', (e) => {
  const h = e.target.closest('[data-hot]');
  document.querySelectorAll('.hot').forEach((x) => x.classList.remove('hot'));
  if (h) { const k = h.dataset.hot; document.querySelectorAll(`[data-target="${k}"], [data-hot="${k}"]`).forEach((x) => x.classList.add('hot')); }
  const tip = e.target.closest('[data-tip]');
  if (tip) showTip(tip); else hideTip();
});
let tipEl = null;
function showTip(el) {
  if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'tooltip'; document.body.appendChild(tipEl); }
  tipEl.textContent = el.dataset.tip; tipEl.style.display = 'block';
  const r = el.getBoundingClientRect(); const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  if (el.closest('.rail')) { tipEl.style.left = r.right + 8 + 'px'; tipEl.style.top = r.top + r.height / 2 - h / 2 + 'px'; }
  else { let x = r.left + r.width / 2 - w / 2; x = Math.max(6, Math.min(innerWidth - w - 6, x)); let y = r.bottom + 6; if (y + h > innerHeight - 6) y = r.top - h - 6; tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px'; }
}
function hideTip() { if (tipEl) tipEl.style.display = 'none'; }
window.addEventListener('hashchange', () => { S.menu = null; render(); });
// right-click menus: any element with data-ctx="<menu kind>" data-id="..."
document.addEventListener('contextmenu', (e) => {
  const el = e.target.closest('[data-ctx]'); if (!el) return;
  e.preventDefault();
  S.menu = { kind: el.dataset.ctx, id: el.dataset.id, x: e.clientX, y: e.clientY, top: e.clientY, right: e.clientX, anim: true };
  render(); placeMenu();
});
// single-key shortcuts (only when not typing)
document.addEventListener('keydown', (e) => {
  const t = e.target; if (e.ctrlKey || e.metaKey || e.altKey || S.modal) return;
  if (t.matches && t.matches('input, textarea, [contenteditable]')) return;
  if (e.key === 'c' && route().a === 'tasks') { e.preventDefault(); openModal('newIssue'); }
});
let winSize = innerWidth + 'x' + innerHeight;
window.addEventListener('resize', () => { const n = innerWidth + 'x' + innerHeight; if (n === winSize) return; winSize = n; if (S.menu && !STATIC) { S.menu = null; render(); } });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (S.theme === 'system') render(); });
