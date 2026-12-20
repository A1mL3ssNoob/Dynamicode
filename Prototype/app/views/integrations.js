/* Dynamic ADE prototype — integrations. Loaded as a classic script; shares globals with core.js. */
/* ---------------------------------------------------------- integrations */
function viewIntegrations(r) {
  const cat = INT_CATS.find((c) => c.id === r.b) ? r.b : 'all';
  const listHtml = `<div class="list-head"><button class="icon-btn" data-go="#/settings" data-tip="返回设置">${ic('left')}</button><div class="list-title">集成</div><button class="icon-btn" data-act="modal" data-modal="connect" data-tip="添加集成">${ic('plus')}</button></div>
    <div class="list-body scroll">${INT_CATS.map((c) => `<button class="item ${c.id === cat ? 'on' : ''}" data-go="#/integrations/${c.id}"><span class="ic">${ic(c.icon, 'sm')}</span><span class="grow">${c.name}</span><span class="tail">${S.ints.filter((i) => c.id === 'all' || i.cat === c.id).length}</span></button>`).join('')}
      <div class="divider" style="margin:8px 10px"></div>
      <button class="item" data-go="#/settings/approval"><span class="ic">${ic('shield', 'sm')}</span><span class="grow">审批策略</span>${ic('right', 'xs')}</button></div>`;
  const groups = (cat === 'all' ? INT_CATS.slice(1) : INT_CATS.filter((c) => c.id === cat)).map((g) => {
    const items = S.ints.filter((i) => i.cat === g.id);
    return `<div class="section"><div class="section-head"><span class="section-title">${g.name}</span><span class="muted">${items.filter((i) => i.on).length} / ${items.length} 已启用</span></div>
      <div class="rows">${items.map((i) => `<div class="r click" data-act="modal" data-modal="intDetail" data-id="${i.id}"><div class="tile" style="width:34px;height:34px">${ic(i.icon, 'sm')}</div><span style="width:150px;font-weight:500" class="ellipsis">${i.name}</span><span class="grow row" style="gap:6px;flex-wrap:nowrap;overflow:hidden">${i.where.map((w) => `<span class="tag">${esc(w)}</span>`).join('')}</span>${sw('int:' + i.id, i.on)}</div>`).join('')}</div></div>`;
  }).join('');
  const title = INT_CATS.find((c) => c.id === cat).name;
  const main = `<div class="main-head"><span class="head-title">${cat === 'all' ? '全部集成' : title}</span><div class="grow"></div><button class="btn" data-act="modal" data-modal="connect">${ic('plus', 'sm')}添加集成</button>${panelBtn('integrations')}</div>
    <div class="main-body scroll"><div class="page" style="padding-top:0">${groups}</div></div>`;
  const right = S.right.integrations ? rightHead('审批级别', 'integrations') + `<div class="right-body scroll col" style="gap:10px">
    ${LEVELS.map((l) => `<div class="card pad"><div class="row" style="margin-bottom:4px"><span class="tag ${l.l === 'L2' ? 'del' : l.l === 'L1' ? 'mod' : ''}" style="font-weight:600">${l.l}</span><span style="font-weight:600">${l.name}</span></div><div class="muted">${l.text}</div></div>`).join('')}
    <button class="btn block" data-go="#/settings/approval">编辑审批策略</button></div>` : '';
  return { rail: 'settings', list: listHtml, main, right };
}

VIEWS.integrations = viewIntegrations;
