/* Dynamic ADE prototype — prototype workbench.
   #/proto            canvas: every page of the current project, one row per feature, attention bar on top
   #/proto/p/:id      focus mode: one page, compare with the previous version, act on it (confirm / fix / ask for changes)
   #/proto/ds         design-system library (many systems, each bindable to projects)
   #/proto/ds/:id     one design system */

const NEEDS = { review: '待你确认', new: '新页面待确认', issue: '不符合规范' };
const needsYou = (p) => !!NEEDS[p.state];
const curProject = () => projById(S.project) || S.projects[0];
const projPages = (pid = S.project) => {
  const pr = projById(pid); const order = (pr.features || []).map((f) => f[0]);
  return S.pages.filter((p) => p.project === pid).sort((a, b) => order.indexOf(a.feature) - order.indexOf(b.feature));
};
const queue = () => projPages().filter(needsYou);
const pageById = (id) => S.pages.find((p) => p.id === id);
const tokensFor = (pid) => { const pr = projById(pid); const ds = pr && dsById(pr.ds); return (ds || DESIGN_SYSTEMS[0]).tokens; };

/* ------------------------------------------------------------ screen rendering */
function blk(b, marks, kind) {
  const [type, a, o = {}] = b;
  const hl = o.t ? ` hl" data-target="${o.t}"` : '"';
  const mk = marks && o.m ? `<span class="mark ${kind === 'issue' ? 'bad' : ''} ${o.gone ? 'left' : ''}" data-hot="${o.t}">${o.m}</span>` : '';
  const gone = o.gone ? ' gone' : '';
  switch (type) {
    case 'title': return `<div class="p-title${gone}${hl}>${esc(a)}${mk}</div>`;
    case 'text': return `<div class="p-text">${esc(a)}</div>`;
    case 'field': return `<div class="p-field${gone}${hl}>${o.gone ? `<s>${esc(a)}</s>` : esc(a)}${o.link ? `<span class="p-link">${o.link}</span>` : ''}${o.select ? '<span class="p-chev">›</span>' : ''}${mk}</div>`;
    case 'check': return `<div class="p-check${gone}${hl}><i></i>${o.gone ? `<s>${esc(a)}</s>` : esc(a)}${mk}</div>`;
    case 'btn': return `<div class="p-btn ${o.style || 'primary'}${hl} ${o.radius ? `style="border-radius:${o.radius}px"` : ''}>${esc(a)}${mk}</div>`;
    case 'push': return '<div class="p-push"></div>';
    case 'or': return `<div class="p-or">${esc(a)}</div>`;
    case 'sso': return `<div class="p-sso${hl}>${a.map((x) => `<span>${x}</span>`).join('')}${mk}</div>`;
    case 'search': return `<div class="p-search ${o.on ? 'on' : ''}">${ic('search', 'xs')}${esc(a)}</div>`;
    case 'img': return `<div class="p-img" style="height:${a}px"></div>`;
    case 'grid': return `<div class="p-grid">${Array.from({ length: a }, () => '<span><i></i><b></b></span>').join('')}</div>`;
    case 'sec': return `<div class="p-sec">${esc(a)}</div>`;
    case 'cards': return `<div class="p-cards">${Array.from({ length: a }, () => '<span><i></i><b></b><em></em></span>').join('')}</div>`;
    case 'chips': return `<div class="p-chips">${a.map((x) => `<span>${x}</span>`).join('')}</div>`;
    case 'row': return `<div class="p-row ${o.drift ? 'drift' : ''}${hl}><span>${esc(a)}</span><span class="r">${esc(o.r || '')}</span>${mk}</div>`;
    case 'seg': return `<div class="p-seg">${a.map((x, i) => `<span class="${i === 0 ? 'on' : ''}">${x}</span>`).join('')}</div>`;
    case 'order': return `<div class="p-order"><i></i><div><b>订单 ${a[0]}</b><span>${a[2]}</span></div><em>${a[1]}</em></div>`;
    case 'steps': return `<div class="p-steps">${a.map((x, i) => `<span class="${i <= o.at ? 'on' : ''}"><i></i>${x}</span>`).join('')}</div>`;
    case 'price': return `<div class="p-row total"><span>合计</span><span class="r">${a}</span></div>`;
    case 'avatar': return `<div class="p-avatar"><i></i><b>${esc(a)}</b></div>`;
    case 'addr': return `<div class="p-addr"><b>${esc(a[0])}${a[2] ? '<em>默认</em>' : ''}</b><span>${esc(a[1])}</span></div>`;
    case 'upload': return `<div class="p-upload${hl}>＋ ${esc(a)}${mk}</div>`;
    case 'tabbar': return `<div class="p-tabbar">${['首页', '分类', '购物车', '我的'].map((x, i) => `<span class="${i === a ? 'on' : ''}"><i></i>${x}</span>`).join('')}</div>`;
    // web
    case 'wtitle': return `<div class="w-title"><b>${esc(a)}</b>${o.right ? blk(o.right, marks, kind) : ''}</div>`;
    case 'wbtn': return `<span class="w-btn${hl}>${esc(a)}${mk}</span>`;
    case 'wfilters': return `<div class="w-filters${hl}>${a.map((x, i) => `<span class="${i === 0 ? 'on' : ''}">${x}</span>`).join('')}${mk}</div>`;
    case 'wstats': return `<div class="w-stats">${a.map(([k, v]) => `<span><em>${k}</em><b>${v}</b></span>`).join('')}</div>`;
    case 'wtable': return `<div class="w-table"><div class="w-tr th"><i></i><i></i><i></i><i></i></div>${Array.from({ length: a }, () => '<div class="w-tr"><i></i><i></i><i></i><i></i></div>').join('')}</div>`;
    case 'wchart': return `<div class="w-chart">${[40, 62, 48, 80, 66, 92, 74].map((h) => `<i style="height:${h}%"></i>`).join('')}</div>`;
    case 'wsearch': return `<div class="w-search">${ic('search', 'xs')}${esc(a)}</div>`;
    default: return '';
  }
}
function screen(p, which = 'cur', { marks = false } = {}) {
  const t = tokensFor(p.project);
  const blocks = which === 'prev' ? p.prev : p.blocks;
  const kind = p.state === 'issue' ? 'issue' : 'change';
  const vars = `--pp:${t.primary};--pr:${t.radius}px;--pf:${t.field};--pt:${t.text};--pm:${t.muted};--pbg:${t.bg};--pd:${t.danger}`;
  const busy = which === 'cur' && S.proto.busy === p.id ? ' busy' : '';
  if (projById(p.project).frame === 'web') {
    const side = blocks.find((b) => b[0] === 'wside');
    return `<div class="webframe${busy}" style="${vars}"><div class="w-bar"><i></i><i></i><i></i></div><div class="w-body">
      <div class="w-side">${['看板', '订单', '用户', '设置'].map((x, i) => `<span class="${side && side[1] === i ? 'on' : ''}">${x}</span>`).join('')}</div>
      <div class="w-main">${blocks.filter((b) => b[0] !== 'wside').map((b) => blk(b, marks, kind)).join('')}</div></div></div>`;
  }
  return `<div class="phone${busy}" style="${vars}">${blocks.map((b) => blk(b, marks, kind)).join('')}</div>`;
}
function thumb(p) {
  const web = projById(p.project).frame === 'web';
  const [w, h, s] = web ? [440, 290, 0.5] : [300, 620, 0.42];
  return `<div class="thumb" style="width:${w * s}px;height:${h * s}px"><div class="thumb-in" style="transform:scale(${s})">${screen(p)}</div></div>`;
}

