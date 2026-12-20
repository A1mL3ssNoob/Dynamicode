/* Dynamic ADE prototype — channels, projects in the chat list, and shaping each Bot.
   There is only one agent. A channel is a context boundary: talking in it decides which project's memory, rules,
   repo and people come along. Its "Bot" is an identity config the same agent loads there (name, reporting style,
   presets, rules, memory), not a separate agent that runs on its own. */
const BOT_COLORS = ['blue', 'green', 'purple', 'orange', 'pink', 'gray'];
const botOf = (id) => S.bots[id] || (S.bots[id] = { name: (chById(id) || {}).name + ' Bot', color: 'gray', tone: 'brief', report: 'key', model: 'auto', presets: [], rules: [], memory: [] });
const chProject = (c) => c && c.project && projById(c.project);
// which project a thread belongs to: set when it was opened, else the channel it came from
const taskProject = (t) => (t && t.project ? projById(t.project) : chProject(chById(t && t.channel)));
// what goes into every request for this Bot: rules + the memory marked always-on (preferences and decisions)
const presetRules = (b) => (b.presets || []).flatMap((k) => (BOT_PRESETS.find((p) => p[0] === k) || [])[2] || []);
const botTokens = (b) => Math.round(([...presetRules(b), ...b.rules, ...b.memory.filter((m) => m[0] !== 'proj').map((m) => m[1])].join('').length * 1.6 + 220) / 100) / 10;

function chItem(c, active) {
  return `<button class="item tall ${c.id === active ? 'on' : ''}" data-go="#/chat/${c.id}" data-ctx="chCtx" data-id="${c.id}">
    ${avatar(c)}
    <div class="col grow" style="gap:1px">
      <div class="row"><span class="grow ellipsis" style="font-weight:${c.unread ? 600 : 500};color:var(--text-0)">${esc(c.name)}</span><span class="tail num">${c.time}</span></div>
      <div class="row"><span class="grow ellipsis muted">${esc(c.preview)}</span>${c.unread ? `<span class="badge-n">${c.unread}</span>` : ''}</div>
    </div>
  </button>`;
}
// main Bot on top, then one section per project with its channels, then channels outside any project
function chatList(active) {
  const live = S.channels.filter((c) => !c.archived);
  const main = live.find((c) => c.kind === 'bot');
  const groups = S.projects.map((p) => [p, live.filter((c) => c.project === p.id)]).filter(([, cs]) => cs.length);
  const loose = live.filter((c) => c.kind !== 'bot' && !chProject(c));
  const arch = S.channels.filter((c) => c.archived);
  const head = (label, pid) => `<div class="list-section ch-sec"><span class="grow ellipsis">${esc(label)}</span>
    <button class="icon-btn sm" data-act="modal" data-modal="newChannel" data-id="${pid || ''}" data-tip="在这里新建频道">${ic('plus', 'xs')}</button>
    ${pid ? `<button class="icon-btn sm" data-act="menu" data-menu="projCtx" data-id="${pid}" data-tip="项目">${ic('more', 'xs')}</button>` : ''}</div>`;
  return `<div class="list-head"><div class="list-title">对话</div>
      <button class="icon-btn" data-act="palette" data-tip="搜索 Ctrl K">${ic('search')}</button>
      <button class="icon-btn" data-act="menu" data-menu="chatAdd" data-tip="新建频道或项目">${ic('plus')}</button></div>
    <div class="list-body scroll" data-scroll="chat-list">
      ${main ? chItem(main, active) : ''}
      ${groups.map(([p, cs]) => head(p.name, p.id) + cs.map((c) => chItem(c, active)).join('')).join('')}
      ${loose.length ? head('不属于项目') + loose.map((c) => chItem(c, active)).join('') : ''}
      ${arch.length ? `<button class="list-section toggle" data-act="toggleArchived" data-key="chat">已归档 ${arch.length}${ic(S.showArchived.chat ? 'up' : 'down', 'xs')}</button>${S.showArchived.chat ? arch.map((c) => chItem(c, active)).join('') : ''}` : ''}
    </div>`;
}

