/* Dynamic ADE prototype — usage. Loaded as a classic script; shares globals with core.js. */
/* ----------------------------------------------------------------- usage */
function filteredReqs() {
  const u = S.usage;
  let r = REQUESTS.filter((x) => u.model === 'all' || x.model === u.model);
  if (u.range === 'today') r = r.slice(0, 48);
  return r;
}
function usageList(active) {
  return `<div class="list-head"><button class="icon-btn" data-go="#/settings" data-tip="返回设置">${ic('left')}</button><div class="list-title">用量</div></div>
    <div class="list-body scroll">
      <button class="item ${active === 'log' ? 'on' : ''}" data-go="#/usage/log"><span class="ic">${ic('list', 'sm')}</span><span class="grow">请求日志</span></button>
      <button class="item ${active === 'quota' ? 'on' : ''}" data-go="#/usage/quota"><span class="ic">${ic('gauge', 'sm')}</span><span class="grow">订阅额度</span></button>
      <div class="divider" style="margin:8px 10px"></div>
      <div class="item ${active === 'dev' ? 'on' : ''}" ${S.usage.dev ? 'data-go="#/usage/dev"' : ''} style="cursor:${S.usage.dev ? 'pointer' : 'default'}"><span class="ic">${ic('code', 'sm')}</span><span class="grow">开发者指标</span>${sw('usageDev', S.usage.dev)}</div>
    </div>`;
}
const RANGE = { today: '今天', '7d': '近 7 天', '30d': '近 30 天' };
// the sample log is a slice of the day; these scale it to the whole day / week / month
const SCALE = 26.75;
const rangeMult = () => (S.usage.range === 'today' ? 1 : S.usage.range === '7d' ? 6.4 : 27.2);
const usd = (n) => '$' + (n >= 1000 ? Math.round(n).toLocaleString('en-US') : n >= 100 ? n.toFixed(0) : n >= 1 ? n.toFixed(2) : n.toFixed(3));
const sec = (n) => (n ? n.toFixed(2) + 's' : '—');
const tps = (n) => (n ? Math.round(n) + ' tok/s' : '—');
// what this month's tokens would have cost at API prices, against what the subscriptions cost
function monthValue() {
  const day = REQUESTS.reduce((a, x) => a + x.cost, 0) * SCALE;
  const month = day * 21; const fee = QUOTAS.reduce((a, q) => a + q.fee, 0);
  return { month, fee, times: month / fee };
}
// this month's tokens at API prices against the subscription fees: the number that says "worth it"
function valueCard(style = '') {
  const v = monthValue();
  return `<div class="card quota value-card" style="${style}"><span class="k">本月折合</span><span class="v num">${usd(v.month)}</span>
    <div class="row" style="margin-top:auto"><span class="muted grow">订阅 ${usd(v.fee)} / 月</span><span class="value-x num">${v.times.toFixed(1)} 倍</span></div>${meter(Math.min(1, 1 / v.times), 'accent')}</div>`;
}
function quotaPanel() {
  return rightHead('订阅额度', 'usage') + `<div class="right-body scroll col" style="gap:10px">
    ${valueCard()}
    ${QUOTAS.map((q) => `<div class="card quota" style="min-height:118px"><div class="top"><span style="font-weight:600" class="grow">${q.name}</span><span class="pct num">${Math.round(q.used * 100)}%</span></div>${meter(q.used, q.used > 0.8 ? 'danger' : q.used > 0.6 ? 'warn' : 'accent')}<span class="muted">${q.reset}</span></div>`).join('')}
    <button class="btn block" data-go="#/usage/quota">查看额度详情</button></div>`;
}
function viewUsage(r) {
  const tab = ['log', 'quota', 'dev'].includes(r.b) ? r.b : 'log';
  if (tab === 'quota') return viewQuota();
  if (tab === 'dev') return viewDev();
  const reqs = filteredReqs();
  const sum = (k) => reqs.reduce((a, x) => a + x[k], 0);
  const mult = rangeMult();
  const big = (n) => { n *= mult; return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : (n / 1000).toFixed(0) + 'K'; };
  const rows = reqs.map((x) => {
    const open = S.usage.open === x.id;
    const row = `<tr class="${open ? 'open' : ''}" data-act="reqOpen" data-id="${x.id}"><td class="num muted">${x.time}</td><td><span class="ellipsis" style="max-width:150px;display:inline-block;vertical-align:middle">${esc(sessionTitle(x.session))}</span></td><td>${modelName(x.model)}</td><td class="r-al num">${fmtK(x.input)}</td><td class="r-al num">${fmtK(x.cache)}</td><td class="r-al num">${fmtK(x.output)}</td><td class="r-al num">${sec(x.ttft)}</td><td class="r-al num">${tps(x.tps)}</td><td class="r-al num">${x.ok ? usd(x.cost) : '—'}</td><td class="r-al">${x.ok ? `<span class="status st-done" style="justify-content:flex-end"><span class="d"></span>200</span>` : `<span class="status st-fail" style="justify-content:flex-end"><span class="d"></span>429</span>`}</td></tr>`;
    if (!open) return row;
    const hit = x.input ? Math.round((x.cache / x.input) * 100) + '%' : '—';
    const p = PRICES[x.model] || [0, 0, 0];
    const split = `输入 ${usd(((x.input - x.cache) * p[0]) / 1e6)} · 缓存 ${usd((x.cache * p[1]) / 1e6)} · 输出 ${usd((x.output * p[2]) / 1e6)}`;
    return row + `<tr class="detail"><td colspan="10">${x.ok ? `<div class="req-detail">${[['缓存命中', hit], ['总耗时', sec(x.dur)], ['费用拆分', split], ['请求 ID', `<span class="mono">${x.id}</span>`]].map(([k, v]) => `<div class="card"><div class="muted">${k}</div><div style="font-size:16px;margin-top:2px">${v}</div></div>`).join('')}</div>` : `<div class="card row" style="padding:12px 14px;color:var(--danger)">${ic('alert', 'sm')}${x.err}</div>`}
      <div class="row" style="margin-top:10px"><button class="btn" data-go="#/sessions/${x.session}">${ic('sessions', 'sm')}打开会话</button><button class="btn ghost" data-act="copy" data-v="${x.id}">${ic('copy', 'sm')}复制请求 ID</button></div></td></tr>`;
  }).join('');
  const main = `<div class="main-head"><span class="head-title">请求日志</span><div class="grow"></div>
      ${sel('usageRange', RANGE[S.usage.range], '', 'boxed')}${sel('usageModel', S.usage.model === 'all' ? '全部模型' : modelName(S.usage.model), '', 'boxed')}
      <button class="icon-btn" data-act="toastOnly" data-msg="已导出 ${reqs.length} 条请求为 CSV" data-tip="导出 CSV">${ic('download')}</button>${panelBtn('usage')}</div>
    <div class="main-body scroll" data-scroll="usage-log"><div class="page" style="max-width:none;padding-top:0">
      <div class="grid c5" style="margin-bottom:16px">${[['请求', Math.round(reqs.length * mult * SCALE).toLocaleString()], ['输入', big(sum('input'))], ['缓存读', big(sum('cache'))], ['输出', big(sum('output'))], ['折合美元', usd(sum('cost') * SCALE * mult), 'money']].map(([k, v, c]) => `<div class="card stat ${c || ''}" style="min-height:96px"><span class="k">${k}</span><span class="v num">${v}</span></div>`).join('')}</div>
      <div class="table-scroll"><table class="table req-table"><thead><tr><th>时间</th><th>会话</th><th>模型</th><th class="r-al">输入</th><th class="r-al">缓存读</th><th class="r-al">输出</th><th class="r-al">首字延迟</th><th class="r-al">输出速度</th><th class="r-al">折合</th><th class="r-al">状态</th></tr></thead><tbody>${rows || '<tr><td colspan="10"><div class="empty">没有符合条件的请求</div></td></tr>'}</tbody></table></div>
    </div></div>`;
  return { rail: 'settings', list: usageList('log'), main, right: S.right.usage ? quotaPanel() : '' };
}
function hourlyChart() {
  const max = 35;
  const cur = 12;
  return `<div class="chart">
    ${[10, 20, 30].map((v) => `<div class="grid-l" style="bottom:${26 + (v / max) * 154}px"><span>${v}K</span></div>`).join('')}
    ${HOURLY.map((v, h) => `<div class="bar ${h > cur ? 'dim' : ''}" data-tip="${String(h).padStart(2, '0')}:00 · ${h > cur ? '还没到' : v + 'K tokens'}"><i style="height:${h > cur ? 2 : Math.max(2, (v / max) * 154)}px"></i></div>`).join('')}
    <div class="axis"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00</span></div></div>`;
}
// Per model, from your own requests: how fast it starts, how fast it writes, how much it reuses cache, what it costs.
// The things public benchmarks rarely show for your workload.
function modelStats() {
  const mult = rangeMult();
  const rows = MODELS.map((m) => {
    const all = REQUESTS.filter((x) => x.model === m.id); const ok = all.filter((x) => x.ok);
    if (!all.length) return null;
    const avg = (f) => ok.reduce((a, x) => a + f(x), 0) / Math.max(1, ok.length);
    const inTok = ok.reduce((a, x) => a + x.input, 0);
    return { m, n: Math.round(all.length * SCALE * mult), ttft: avg((x) => x.ttft), tps: avg((x) => x.tps), hit: ok.reduce((a, x) => a + x.cache, 0) / Math.max(1, inTok), okRate: ok.length / all.length, cost: ok.reduce((a, x) => a + x.cost, 0) * SCALE * mult, per: avg((x) => x.cost) };
  }).filter(Boolean).sort((a, b) => b.n - a.n);
  const maxT = Math.max(...rows.map((r) => r.ttft)); const maxV = Math.max(...rows.map((r) => r.tps));
  const bar = (v, max) => `<span class="mbar"><i style="width:${Math.round((v / max) * 100)}%"></i></span>`;
  return `<div class="section"><div class="section-head"><span class="section-title">各模型表现</span><div class="grow"></div>${sel('usageRange', RANGE[S.usage.range], '', 'boxed')}</div>
    <table class="table model-table"><thead><tr><th>模型</th><th class="r-al">请求</th><th>平均首字延迟</th><th>平均输出速度</th><th class="r-al">缓存命中</th><th class="r-al">成功率</th><th class="r-al">每次请求</th><th class="r-al">折合</th></tr></thead>
    <tbody>${rows.map((r) => `<tr data-act="modelLog" data-id="${r.m.id}"><td><b style="font-weight:500">${r.m.name}</b></td><td class="r-al num">${r.n.toLocaleString()}</td>
      <td><span class="mcell"><span class="num">${sec(r.ttft)}</span>${bar(r.ttft, maxT)}</span></td>
      <td><span class="mcell"><span class="num">${tps(r.tps)}</span>${bar(r.tps, maxV)}</span></td>
      <td class="r-al num">${Math.round(r.hit * 100)}%</td><td class="r-al num">${(r.okRate * 100).toFixed(1)}%</td><td class="r-al num">${usd(r.per)}</td><td class="r-al num">${usd(r.cost)}</td></tr>`).join('')}</tbody></table></div>`;
}
Object.assign(ACT, { modelLog(el) { S.usage.model = el.dataset.id; S.usage.open = null; go('#/usage/log'); } });
function viewQuota() {
  const main = `<div class="main-head"><span class="head-title">订阅额度</span><div class="grow"></div><button class="btn" data-go="#/settings/account">${ic('settings', 'sm')}管理订阅</button></div>
    <div class="main-body scroll"><div class="page" style="padding-top:0">
      <div class="grid c4">${valueCard('min-height:190px')}${QUOTAS.map((q) => `<div class="card quota" style="min-height:190px">
        <div class="top"><span style="font-weight:600" class="grow">${q.name}</span>${status(q.used > 0.6 ? 'wait' : 'done', q.used > 0.6 ? '用得较快' : '充足')}</div>
        <div class="row" style="align-items:baseline"><span class="pct num">${Math.round(q.used * 100)}%</span><span class="muted">5 小时窗口</span></div>
        ${meter(q.used, q.used > 0.6 ? 'warn' : 'accent')}
        <div class="row" style="margin-top:6px"><span class="muted grow">本周</span><span class="num">${Math.round(q.week * 100)}%</span></div>${meter(q.week)}
        <span class="muted" style="margin-top:auto">${q.reset}</span></div>`).join('')}</div>
      ${modelStats()}
      <div class="section"><div class="section-head"><span class="section-title">今天每小时的 Tokens</span><span class="muted">合计 98.9K</span></div>
        <div class="card" style="padding:28px 20px 14px">${hourlyChart()}</div></div>
      <div class="section"><div class="section-head"><span class="section-title">额度提醒</span></div>
        <div class="rows"><div class="r"><span class="lbl">用到 80% 时提醒我</span>${sw('q.warn', S.set['q.warn'])}</div><div class="r"><span class="lbl">用完时暂停新任务，不自动换模型</span>${sw('q.pause', S.set['q.pause'])}</div></div></div>
    </div></div>`;
  return { rail: 'settings', list: usageList('quota'), main };
}
function viewDev() {
  if (!S.usage.dev) {
    const main = `<div class="main-head"><span class="head-title">开发者指标</span></div><div class="main-body"><div class="empty" style="padding-top:18vh"><div class="serif" style="font-size:24px">开发者指标已隐藏</div><p>缓存命中、交接成本这些数字只在排查时有用。</p><button class="btn primary" data-act="sw" data-key="usageDev">显示开发者指标</button></div></div>`;
    return { rail: 'settings', list: usageList('dev'), main };
  }
  const sess = [['S-201 实现登录页 v4', 'Claude Opus', '91%', '34%', '0'], ['S-198 订单列表前端', 'Gemini Pro', '72%', '21%', '1'], ['S-204 排查 Android 推送', 'GPT-5 Codex', '64%', '18%', '0'], ['主 Bot', 'Claude Opus', '88%', '15%', '—'], ['S-190 首页骨架屏', 'Claude Sonnet', '57%', '12%', '1']];
  const hand = [['10:05', 'Claude Opus → Gemini Pro', '交接包', '2.8K', '−94%'], ['昨天 16:20', 'Claude Sonnet → Claude Opus', '交接包', '3.1K', '−91%'], ['昨天 11:02', 'GPT-5 Codex → Claude Sonnet', '全量重放', '61.4K', '—']];
  const main = `<div class="main-head"><span class="head-title">开发者指标</span><div class="grow"></div>${sel('usageRange', RANGE[S.usage.range], '', 'boxed')}</div>
    <div class="main-body scroll"><div class="page" style="max-width:none;padding-top:0">
      <div class="grid c4">${[['缓存命中率', '68%'], ['单次交接注入', '2.9K'], ['上下文压缩', '12 次'], ['交接后重复探索', '4%']].map(([k, v]) => `<div class="card stat" style="min-height:96px"><span class="k">${k}</span><span class="v num">${v}</span></div>`).join('')}</div>
      <div class="section"><div class="section-head"><span class="section-title">各会话</span></div>
        <table class="table"><thead><tr><th>会话</th><th>模型</th><th class="r-al">缓存命中</th><th class="r-al">额度占比</th><th class="r-al">交接次数</th></tr></thead><tbody>${sess.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td class="r-al num">${r[2]}</td><td class="r-al num">${r[3]}</td><td class="r-al num">${r[4]}</td></tr>`).join('')}</tbody></table></div>
      <div class="section"><div class="section-head"><span class="section-title">模型交接</span></div>
        <table class="table"><thead><tr><th>时间</th><th>交接</th><th>方式</th><th class="r-al">注入</th><th class="r-al">比全量重放</th></tr></thead><tbody>${hand.map((r) => `<tr data-act="modal" data-modal="handoff" data-id="${r[0] === '10:05' ? 'T-140' : 'T-139'}"><td class="muted">${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td><td class="r-al num">${r[3]}</td><td class="r-al num">${r[4]}</td></tr>`).join('')}</tbody></table></div>
    </div></div>`;
  return { rail: 'settings', list: usageList('dev'), main };
}

VIEWS.usage = viewUsage;