/* ------------------------------------------------------------ list (left column) */
function protoList(active) {
  const pr = curProject();
  const t = tokensFor(pr.id);
  const q = queue().length;
  const feats = (pr.features || []).map(([fid, name]) => {
    const ps = projPages().filter((p) => p.feature === fid);
    const need = ps.filter(needsYou).length;
    return `<button class="item" data-act="cvJump" data-f="${fid}"><span class="ic">${ic('layers', 'sm')}</span><span class="grow">${name}</span>${need ? `<span class="need-n">${need}</span>` : `<span class="tail">${ps.length}</span>`}</button>`;
  }).join('');
  return `<div class="list-head proj-head"><button class="proj-switch" data-act="menu" data-menu="projSwitch"><span class="proj-badge" style="background:${t.primary}">${esc(pr.name.slice(0, 1))}</span><span class="grow ellipsis">${esc(pr.name)}</span>${ic('down', 'xs')}</button></div>
    <div class="list-body scroll">
      <button class="item ${active === 'canvas' ? 'on' : ''}" data-go="#/proto"><span class="ic">${ic('grid', 'sm')}</span><span class="grow">全部页面</span>${q ? `<span class="need-n">${q}</span>` : `<span class="tail">${projPages().length}</span>`}</button>
      <button class="item ${active === 'ds' ? 'on' : ''}" data-go="#/proto/ds"><span class="ic">${ic('palette', 'sm')}</span><span class="grow">设计规范</span><span class="tail">${S.dss.length}</span></button>
      ${feats ? `<div class="list-section">功能</div>${feats}` : ''}
    </div>`;
}