/* ------------------------------------------------------------ menus */
MENU_EXT.chatAdd = {
  items: (m, item) => item('channel', '新建频道', { icon: 'hash' }) + item('project', '新建项目', { icon: 'folder' }),
  pick(val) { if (val === 'channel') openModal('newChannel'); else openModal('newProject', { from: 'chat' }); },
};
MENU_EXT.chCtx = {
  items(m, item) {
    const c = chById(m.id); if (!c) return '';
    if (c.kind === 'bot') return item('bot', 'Bot 设置', { icon: 'bot' }) + item('mute', '静音', { icon: 'bell' });
    return item('bot', 'Bot 设置', { icon: 'bot' }) + item('rename', '重命名', { icon: 'edit' }) + item('move', '移到其他项目', { icon: 'folder' }) + item('mute', '静音', { icon: 'bell' })
      + '<div class="menu-sep"></div>' + item('archive', c.archived ? '移出归档' : '归档', { icon: 'archive' }) + item('delete', '删除频道', { icon: 'trash', danger: true });
  },
  pick(val, m) {
    const c = chById(m.id);
    if (val === 'bot' || val === 'rename' || val === 'move') return go('#/bot/' + c.id);
    if (val === 'mute') return toast(`已静音「${c.name}」，需要你处理的事仍会通知你`);
    if (val === 'archive') { c.archived = !c.archived; toast(c.archived ? `已归档「${c.name}」` : `「${c.name}」已移出归档`); if (c.archived && location.hash === '#/chat/' + c.id) go('#/chat/main'); return; }
    if (val === 'delete') return openModal('delChannel', { id: c.id });
  },
};
MENU_EXT.projCtx = {
  items: (m, item) => item('channel', '在这个项目里新建频道', { icon: 'hash' }) + item('proto', '查看原型', { icon: 'proto' }) + item('tasks', '查看任务', { icon: 'kanban' }) + item('settings', '项目设置', { icon: 'settings' }),
  pick(val, m) {
    if (val === 'channel') return openModal('newChannel', { id: m.id });
    if (val === 'proto') { S.project = m.id; return go('#/proto'); }
    if (val === 'tasks') return go('#/tasks/proj/' + m.id);
    go('#/settings/projects');
  },
};
MENU_EXT.botModel = {
  items: (m, item) => { const b = botOf(m.id); return item('auto', '自动：按设置里的路由选', { check: b.model === 'auto' }) + MODELS.map((x) => item(x.id, x.name, { check: b.model === x.id })).join(''); },
  pick(val, m) { botOf(m.id).model = val; },
};
MENU_EXT.chProj = {
  items: (m, item) => { const c = chById(m.id); return S.projects.map((p) => item(p.id, p.name, { check: c.project === p.id })).join('') + item('', '不属于项目', { check: !c.project }); },
  pick(val, m) { const c = chById(m.id); c.project = val || undefined; toast(val ? `「${c.name}」移到了「${projById(val).name}」` : `「${c.name}」不再属于任何项目`); },
};

MENU_EXT.chNewProj = {
  items: (m, item) => { const cur = S.modal && (S.modal.proj ?? S.modal.id); return S.projects.map((p) => item(p.id, esc(p.name), { check: cur === p.id })).join('') + item('', '不属于项目', { check: !cur }) + '<div class="menu-sep"></div>' + item('__new', '新项目…', { icon: 'plus' }); },
  pick(val) { const i = document.getElementById('ch-name'); const name = i ? i.value : ''; if (val === '__new') return openModal('newProject', { from: 'chat', name }); S.modal.proj = val; S.modal.name = name; },
};
// presets are add-ons: pick any number, each brings its rules; nothing is chosen up front
MENU_EXT.botPreset = {
  items: (m, item) => { const b = botOf(m.id); return BOT_PRESETS.map(([k, l, rs]) => item(k, l, { check: (b.presets || []).includes(k), sub: `${rs.length} 条规则` })).join(''); },
  pick(val, m) { const b = botOf(m.id); b.presets = b.presets || []; const i = b.presets.indexOf(val); const l = BOT_PRESETS.find((p) => p[0] === val)[1]; if (i >= 0) { b.presets.splice(i, 1); toast(`已去掉预设「${l}」`); } else { b.presets.push(val); toast(`已加上预设「${l}」`); } },
};

