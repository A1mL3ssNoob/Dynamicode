/* Dynamic ADE prototype — settings. Loaded as a classic script; shares globals with core.js. */
/* -------------------------------------------------------------- settings */
const OPTS = {
  model: MODELS.map((m) => [m.id, m.name]),
  handoff: [['packet', '结构化交接包'], ['anchor', '主 Bot 锚定 + 子 Agent'], ['replay', '全量重放']],
  device: DEVICES.filter((d) => d.status !== 'offline').map((d) => [d.id, d.name]),
  retries: [['1', '1 次'], ['2', '2 次'], ['3', '3 次']],
  ciAfter: [['ask', '停下来问我'], ['draft', '留成草稿 PR，不再打扰']],
  reviewModel: [['codex', 'GPT-5 Codex'], ['other', '自动：和写代码的不同'], ['opus', 'Claude Opus'], ['sonnet', 'Claude Sonnet']],
  reviewScope: [['diff', '只看 diff'], ['diff+sig', 'diff 和被改函数的签名'], ['diff+callers', 'diff 和调用方']],
  reviewBlock: [['P0', 'P0'], ['P1', 'P0 或 P1'], ['P2', 'P0 到 P2']],
  reviewAfter: [['ask', '先问我'], ['fix', '自动交给线程修']],
  level: [['L0', 'L0 · 自动执行'], ['L1', 'L1 · 做完告诉我'], ['L2', 'L2 · 先问我']],
  quiet: [['关闭', '关闭'], ['22:00 – 08:00', '22:00 – 08:00'], ['23:00 – 08:00', '23:00 – 08:00'], ['00:00 – 09:00', '00:00 – 09:00']],
  packetLimit: [['2K', '2K tokens'], ['3.5K', '3.5K tokens'], ['5K', '5K tokens']],
  lang: [['简体中文', '简体中文'], ['English', 'English']],
};
const optLabel = (kind, v) => ((OPTS[kind] || []).find((o) => o[0] === v) || [v, v])[1];
const SETTINGS = [
  { id: 'route', name: '模型与路由', icon: 'route', groups: [
    ['默认模型', [['主 Bot', 'sel', 'm.main', 'model'], ['写后端', 'sel', 'm.backend', 'model'], ['改前端', 'sel', 'm.front', 'model'], ['排查问题', 'sel', 'm.debug', 'model'], ['设计原型', 'sel', 'm.design', 'model']]],
    ['交接', [['换模型时怎么交接', 'sel', 'handoff', 'handoff'], ['交接包上限', 'sel', 'packetLimit', 'packetLimit'], ['额度快用完时自动换模型', 'sw', 'autoSwitch'], ['换模型前先问我', 'sw', 'askSwitch']]],
    ['运行位置', [['默认设备', 'sel', 'dev.default', 'device'], ['需要 Xcode 的任务', 'sel', 'dev.xcode', 'device'], ['需要 Android 的任务', 'sel', 'dev.android', 'device']]],
  ] },
  { id: 'projects', name: '项目', icon: 'folder', get groups() { return S.projects.map((p) => [p.name, [['设计规范', 'proj', p.id], ['仓库', 'txt', p.repo || '未关联'], ['任务', 'projTasks', p.id]]]); } },
  { id: 'account', name: '账号与订阅', icon: 'user', groups: [
    ['订阅', [['Claude Max', 'acc', 'acc.claude'], ['ChatGPT Pro', 'acc', 'acc.chatgpt'], ['Gemini', 'acc', 'acc.gemini']]],
    ['服务', [['GitHub', 'acc', 'acc.github']]],
    ['额度', [['用到 80% 时提醒我', 'sw', 'q.warn'], ['用完时暂停新任务', 'sw', 'q.pause']]],
  ] },
  { id: 'notify', name: '通知', icon: 'bell', groups: [
    ['渠道', [['桌面通知', 'sw', 'n.system'], ['手机 App 推送', 'sw', 'n.mobile']]],
    ['什么时候通知我', [['需要我批准', 'sw', 'n.approve'], ['任务完成', 'sw', 'n.done'], ['任务失败', 'sw', 'n.fail'], ['每条新消息', 'sw', 'n.every']]],
    ['免打扰', [['时间段', 'sel', 'n.quiet', 'quiet'], ['紧急审批仍然通知', 'sw', 'n.urgent']]],
  ] },
  { id: 'network', name: '设备与网络', icon: 'wifi', groups: [
    ['Tailscale', [['网络', 'val', 'tail-c0ffee.ts.net'], ['MagicDNS', 'sw', 'net.magic'], ['有任务时自动唤醒休眠设备', 'sw', 'net.wake']]],
    ['设备', DEVICES.map((d) => [d.name, 'dev', d.id])],
  ] },
  { id: 'approval', name: '审批', icon: 'shield', groups: [
    ['读取与本地', [['读 Issue、PR 和 CI 日志', 'sel', 'a.read', 'level'], ['隔离 worktree 里的本地提交', 'sel', 'a.commit', 'level']]],
    ['推送', [['推送 agent/* 分支', 'sel', 'a.push', 'level'], ['创建 Draft PR', 'sel', 'a.draft', 'level']]],
    ['审查', [['每个 PR 自动审查', 'sw', 'review.auto'], ['合并前审查必须通过', 'sw', 'review.required'], ['审查用的模型', 'sel', 'review.model', 'reviewModel'], ['看哪些代码', 'sel', 'review.scope', 'reviewScope'], ['有这些级别就不建议合并', 'sel', 'review.block', 'reviewBlock'], ['审查没通过时', 'sel', 'review.after', 'reviewAfter']]],
    ['CI', [['合并前 CI 必须全部通过', 'sw', 'ci.required'], ['CI 没过时自动修复', 'sw', 'ci.autofix'], ['自动修复最多试', 'sel', 'ci.retries', 'retries'], ['修完还是没过', 'sel', 'ci.after', 'ciAfter']]],
    ['高风险', [['合并到 main', 'sel', 'a.merge', 'level'], ['强制推送', 'sel', 'a.force', 'level'], ['删除分支或仓库', 'sel', 'a.delete', 'level'], ['发布版本、对外评论', 'sel', 'a.release', 'level']]],
  ] },
  { id: 'look', name: '外观', icon: 'sun', groups: [
    ['主题', [['颜色', 'theme', ''], ['回复字体', 'font', ''], ['会话显示', 'sessView', '']]],
    ['语言', [['界面语言', 'sel', 'lang', 'lang']]],
    ['快捷键', [['搜索与跳转', 'kbd', 'Ctrl K'], ['发送', 'kbd', 'Enter'], ['换行', 'kbd', 'Shift Enter'], ['关闭弹窗', 'kbd', 'Esc']]],
  ] },
];
function settingControl([label, kind, key, opt]) {
  const v = S.set[key];
  switch (kind) {
    case 'sw': return sw(key, v);
    case 'sel': return sel('setting', esc(optLabel(opt, v)), `data-key="${key}" data-opt="${opt}"`, 'boxed');
    case 'val': return `<span class="muted mono">${key}</span>`;
    case 'txt': return `<span class="muted">${esc(key)}</span>`;
    case 'kbd': return `<span class="row" style="gap:4px">${key.split(' ').map((k) => `<span class="kbd">${k}</span>`).join('')}</span>`;
    case 'acc': return v ? `<span class="row" style="gap:12px">${status('done', '已连接')}<button class="btn ghost" data-act="sw" data-key="${key}">断开</button></span>` : `<button class="btn" data-act="sw" data-key="${key}">连接</button>`;
    case 'dev': { const d = S.devices.find((x) => x.id === key); return `<span class="row" style="gap:12px">${status(d.status)}<button class="btn ghost" data-go="#/devices/${d.id}">管理</button></span>`; }
    case 'theme': return `<div class="seg">${[['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']].map(([k, l]) => `<button class="${S.theme === k ? 'on' : ''}" data-act="theme" data-v="${k}">${l}</button>`).join('')}</div>`;
    case 'font': return `<div class="seg">${[['sans', '无衬线'], ['serif', '衬线']].map(([k, l]) => `<button class="${S.set.font === k ? 'on' : ''}" data-act="setv" data-key="font" data-v="${k}">${l}</button>`).join('')}</div>`;
    case 'sessView': return `<div class="seg">${SESS_VIEW.map(([k, l]) => `<button class="${S.set.sessView === k ? 'on' : ''}" data-act="setv" data-key="sessView" data-v="${k}">${l}</button>`).join('')}</div>`;
    case 'proj': { const p = projById(key); return sel('projDs', p.ds && dsById(p.ds) ? esc(dsById(p.ds).name) : '未绑定', `data-id="${p.id}"`, 'boxed'); }
    case 'projTasks': { const n = S.issues.filter((i) => i.project === key && i.status !== 'done' && i.status !== 'canceled').length; return `<button class="btn ghost" data-go="#/tasks/proj/${key}">${n} 个未完成</button>`; }
    default: return '';
  }
}
// pages with their own list column, reached from 设置 instead of the rail
const SETTINGS_PAGES = [['设备', 'monitor', '#/devices'], ['集成', 'blocks', '#/integrations'], ['用量', 'usage', '#/usage']];
function viewSettings(r) {
  const cat = SETTINGS.find((c) => c.id === r.b) || SETTINGS[0];
  const listHtml = `<div class="list-head"><div class="list-title">设置</div></div><div class="list-body scroll">${SETTINGS.map((c) => `<button class="item ${c.id === cat.id ? 'on' : ''}" data-go="#/settings/${c.id}"><span class="ic">${ic(c.icon, 'sm')}</span><span class="grow">${c.name}</span></button>`).join('')}
    <div class="divider" style="margin:8px 10px"></div>${SETTINGS_PAGES.map(([name, icon, go]) => `<button class="item" data-go="${go}"><span class="ic">${ic(icon, 'sm')}</span><span class="grow">${name}</span>${ic('right', 'xs')}</button>`).join('')}</div>`;
  const main = `<div class="main-head"><span class="head-title">${cat.name}</span><div class="grow"></div>${cat.id === 'projects' ? `<button class="btn" data-act="modal" data-modal="newProject">${ic('plus', 'sm')}新建项目</button>` : ''}${cat.id === 'account' ? `<button class="btn" data-act="toastOnly" data-msg="在浏览器里完成登录后会自动回到这里">${ic('plus', 'sm')}添加订阅</button>` : ''}</div>
    <div class="main-body scroll"><div class="page narrow" style="padding-top:0">${cat.page ? cat.page() : ''}${cat.groups.map(([g, rows]) => `<div class="section"><div class="section-head"><span class="section-title">${g}</span></div><div class="rows">${rows.map((row) => `<div class="r"><span class="lbl">${row[0]}</span>${settingControl(row)}</div>`).join('')}</div></div>`).join('')}
      ${cat.id === 'account' ? `<div class="section"><div class="rows"><div class="r"><span class="lbl">退出登录</span><button class="btn ghost danger" data-act="toastOnly" data-msg="这是原型，不会真的退出">${ic('logout', 'sm')}退出</button></div></div></div>` : ''}
    </div></div>`;
  return { rail: 'settings', list: listHtml, main };
}

VIEWS.settings = viewSettings;