/* ------------------------------------------------------------ canvas */
function attentionBar() {
  const q = queue();
  if (q.length) {
    const rv = q.filter((p) => p.state !== 'issue').length; const is = q.length - rv;
    const parts = [rv && `${rv} 个待确认`, is && `${is} 个不符合规范`].filter(Boolean).join('，');
    return `<div class="attn"><span class="attn-ic">${ic('target', 'sm')}</span><span class="attn-t"><b>${q.length} 个页面等你处理</b>：${parts}</span><div class="grow"></div><button class="btn primary" data-act="protoStart">开始处理</button></div>`;
  }
  const conf = S.proto.confirmed.filter((id) => pageById(id) && pageById(id).project === S.project);
  if (conf.length && !S.proto.coding) return `<div class="attn ok"><span class="attn-ic">${ic('check', 'sm')}</span><span class="attn-t"><b>都处理完了</b>：${conf.length} 个页面已确认，可以开始写代码</span><div class="grow"></div><button class="btn primary" data-act="startCoding">开始写代码</button></div>`;
  return `<div class="attn calm"><span class="attn-ic">${ic('check', 'sm')}</span><span class="attn-t">没有需要你处理的页面</span></div>`;
}
function cvCard(p) {
  const need = needsYou(p);
  const dim = S.proto.focus === 'need' && !need && queue().length > 0;
  const label = need ? `<span class="cv-state ${p.state}">${NEEDS[p.state]}</span>`
    : p.state === 'gen' ? `<span class="cv-state gen"><span class="spinner"></span>${p.by} 正在生成</span>` : '';
  return `<button class="cv-card ${need ? 'need ' + p.state : ''} ${dim ? 'dim' : ''}" data-go="#/proto/p/${p.id}">
    <div class="cv-frame">${thumb(p)}</div>
    <div class="cv-cap"><span class="nm">${esc(p.name)}</span><span class="muted">${p.ver}</span></div>
    ${label}
  </button>`;
}
function viewCanvas() {
  const pr = curProject();
  const pages = projPages();
  const z = S.proto.zoom;
  const q = queue().length;
  const rows = (pr.features || []).map(([fid, name]) => {
    const ps = pages.filter((p) => p.feature === fid); if (!ps.length) return '';
    return `<section class="cv-row" id="cv-${fid}"><div class="cv-row-head">${name}<span class="muted">${ps.length} 页</span></div><div class="cv-pages">${ps.map(cvCard).join('')}</div></section>`;
  }).join('');
  const empty = `<div class="empty" style="padding-top:12vh"><div class="serif" style="font-size:22px">${esc(pr.name)} 还没有原型</div><p>告诉主 Bot 要做哪些页面，它会按「${esc((dsById(pr.ds) || {}).name || '默认规范')}」生成第一批。</p><button class="btn primary" data-act="protoGenFirst">生成第一批页面</button></div>`;
  const main = `<div class="main-head">
      <span class="head-title">全部页面</span>
      ${q ? `<div class="seg" style="margin-left:8px"><button class="${S.proto.focus === 'need' ? 'on' : ''}" data-act="protoFocus" data-v="need">突出待处理</button><button class="${S.proto.focus === 'all' ? 'on' : ''}" data-act="protoFocus" data-v="all">全部同等显示</button></div>` : ''}
      <div class="grow"></div>
      <div class="zoom"><button class="icon-btn" data-act="protoZoom" data-v="-1" data-tip="缩小">${ic('zoomOut', 'sm')}</button><button class="zoom-v num" data-act="protoZoom" data-v="0" data-tip="恢复 100%">${Math.round(z * 100)}%</button><button class="icon-btn" data-act="protoZoom" data-v="1" data-tip="放大">${ic('zoomIn', 'sm')}</button></div>
    </div>
    ${pages.length ? attentionBar() : ''}
    <div class="canvas-wrap scroll" data-scroll="canvas-${pr.id}"><div class="canvas" style="zoom:${z}">${rows || empty}</div></div>`;
  return { rail: 'proto', list: protoList('canvas'), main };
}