/* ------------------------------------------------------------ modals */
// only a name is needed. The project defaults to where you are; the Bot starts the same everywhere and is shaped later.
MODAL_EXT.newChannel = (m, wrap) => {
  const proj = m.proj ?? (m.id || (chById((route().b || '')) || {}).project || '');
  return wrap('新建频道', `<div class="field"><label>频道名称</label><input class="input" id="ch-name" autofocus placeholder="例如：会员小程序" value="${esc(m.name || '')}"></div>
    <div class="field"><label>属于</label><div class="row" style="gap:8px">${sel('chNewProj', proj ? esc(projById(proj).name) : '不属于项目', '', 'boxed')}</div></div>`,
    `<button class="btn" data-act="closeModal">取消</button><button class="btn primary" data-act="createChannel">创建</button>`);
};
MODAL_EXT.delChannel = (m, wrap) => {
  const c = chById(m.id);
  return wrap(`删除「${esc(c.name)}」？`, `<p style="margin:0;color:var(--text-200)">频道里的聊天记录和这个 Bot 的规则、记忆会删除。从这里开出的线程、会话和任务都保留。</p>`,
    `<button class="btn" data-act="closeModal">取消</button><button class="btn danger-fill" data-act="deleteChannel" data-id="${c.id}">删除频道</button>`);
};
function createChannel({ name, proj }) {
  const id = 'c' + Math.random().toString(36).slice(2, 6);
  const c = { id, name, kind: 'ch', project: proj || undefined, time: now(), preview: 'Bot 已就绪', unread: 0 };
  const after = S.channels.map((x) => x.project).lastIndexOf(proj);
  S.channels.splice(after >= 0 ? after + 1 : S.channels.length, 0, c);
  S.bots[id] = { name: `${name} Bot`, color: BOT_COLORS[S.channels.length % BOT_COLORS.length], tone: 'brief', report: 'key', model: 'auto', presets: [], rules: [], memory: [] };
  const where = proj ? `「${projById(proj).name}」` : '跨项目的事';
  S.threads[id] = [{ k: 'day', text: '今天' }, { k: 'bot', time: now(), text: `我是「${name}」的 Bot，负责${where}。想让我按某种方式做事，在 Bot 设置里加预设或规则就行。` }];
  return id;
}

/* ------------------------------------------------------------ Bot page */
const REPORT = [['result', '只报结果'], ['key', '关键节点'], ['step', '每一步']];
const TONE = [['brief', '简洁'], ['detail', '详细']];
const MEM_KIND = { pref: '偏好', proj: '项目', decide: '决定' };
// what the one agent carries when it works in this channel, what it fetches when needed, and what stays out
function ctxRows(c, b) {
  const nPref = b.memory.filter((m) => m[0] !== 'proj').length;
  const always = [(b.presets || []).length ? `预设 ${b.presets.length}` : '', b.rules.length ? `规则 ${b.rules.length}` : '', nPref ? `偏好和决定 ${nPref}` : '', `${botTokens(b)}K tokens`].filter(Boolean).join(' · ');
  if (c.kind === 'bot') return [['每次都带', always], ['用到再取', `${S.projects.length} 个项目的记忆和线程`]];
  const p = chProject(c);
  const threads = S.tasks.filter((t) => !t.archived && t.status !== 'archived' && taskProject(t) === p).length;
  const nProj = b.memory.filter((m) => m[0] === 'proj').length;
  const fetch = [nProj ? `项目记忆 ${nProj} 条` : '', p && threads ? `线程 ${threads} 个` : '', p && p.repo ? `仓库 ${esc(p.repo)}` : ''].filter(Boolean).join(' · ') || '还没有';
  return [['每次都带', always], ['用到再取', fetch], ['带不进来', p ? '其他项目的记忆、线程和密钥' : '各项目的记忆、线程和密钥']];
}
function viewBot(r) {
  const c = chById(r.b) || chById('main'); const b = botOf(c.id); const isMain = c.kind === 'bot';
  const seg = (key, opts) => `<div class="seg">${opts.map(([k, l]) => `<button class="${b[key] === k ? 'on' : ''}" data-act="botSet" data-id="${c.id}" data-k="${key}" data-v="${k}">${l}</button>`).join('')}</div>`;
  const memTab = S.botMem || 'all';
  const mem = b.memory.map((m, i) => [m, i]).filter(([m]) => memTab === 'all' || m[0] === memTab);
  const main = `<div class="main-head bordered">
      <button class="icon-btn" data-go="#/chat/${c.id}" data-tip="回到对话">${ic('left')}</button>
      <span class="av sm c-${b.color}">${isMain ? ic('bot') : esc(b.name.slice(0, 1))}</span><span class="head-title ellipsis">${esc(b.name)}</span>
      <div class="grow"></div><span class="muted num" data-tip="规则和常驻记忆，每次请求都会带上">每次带 ${botTokens(b)}K tokens</span></div>
    <div class="main-body scroll" data-scroll="bot-${c.id}"><div class="page narrow" style="padding-top:8px">
      <div class="section"><div class="section-head"><span class="section-title">身份</span></div>
        <div class="rows">
          <div class="r"><span class="lbl">名字</span><input class="input inline-input" data-botfield="name" data-id="${c.id}" value="${esc(b.name)}"></div>
          <div class="r"><span class="lbl">颜色</span><div class="swatches">${BOT_COLORS.map((k) => `<button class="swatch c-${k} ${b.color === k ? 'on' : ''}" data-act="botSet" data-id="${c.id}" data-k="color" data-v="${k}" aria-label="${k}"></button>`).join('')}</div></div>
          ${isMain ? `<div class="r"><span class="lbl">负责</span><span class="muted">全部 ${S.projects.length} 个项目，按需分派给各频道和线程</span></div>`
            : `<div class="r"><span class="lbl">频道名称</span><input class="input inline-input" data-chfield="name" data-id="${c.id}" value="${esc(c.name)}"></div>
               <div class="r"><span class="lbl">所属项目</span>${sel('chProj', chProject(c) ? esc(chProject(c).name) : '不属于项目', `data-id="${c.id}"`, 'boxed')}</div>`}
        </div></div>
      <div class="section"><div class="section-head"><span class="section-title">工作方式</span></div>
        <div class="rows">
          <div class="r"><span class="lbl">汇报</span>${seg('report', REPORT)}</div>
          <div class="r"><span class="lbl">语气</span>${seg('tone', TONE)}</div>
          <div class="r"><span class="lbl">默认模型</span>${sel('botModel', b.model === 'auto' ? '自动' : modelName(b.model), `data-id="${c.id}"`, 'boxed')}</div>
          ${isMain ? `<div class="r click" data-go="#/settings/route"><span class="lbl">按任务类型选模型</span><span class="muted">设置 · 模型路由</span>${ic('right', 'xs')}</div>` : ''}
        </div></div>
      <div class="section"><div class="section-head"><span class="section-title">上下文</span></div>
        <div class="rows">${ctxRows(c, b).map(([k, v]) => `<div class="r"><span class="lbl ctx-k">${k}</span><span class="grow ctx-v">${v}</span></div>`).join('')}</div></div>
      <div class="section"><div class="section-head"><span class="section-title">预设</span><div class="grow"></div><button class="btn" data-act="menu" data-menu="botPreset" data-id="${c.id}">${ic('plus', 'sm')}添加预设</button></div>
        ${(b.presets || []).length ? `<div class="rows">${b.presets.map((k) => { const [, l, rs] = BOT_PRESETS.find((p) => p[0] === k); return `<div class="r preset-r"><div class="col grow" style="gap:4px"><span class="lbl" style="font-weight:600">${l}</span><span class="muted">${rs.map(esc).join(' · ')}</span></div><button class="icon-btn sm" data-act="botPresetDel" data-id="${c.id}" data-v="${k}" data-tip="去掉">${ic('x', 'xs')}</button></div>`; }).join('')}</div>` : ''}</div>
      <div class="section"><div class="section-head"><span class="section-title">规则</span><span class="muted">${b.rules.length} 条 · 每次都会读</span></div>
        <div class="rows">${b.rules.map((x, i) => `<div class="r"><span class="lbl grow">${esc(x)}</span><button class="icon-btn sm" data-act="botRuleDel" data-id="${c.id}" data-i="${i}" data-tip="删除">${ic('x', 'xs')}</button></div>`).join('')}
          <div class="r"><input class="input inline-input grow" id="rule-${c.id}" data-addrule="${c.id}" placeholder="加一条它一直要遵守的规则"><button class="btn" data-act="botRuleAdd" data-id="${c.id}">添加</button></div></div></div>
      <div class="section"><div class="section-head"><span class="section-title">记忆</span><div class="grow"></div>
          <div class="seg">${[['all', '全部'], ...Object.entries(MEM_KIND)].map(([k, l]) => `<button class="${memTab === k ? 'on' : ''}" data-act="botMemTab" data-v="${k}">${l} ${k === 'all' ? b.memory.length : b.memory.filter((m) => m[0] === k).length}</button>`).join('')}</div></div>
        <div class="rows">${mem.map(([m, i]) => `<div class="r"><span class="tag mem-${m[0]}">${MEM_KIND[m[0]]}</span><span class="lbl grow">${esc(m[1])}</span><span class="muted">${esc(m[2])}</span><button class="icon-btn sm" data-act="botMemDel" data-id="${c.id}" data-i="${i}" data-tip="忘掉这条">${ic('x', 'xs')}</button></div>`).join('') || `<div class="r"><span class="lbl muted">还没有记住什么。你在对话里说「记住…」，或者在这里加。</span></div>`}
          <div class="r"><input class="input inline-input grow" id="mem-${c.id}" data-addmem="${c.id}" placeholder="让它记住…"><button class="btn" data-act="botMemAdd" data-id="${c.id}">记住</button></div></div></div>
      ${isMain ? '' : `<div class="section"><div class="rows"><div class="r"><span class="lbl grow">${c.archived ? '这个频道已归档' : '不再用这个频道'}</span><button class="btn" data-act="chArchive" data-id="${c.id}">${c.archived ? '移出归档' : '归档'}</button><button class="btn ghost danger" data-act="modal" data-modal="delChannel" data-id="${c.id}">删除频道</button></div></div></div>`}
    </div></div>`;
  return { rail: 'chat', list: chatList(c.id), main };
}
VIEWS.bot = viewBot;