/* ------------------------------------------------------------ focus mode */
function treeOf(p) {
  const nameOf = { title: 'Title', text: 'Text', field: 'TextField', check: 'Checkbox', btn: 'Button', or: 'Divider', sso: 'SocialLogin', search: 'SearchBar', img: 'Banner', grid: 'CategoryGrid', sec: 'SectionHeader', cards: 'ProductCards', chips: 'ChipGroup', row: 'ListRow', seg: 'SegmentedControl', order: 'OrderCard', steps: 'Steps', price: 'PriceSummary', avatar: 'Avatar', addr: 'AddressCard', upload: 'Uploader', tabbar: 'TabBar', wtitle: 'PageHeader', wbtn: 'Button', wfilters: 'FilterBar', wstats: 'StatCards', wtable: 'DataTable', wchart: 'Chart', wsearch: 'SearchInput' };
  const root = p.id.replace(/(^|-)(\w)/g, (_, __, c) => c.toUpperCase()) + 'Screen';
  const out = [{ d: 0, name: root }];
  p.blocks.forEach((b, i) => {
    if (!nameOf[b[0]]) return;
    const o = b[2] || {};
    out.push({ d: 1, name: nameOf[b[0]], key: `${b[0]}-${i}`, tag: o.tag, t: o.t, label: typeof b[1] === 'string' ? b[1] : '', props: o.props });
    if (o.right) out.push({ d: 2, name: nameOf[o.right[0]], key: `r-${i}`, tag: (o.right[2] || {}).tag, t: (o.right[2] || {}).t, label: o.right[1], props: (o.right[2] || {}).props });
  });
  return out;
}
function devPanel(p) {
  const tree = treeOf(p);
  const sel = tree.find((n) => n.key === S.proto.node) || tree.find((n) => n.tag) || tree[1] || tree[0];
  const props = sel.props || (sel.label ? [['text', sel.label, sel.label]] : []);
  return `<div class="col">${tree.map((n) => `<div class="tree-node ${n === sel ? 'on' : ''}" data-act="node" data-v="${n.key || ''}" ${n.t ? `data-hot="${n.t}"` : ''} style="padding-left:${8 + n.d * 16}px"><span class="faint">${ic(n.d === 0 ? 'down' : 'component', 'xs')}</span><span style="${n.tag === 'del' ? 'text-decoration:line-through;color:var(--danger)' : ''}">${n.name}</span>${n.tag ? `<span class="tag ${n.tag}">${{ add: '新增', mod: '修改', del: '删除' }[n.tag]}</span>` : ''}</div>`).join('')}</div>
    <div class="divider" style="margin:12px 0"></div>
    <div class="card-title mono" style="margin-bottom:6px">${sel.name}</div>
    ${props.map(([k, a, b]) => `<div class="prop-row"><span class="muted">${k}</span><span>${a !== b ? `<span class="old">${esc(a)}</span>` : ''}${esc(b)}</span></div>`).join('') || '<div class="muted">没有属性变化</div>'}`;
}
function focusPanel(p) {
  const pr = projById(p.project); const ds = dsById(pr.ds);
  const dsLink = `<button class="text-btn" data-go="#/proto/ds/${pr.ds}">${ic('palette', 'xs')}${esc(ds ? ds.name + ' ' + ds.ver : '未设置规范')}</button>`;
  if (S.proto.dev) return { title: '组件树', body: devPanel(p), foot: actionsFor(p) };
  if (p.state === 'review' || p.state === 'new') {
    const title = p.state === 'new' ? `确认新页面的 ${p.changes.length} 个要点` : `确认 ${p.changes.length} 处改动`;
    const body = `<div class="col" style="gap:2px">${p.changes.map(([n, text, t], i) => `<div class="change" data-hot="${t}"><span class="n ${i >= (p.base || p.changes.length) ? 'new' : ''}">${n}</span><span class="grow">${esc(text)}</span></div>`).join('')}</div>
      <div class="panel-meta">${status('done', '符合设计规范')}<div class="grow"></div>${dsLink}</div>`;
    return { title, body, foot: actionsFor(p) };
  }
  if (p.state === 'issue') {
    const body = `<div class="col" style="gap:8px">${p.issues.map((d, i) => `<div class="issue-row" data-hot="${d.t}"><span class="n bad">${i + 1}</span><span class="grow">${esc(d.text)}</span><button class="btn" data-act="protoFix" data-id="${p.id}" data-d="${d.id}">修复</button></div>`).join('')}</div>
      <div class="panel-meta">${dsLink}</div>`;
    return { title: `修复 ${p.issues.length} 处不符合规范`, body, foot: actionsFor(p) };
  }
  if (p.state === 'gen') return { title: '正在生成', body: `<div class="empty" style="padding:40px 0"><span class="spinner" style="width:22px;height:22px;display:inline-block"></span><p style="margin-top:14px">${p.by} 正在按「${esc(ds ? ds.name : '')}」生成，好了会通知你。</p></div>`, foot: '' };
  return { title: '已定稿', body: `<div class="col">${(p.history || []).map(([v, time, note], i) => `<div class="hist ${i === 0 ? 'on' : ''}"><span class="v">${v}</span><span class="grow">${esc(note)}</span><span class="muted">${time}</span></div>`).join('')}</div><div class="panel-meta">${dsLink}</div>`, foot: actionsFor(p) };
}
function actionsFor(p) {
  const c = composer('proto-' + p.id, p.state === 'done' ? '要改这一页？告诉 AI' : '哪里要改，直接说', '', { rows: 2 });
  if (p.state === 'issue') return `${c}<div class="row foot-btns"><button class="btn primary grow" data-act="protoFixAll" data-id="${p.id}">全部修复</button></div>`;
  if (p.state === 'review' || p.state === 'new') return `${c}<div class="row foot-btns"><button class="btn" data-act="regen" data-id="${p.id}">${ic('refresh', 'sm')}重新生成</button><button class="btn primary grow" data-act="protoConfirm" data-id="${p.id}">确认这一页</button></div>`;
  return c;
}
function viewFocus(r) {
  const p = pageById(r.c); if (!p) return viewCanvas();
  if (p.project !== S.project) S.project = p.project;
  const P = S.proto;
  const q = queue(); const inQ = q.indexOf(p);
  const list = inQ >= 0 ? q : projPages();
  const idx = list.indexOf(p);
  const navLabel = inQ >= 0 ? `待处理 ${idx + 1} / ${list.length}` : `${idx + 1} / ${list.length}`;
  const canCompare = !!p.prev;
  const fp = focusPanel(p);
  const main = `<div class="main-head">
      <button class="icon-btn" data-go="#/proto" data-tip="全部页面">${ic('left')}</button>
      <span class="head-title">${esc(p.name)}</span><span class="muted">${p.ver}</span>
      ${needsYou(p) ? `<span class="cv-state ${p.state}">${NEEDS[p.state]}</span>` : ''}
      ${canCompare ? `<div class="seg" style="margin-left:8px"><button class="${P.compare ? 'on' : ''}" data-act="protoCompare" data-v="1">对比上一版</button><button class="${P.compare ? '' : 'on'}" data-act="protoCompare" data-v="0">只看新版</button></div>` : ''}
      <div class="grow"></div>
      <div class="pager"><button class="icon-btn" data-act="protoNav" data-v="-1" data-tip="上一个" ${idx <= 0 ? 'disabled' : ''}>${ic('left', 'sm')}</button><span class="muted num">${navLabel}</span><button class="icon-btn" data-act="protoNav" data-v="1" data-tip="下一个" ${idx >= list.length - 1 ? 'disabled' : ''}>${ic('right', 'sm')}</button></div>
      <button class="icon-btn ${P.dev ? 'on' : ''}" data-act="protoDev" data-tip="${P.dev ? '回到简洁视图' : '开发者视图'}">${ic('code')}</button>
      ${panelBtn('proto')}</div>
    <div class="stage ${projById(p.project).frame === 'web' ? 'web' : 'mobile'}">
      ${canCompare && P.compare ? `<div class="phone-wrap"><div class="phone-label">${(p.history[1] || ['上一版'])[0]} · 线上版本</div>${screen(p, 'prev')}</div>` : ''}
      <div class="phone-wrap"><div class="phone-label">${P.busy === p.id ? '<span class="spinner"></span>正在生成' : `${p.ver} · ${p.state === 'done' ? '定稿' : '新方案'}`}</div>${screen(p, 'cur', { marks: needsYou(p) })}</div>
    </div>`;
  const right = S.right.proto ? rightHead(fp.title, 'proto') + `<div class="right-body scroll">${fp.body}</div>${fp.foot ? `<div class="right-foot">${fp.foot}</div>` : ''}` : '';
  return { rail: 'proto', main, right };
}

/* ------------------------------------------------------------ design systems */
const usedBy = (dsId) => S.projects.filter((p) => p.ds === dsId);
function dsSwatches(t) { return [t.primary, t.text, t.muted, t.field, t.bg, t.danger].map((c) => `<i style="background:${c}"></i>`).join(''); }
function viewDsLibrary() {
  const main = `<div class="main-head"><span class="head-title">设计规范</span><div class="grow"></div><button class="btn primary" data-act="modal" data-modal="newDs">${ic('plus', 'sm')}新建设计规范</button></div>
    <div class="main-body scroll"><div class="page" style="max-width:1100px;padding-top:8px"><div class="ds-grid">${S.dss.map((d) => {
      const used = usedBy(d.id);
      return `<button class="ds-card" data-go="#/proto/ds/${d.id}" data-ctx="dsCtx" data-id="${d.id}">
        <div class="ds-band">${dsSwatches(d.tokens)}</div>
        <div class="ds-body"><div class="row"><span class="ds-name grow ellipsis">${esc(d.name)}</span><span class="muted">${d.ver}</span></div>
        <div class="row ds-meta"><span class="tag">${d.platform}</span>${used.length ? used.map((p) => `<span class="tag outline">${esc(p.name)}</span>`).join('') : '<span class="muted">没有项目在用</span>'}</div></div>
      </button>`;
    }).join('')}</div></div></div>`;
  return { rail: 'proto', list: protoList('ds'), main };
}
function viewDsDetail(r) {
  const d = dsById(r.c); if (!d) return viewDsLibrary();
  const t = d.tokens; const used = usedBy(d.id);
  const cols = [['主色', t.primary], ['正文', t.text], ['次要文字', t.muted], ['背景', t.bg], ['输入框', t.field], ['危险', t.danger]];
  const drifting = S.pages.filter((p) => p.state === 'issue' && used.some((u) => u.id === p.project));
  const comp = (n) => ({
    按钮: `<span style="background:${t.primary};color:#fff;border-radius:${t.radius}px;padding:9px 26px;font-weight:600">确定</span>`,
    输入框: `<span style="background:${t.field};border-radius:${t.radius}px;width:150px;height:38px"></span>`,
    卡片: `<span style="background:#fff;border-radius:${t.radius + 2}px;width:120px;height:64px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.1)"></span>`,
  }[n] || `<span style="display:flex;flex-direction:column;gap:6px;width:130px"><i style="height:9px;background:${t.muted};opacity:.5;border-radius:3px"></i><i style="height:9px;background:${t.field};border-radius:3px"></i><i style="height:9px;background:${t.field};border-radius:3px"></i></span>`);
  const main = `<div class="main-head">
      <button class="icon-btn" data-go="#/proto/ds" data-tip="全部设计规范">${ic('left')}</button>
      <span class="head-title">${esc(d.name)}</span><span class="muted">${d.ver}</span>
      <div class="grow"></div>
      ${sel('dsBind', used.length ? `用于 ${used.map((p) => esc(p.name)).join('、')}` : '绑定到项目', `data-id="${d.id}"`, 'boxed')}
      <button class="icon-btn" data-act="dsCopy" data-id="${d.id}" data-tip="复制一份">${ic('copy')}</button>
      <button class="icon-btn" data-act="toastOnly" data-msg="已导出 ${esc(d.name)} tokens.json" data-tip="导出 tokens">${ic('download')}</button>
      ${drifting.length ? panelBtn('design') : ''}</div>
    <div class="main-body scroll"><div class="page" style="padding-top:0">
      <div class="section"><div class="section-head"><span class="section-title">颜色</span></div>
        <div class="swatches">${cols.map(([n, h]) => `<button class="swatch" data-act="copy" data-v="${h}" style="text-align:left"><div class="chip" style="background:${h}"></div><div class="nm">${n}</div><div class="hx">${h}</div></button>`).join('')}</div></div>
      <div class="section"><div class="section-head"><span class="section-title">字体与形状</span></div>
        <div class="rows">
          ${[['标题', 28, 700], ['正文', 16, 400], ['辅助', 14, 400]].map(([n, s, w]) => `<div class="r" style="min-height:60px"><span style="width:90px" class="muted">${n}</span><span class="grow" style="font-size:${s}px;font-weight:${w};font-family:'${t.font}',system-ui">欢迎回来</span><span class="muted mono">${t.font} · ${s} / ${w}</span></div>`).join('')}
          <div class="r"><span style="width:90px" class="muted">圆角</span><span class="grow row" style="gap:10px"><i style="width:44px;height:30px;border-radius:${t.radius}px;box-shadow:inset 0 0 0 1.5px ${t.primary}"></i></span><span class="muted mono">${t.radius}px</span></div>
        </div></div>
      <div class="section"><div class="section-head"><span class="section-title">组件</span><span class="muted">${d.comps.length} 个</span></div>
        <div class="grid c3">${d.comps.map(([n, c]) => `<div class="card" style="overflow:hidden"><div style="height:104px;display:grid;place-items:center;background:var(--bg-200)">${comp(n)}</div><div class="row" style="padding:12px 14px"><span class="grow" style="font-weight:600">${n}</span><span class="muted">用在 ${c} 处</span></div></div>`).join('')}</div></div>
    </div></div>`;
  const right = drifting.length && S.right.design ? rightHead('不符合这套规范的页面', 'design') + `<div class="right-body scroll col" style="gap:10px">${drifting.map((p) => `<div class="card pad"><div style="font-weight:600;margin-bottom:4px">${esc(p.name)}</div>${p.issues.map((x) => `<div class="muted">${esc(x.text)}</div>`).join('')}<div class="row" style="margin-top:10px"><button class="btn" data-act="protoFixAll" data-id="${p.id}">全部修复</button><button class="btn ghost" data-go="#/proto/p/${p.id}">查看页面</button></div></div>`).join('')}</div>` : '';
  return { rail: 'proto', list: protoList('ds'), main, right };
}