/* ------------------------------------------------------------ actions */
Object.assign(ACT, {
  createChannel() {
    const m = S.modal; const name = (document.getElementById('ch-name') || {}).value?.trim();
    if (!name) { const i = document.getElementById('ch-name'); if (i) i.focus(); return; }
    const id = createChannel({ name, proj: m.proj ?? (m.id || (chById(route().b || '') || {}).project || '') });
    S.modal = null; go('#/chat/' + id); toast(`已新建频道「${name}」`);
  },
  deleteChannel(el) { const c = chById(el.dataset.id); S.channels = S.channels.filter((x) => x !== c); delete S.bots[c.id]; S.modal = null; go('#/chat/main'); toast(`已删除频道「${c.name}」`); },
  chArchive(el) { const c = chById(el.dataset.id); c.archived = !c.archived; toast(c.archived ? `已归档「${c.name}」` : `「${c.name}」已移出归档`); render(); },
  botSet(el) { botOf(el.dataset.id)[el.dataset.k] = el.dataset.v; render(); },
  botRuleAdd(el) { const i = document.getElementById('rule-' + el.dataset.id); if (!i || !i.value.trim()) return i && i.focus(); botOf(el.dataset.id).rules.push(i.value.trim()); render(); },
  botRuleDel(el) { botOf(el.dataset.id).rules.splice(+el.dataset.i, 1); render(); },
  botMemAdd(el) { const i = document.getElementById('mem-' + el.dataset.id); if (!i || !i.value.trim()) return i && i.focus(); botOf(el.dataset.id).memory.unshift([S.botMem && S.botMem !== 'all' ? S.botMem : 'pref', i.value.trim(), '你 · 刚刚']); render(); },
  botMemDel(el) { const b = botOf(el.dataset.id); const [m] = b.memory.splice(+el.dataset.i, 1); toast(`已忘掉：${m[1]}`); },
  botMemTab(el) { S.botMem = el.dataset.v; render(); },
  botPresetDel(el) { const b = botOf(el.dataset.id); b.presets = b.presets.filter((k) => k !== el.dataset.v); render(); },
});
// names save as you type; Enter in the add fields adds
document.addEventListener('change', (e) => {
  const t = e.target; if (!t.dataset) return;
  if (t.dataset.botfield) { botOf(t.dataset.id)[t.dataset.botfield] = t.value.trim() || botOf(t.dataset.id)[t.dataset.botfield]; render(); }
  if (t.dataset.chfield) { const c = chById(t.dataset.id); if (t.value.trim()) c.name = t.value.trim(); render(); }
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.dataset) return;
  const d = e.target.dataset;
  if (d.addrule) { e.preventDefault(); ACT.botRuleAdd({ dataset: { id: d.addrule } }); }
  if (d.addmem) { e.preventDefault(); ACT.botMemAdd({ dataset: { id: d.addmem } }); }
  if (d.botfield || d.chfield) { e.preventDefault(); e.target.blur(); }
});