VIEWS.proto = (r) => {
  if (r.b === 'p') return viewFocus(r);
  if (r.b === 'ds') return r.c ? viewDsDetail(r) : viewDsLibrary();
  return viewCanvas();
};

/* ------------------------------------------------------------ menus & modals */
MENU_EXT.projSwitch = {
  items(m, item) {
    return `<div class="menu-label">项目</div>` + S.projects.map((p) => item(p.id, esc(p.name), { check: p.id === S.project, sub: (dsById(p.ds) || { name: '未设置规范' }).name })).join('')
      + '<div class="menu-sep"></div>' + item('__new', '新建项目', { icon: 'plus' }) + item('__manage', '管理项目', { icon: 'settings' });
  },
  pick(val) {
    if (val === '__new') return openModal('newProject');
    if (val === '__manage') return go('#/settings/projects');
    S.project = val; if (route().b === 'p') go('#/proto');
  },
};
MENU_EXT.dsBind = {
  items(m, item) { return `<div class="menu-label">哪些项目用这套规范</div>` + S.projects.map((p) => item(p.id, esc(p.name), { check: p.ds === m.id, sub: p.ds && p.ds !== m.id ? `现在用 ${(dsById(p.ds) || {}).name}` : '' })).join(''); },
  pick(val, m) { const p = projById(val); const d = dsById(m.id); if (p.ds === m.id) { p.ds = null; toast(`${p.name} 不再使用「${d.name}」`); } else { p.ds = m.id; toast(`${p.name} 改用「${d.name}」，原型已按新规范显示`); } },
};
MENU_EXT.projDs = {
  items(m, item) { const p = projById(m.id); return S.dss.map((d) => item(d.id, esc(d.name), { check: p.ds === d.id, sub: d.ver })).join(''); },
  pick(val, m) { const p = projById(m.id); p.ds = val; toast(`${p.name} 改用「${dsById(val).name}」`); },
};
MENU_EXT.dsCtx = {
  items(m, item) { return item('open', '打开', { icon: 'external' }) + item('copy', '复制一份', { icon: 'copy' }) + item('export', '导出 tokens', { icon: 'download' }) + '<div class="menu-sep"></div>' + item('delete', '删除', { icon: 'trash', danger: true }); },
  pick(val, m) {
    const d = dsById(m.id);
    if (val === 'open') return go('#/proto/ds/' + d.id);
    if (val === 'copy') return copyDs(d);
    if (val === 'export') return toast(`已导出 ${d.name} tokens.json`);
    if (usedBy(d.id).length) return toast(`还有项目在用「${d.name}」，先换掉再删除`);
    S.dss = S.dss.filter((x) => x.id !== d.id); toast('设计规范已删除');
  },
};
function copyDs(d) { const c = clone(d); c.id = 'ds-' + Math.random().toString(36).slice(2, 7); c.name = d.name + ' 副本'; c.updated = '刚刚'; S.dss.push(c); go('#/proto/ds/' + c.id); toast('已复制一份，可以在副本上改'); }

const DS_FROM = [['blank', '空白'], ['copy', '复制现有'], ['figma', '从 Figma 导入'], ['code', '从代码提取']];
MODAL_EXT.newDs = (m, wrap) => {
  const from = m.from || 'copy'; const base = m.base || S.dss[0].id; const proj = m.proj || '__none';
  return wrap('新建设计规范', `<div class="field"><label>名称</label><input class="input" id="ds-name" autofocus placeholder="例如：会员中心规范" value="${esc(m.name || '')}"></div>
    <div class="field"><label>从哪里开始</label><div class="seg">${DS_FROM.map(([k, l]) => `<button class="${from === k ? 'on' : ''}" data-act="mset" data-k="from" data-v="${k}">${l}</button>`).join('')}</div></div>
    ${from === 'copy' ? `<div class="field"><label>复制哪一套</label><div class="seg wrap">${S.dss.map((d) => `<button class="${base === d.id ? 'on' : ''}" data-act="mset" data-k="base" data-v="${d.id}">${esc(d.name)}</button>`).join('')}</div></div>` : ''}
    ${from === 'figma' ? `<div class="field"><label>Figma 文件链接</label><input class="input" placeholder="https://figma.com/design/…"></div>` : ''}
    ${from === 'code' ? `<div class="field"><label>从哪个项目的代码里提取</label><div class="seg">${S.projects.map((p) => `<button class="${(m.src || 'shop') === p.id ? 'on' : ''}" data-act="mset" data-k="src" data-v="${p.id}">${esc(p.name)}</button>`).join('')}</div></div>` : ''}
    <div class="field"><label>用于哪个项目</label><div class="seg wrap">${S.projects.map((p) => `<button class="${proj === p.id ? 'on' : ''}" data-act="mset" data-k="proj" data-v="${p.id}">${esc(p.name)}</button>`).join('')}<button class="${proj === '__none' ? 'on' : ''}" data-act="mset" data-k="proj" data-v="__none">暂不绑定</button></div></div>`,
    `<button class="btn" data-act="closeModal">取消</button><button class="btn primary" data-act="createDs">创建</button>`);
};
// a project is just a name: code, research, writing… a repo or a design system is added only if you want one
MODAL_EXT.newProject = (m, wrap) => {
  const add = (k, label, icon) => `<button class="btn ghost add-opt" data-act="mset" data-k="${k}" data-v="1">${ic(icon, 'sm')}${label}</button>`;
  return wrap('新建项目', `<div class="field"><label>项目名称</label><input class="input" id="proj-name" autofocus placeholder="例如：会员小程序、竞品调研" value="${esc(m.name || '')}"></div>
    ${m.withRepo ? `<div class="field"><label>GitHub 仓库</label><input class="input mono" id="proj-repo" placeholder="you/repo" value="${esc(m.repo || '')}"></div>` : ''}
    ${m.withDs ? `<div class="field"><label>设计规范</label><div class="seg wrap">${S.dss.map((d) => `<button class="${(m.ds || S.dss[0].id) === d.id ? 'on' : ''}" data-act="mset" data-k="ds" data-v="${d.id}">${esc(d.name)}</button>`).join('')}</div></div>` : ''}
    ${!m.withRepo || !m.withDs ? `<div class="row" style="gap:8px">${m.withRepo ? '' : add('withRepo', '关联 GitHub 仓库', 'pr')}${m.withDs ? '' : add('withDs', '使用设计规范', 'palette')}</div>` : ''}`,
    `<button class="btn" data-act="closeModal">取消</button><button class="btn primary" data-act="createProject">创建</button>`);
};

/* ------------------------------------------------------------ actions */
function afterHandled(p, msg) {
  const next = queue()[0];
  if (next) { toast(msg); go('#/proto/p/' + next.id); }
  else { toast(`${msg}，待处理的页面都看完了`); go('#/proto'); }
}
SEND_EXT['proto-'] = (key, text) => {
  const p = pageById(key.slice(6)); if (!p) return;
  S.drafts[key] = ''; S.proto.busy = p.id; render();
  setTimeout(() => {
    S.proto.busy = null;
    const n = +p.ver.slice(1) + 1;
    if (p.state === 'done' || p.state === 'issue') { p.prev = clone(p.blocks); p.changes = []; p.base = 0; }
    p.changes = p.changes || []; if (p.base == null) p.base = p.changes.length;
    p.changes.push([p.changes.length + 1, text, null]);
    p.ver = 'v' + n; p.state = p.prev ? 'review' : 'new';
    p.history = [[p.ver, '刚刚', text.slice(0, 16)], ...(p.history || [])];
    toast(`已按你的要求生成 ${p.ver}`);
  }, 1400);
};
Object.assign(ACT, {
  protoStart() { const q = queue(); if (q[0]) go('#/proto/p/' + q[0].id); },
  protoFocus(el) { S.proto.focus = el.dataset.v; render(); },
  protoZoom(el) { const v = +el.dataset.v; const steps = [0.5, 0.67, 0.8, 1, 1.25, 1.5]; let i = steps.indexOf(S.proto.zoom); if (i < 0) i = 3; S.proto.zoom = v === 0 ? 1 : steps[Math.max(0, Math.min(steps.length - 1, i + v))]; render(); },
  cvJump(el) {
    const f = el.dataset.f;
    const doJump = () => { const sec = document.getElementById('cv-' + f); const sc = document.querySelector('.canvas-wrap'); if (sec && sc) sc.scrollTo({ top: sec.offsetTop * S.proto.zoom - 8, behavior: 'smooth' }); };
    if (route().b) { go('#/proto'); setTimeout(doJump, 30); } else doJump();
  },
  protoCompare(el) { S.proto.compare = el.dataset.v === '1'; render(); },
  protoDev() { S.proto.dev = !S.proto.dev; if (!S.right.proto) { S.right.proto = true; S.anim.right = true; } render(); },
  node(el) { S.proto.node = el.dataset.v; render(); },
  protoNav(el) {
    const p = pageById(route().c); const q = queue(); const list = q.includes(p) ? q : projPages();
    const n = list[list.indexOf(p) + +el.dataset.v]; if (n) go('#/proto/p/' + n.id);
  },
  regen(el) { const id = el.dataset.id; S.proto.busy = id; render(); setTimeout(() => { S.proto.busy = null; toast('已重新生成，改动要点和刚才一致'); }, 1300); },
  protoConfirm(el) {
    const p = pageById(el.dataset.id); p.state = 'done'; p.prev = null; p.base = null;
    if (!S.proto.confirmed.includes(p.id)) S.proto.confirmed.push(p.id);
    S.proto.coding = false;
    afterHandled(p, `已确认「${p.name}」`);
  },
  protoFix(el) {
    const p = pageById(el.dataset.id); p.issues = p.issues.filter((d) => d.id !== el.dataset.d);
    p.blocks.forEach((b) => { if (b[2] && b[2].t === el.dataset.d) { delete b[2].radius; delete b[2].m; delete b[2].t; } });
    if (!p.issues.length) { p.state = 'done'; p.blocks.forEach((b) => { if (b[2]) { delete b[2].drift; delete b[2].radius; } }); afterHandled(p, `「${p.name}」已符合规范`); } else toast('已修复这一处');
  },
  protoFixAll(el) {
    const p = pageById(el.dataset.id); p.issues = []; p.state = 'done';
    p.blocks.forEach((b) => { if (b[2]) { delete b[2].drift; delete b[2].radius; delete b[2].m; } });
    if (route().b === 'ds') toast(`「${p.name}」已全部修复`); else afterHandled(p, `「${p.name}」已全部修复`);
  },
  startCoding() { S.proto.coding = true; toast(`Claude Opus 开始按 ${S.proto.confirmed.length} 个已确认页面写代码`, { label: '查看任务', go: '#/task/T-139' }); },
  protoGenFirst() { toast('已让主 Bot 规划第一批页面，生成后会出现在这里'); },
  mset(el) { const k = el.dataset.k; ['ds-name', 'proj-name'].forEach((id) => { const i = document.getElementById(id); if (i) S.modal.name = i.value; }); const rp = document.getElementById('proj-repo'); if (rp) S.modal.repo = rp.value; S.modal[k] = el.dataset.v; render(); },
  createDs() {
    const m = S.modal; const name = (document.getElementById('ds-name') || {}).value?.trim() || '未命名规范';
    const from = m.from || 'copy'; const base = dsById(m.base || S.dss[0].id);
    const d = { id: 'ds-' + Math.random().toString(36).slice(2, 7), name, ver: 'v0.1', platform: from === 'copy' ? base.platform : '移动端', updated: '刚刚',
      tokens: from === 'blank' ? { primary: '#3A3A3C', text: '#1D1D1F', muted: '#8E8E93', bg: '#FFFFFF', field: '#F2F2F7', danger: '#D70015', radius: 10, font: 'system-ui' } : clone(base.tokens),
      comps: from === 'blank' ? [['按钮', 0], ['输入框', 0], ['卡片', 0]] : clone(base.comps) };
    S.dss.push(d);
    if (m.proj && m.proj !== '__none') projById(m.proj).ds = d.id;
    S.modal = null; go('#/proto/ds/' + d.id);
    toast(from === 'figma' ? '正在从 Figma 导入，完成后会更新' : from === 'code' ? '正在从代码里提取 token，完成后会更新' : `已创建「${name}」`);
  },
  createProject() {
    const m = S.modal; const name = (document.getElementById('proj-name') || {}).value?.trim() || '新项目';
    const id = 'p' + Math.random().toString(36).slice(2, 6);
    const repo = ((document.getElementById('proj-repo') || {}).value || '').trim();
    S.projects.push({ id, name, repo: repo || null, ds: m.withDs ? m.ds || S.dss[0].id : null, frame: 'web', features: [] });
    S.project = id; const ch = createChannel({ name, proj: id }); const from = m.from; S.modal = null;
    go(from === 'chat' ? '#/chat/' + ch : '#/proto'); toast(`已创建项目「${name}」和它的频道`);
  },
  dsCopy(el) { copyDs(dsById(el.dataset.id)); },
});
