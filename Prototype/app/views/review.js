/* Dynamic ADE prototype — diff review.
   A separate agent with a clean context reviews each PR. It reads only the diff (not the whole repo), so it stays cheap
   and isn't swayed by how the code was written. Each finding gets a level P0–P3; the review ends with a risk level and
   whether the PR can merge. Merging waits on both CI and this (设置 · 审批 · 审查). */
const SEV = { P0: ['P0 阻断', 'p0'], P1: ['P1 必须修', 'p1'], P2: ['P2 建议修', 'p2'], P3: ['P3 可选', 'p3'] };
const RISK = { low: ['低风险', 'ok'], mid: ['中风险', 'warn'], high: ['高风险', 'bad'] };
const F_STATE = { fixing: '线程正在修', fixed: '已修复', ignored: '已忽略' };
const SCOPE_LABEL = { diff: '只看 diff', 'diff+sig': '看 diff 和被改函数的签名', 'diff+callers': '看 diff 和调用方' };
const reviewOf = (pr) => S.reviews[pr];
// a PR only exists once its thread has opened it
const reviewVisible = (r) => r.state !== 'run' || (taskById(r.thread) || {}).pr === r.pr;
const reviewList = () => Object.values(S.reviews).filter(reviewVisible).sort((a, b) => b.pr - a.pr);
const blocking = (sev) => ({ P0: ['P0'], P1: ['P0', 'P1'], P2: ['P0', 'P1', 'P2'] })[S.set['review.block']].includes(sev);
// verdict follows the findings as they get fixed or ignored
function reviewVerdict(r) {
  if (!r) return null;
  if (r.state === 'run') return 'run';
  const hard = r.findings.filter((f) => blocking(f.sev));
  if (hard.some((f) => f.state === 'open')) return 'block';
  if (hard.some((f) => f.state === 'fixing')) return 'fixing';
  return 'ok';
}
const reviewApproval = (pr) => S.asks.find((a) => a.kind === 'approve' && a.review === +pr && askPending(a));
const reviewsNeedingYou = () => reviewList().filter((r) => r.state !== 'merged' && (reviewVerdict(r) === 'block' || (reviewVerdict(r) === 'ok' && reviewApproval(r.pr))));
const reviewOk = (pr) => !pr || !S.set['review.required'] || reviewVerdict(reviewOf(pr)) === 'ok';
const sevCount = (r, states = ['open', 'fixing']) => {
  const n = {}; r.findings.filter((f) => states.includes(f.state)).forEach((f) => { n[f.sev] = (n[f.sev] || 0) + 1; });
  return Object.entries(n).sort().map(([k, v]) => `${v} 条 ${k}`).join('、');
};
const VERDICT = { ok: ['okCircle', '可以合并', 'ok'], block: ['xCircle', '不建议合并', 'fail'], fixing: [null, '修复中', 'run'], run: [null, '审查中', 'run'] };
const verdictIcon = (v) => (VERDICT[v][0] ? ic(VERDICT[v][0], 'xs') : '<span class="spinner"></span>');

// one chip, next to the CI chip, wherever a merge is asked for
function reviewChip(pr) {
  const r = reviewOf(pr); if (!r) return '';
  const v = reviewVerdict(r); const extra = v === 'block' ? ` · ${sevCount(r, ['open']).split('、')[0]}` : '';
  return `<button class="ci-chip ${VERDICT[v][2]}" data-go="#/review/${pr}" data-tip="${modelName(r.model)} · ${SCOPE_LABEL[S.set['review.scope']]}">${verdictIcon(v)}审查 · ${VERDICT[v][1]}${extra}</button>`;
}
// what still stands between this PR and the merge button
function mergeGate(a) {
  const ci = !a.ci || !S.set['ci.required'] || ciState(a.ci) === 'ok';
  const rv = reviewOk(a.review);
  return { ok: ci && rv, label: !ci && !rv ? '等 CI 和审查' : !ci ? '等 CI 通过' : '等审查通过' };
}

/* ------------------------------------------------------------ list */
function reviewItem(r, active) {
  const v = reviewVerdict(r); const merged = r.state === 'merged';
  const line = merged ? '已合并' : v === 'block' ? `不建议合并 · ${sevCount(r, ['open']).split('、')[0]}` : v === 'ok' ? (reviewApproval(r.pr) ? '可以合并 · 等你批准' : '可以合并') : VERDICT[v][1];
  const cls = merged ? 'done' : v === 'block' ? 'bad' : v === 'ok' && reviewApproval(r.pr) ? 'wait' : v === 'ok' ? 'done' : 'run';
  return `<button class="item tall ${r.pr === +active ? 'on' : ''}" data-go="#/review/${r.pr}">
    <div class="col grow" style="gap:1px">
      <div class="row"><span class="grow ellipsis" style="font-weight:500;color:var(--text-0)">#${r.pr} ${esc(r.title)}</span><span class="tail num">${r.time}</span></div>
      <div class="row"><span class="rv-line ${cls} grow ellipsis">${v === 'run' || v === 'fixing' ? '<span class="spinner"></span>' : '<span class="th-dot"></span>'}${esc(line)}</span><span class="muted">${r.project ? esc(projById(r.project).name) : r.repo}</span></div>
    </div></button>`;
}
function reviewListHtml(active) {
  const all = reviewList(); const need = reviewsNeedingYou();
  const busy = all.filter((r) => !need.includes(r) && r.state !== 'merged' && ['run', 'fixing'].includes(reviewVerdict(r)));
  const rest = all.filter((r) => !need.includes(r) && !busy.includes(r));
  const sec = (label, rs) => (rs.length ? `<div class="list-section">${label} ${rs.length}</div>${rs.map((r) => reviewItem(r, active)).join('')}` : '');
  return `<div class="list-head"><div class="list-title">审查</div><button class="icon-btn" data-go="#/settings/approval" data-tip="审查规则">${ic('settings')}</button></div>
    <div class="list-body scroll" data-scroll="review-list">${sec('需要你', need)}${sec('进行中', busy)}${sec('已处理', rest)}</div>`;
}

/* ------------------------------------------------------------ page */
function findingCard(r, f) {
  const [sl, sc] = SEV[f.sev];
  const acts = f.state === 'open'
    ? `<button class="btn" data-act="rvFix" data-pr="${r.pr}" data-f="${f.id}">交给线程修</button><button class="btn ghost" data-act="rvIgnore" data-pr="${r.pr}" data-f="${f.id}">忽略</button>`
    : f.state === 'fixing' ? `<span class="row muted" style="gap:6px"><span class="spinner"></span>${r.thread} 正在修</span>`
      : `<span class="muted">${F_STATE[f.state]}</span>${f.state === 'ignored' ? `<button class="text-btn" data-act="rvReopen" data-pr="${r.pr}" data-f="${f.id}">撤销</button>` : ''}`;
  return `<div class="card rv-f ${f.state === 'open' || f.state === 'fixing' ? '' : 'settled'}">
    <div class="rv-f-head"><span class="sev ${sc}">${sl}</span><span class="card-title grow">${esc(f.title)}</span></div>
    <button class="rv-file mono" data-act="rvOpenFile" data-v="${esc(f.file)}:${f.line}">${esc(f.file)}:${f.line}</button>
    <div class="rv-body">${esc(f.body)}</div>
    <div class="diff">${f.code.map(([n, sg, code]) => `<div class="diff-line ${sg === '+' ? 'add' : sg === '-' ? 'del' : ''}"><span class="ln">${n}</span><span class="sg">${sg.trim()}</span><span>${esc(code)}</span></div>`).join('')}</div>
    <div class="rv-fix"><span class="muted">建议</span><span class="grow">${esc(f.fix)}</span></div>
    <div class="rv-acts">${acts}</div>
  </div>`;
}
function verdictCard(r) {
  const v = reviewVerdict(r); const merged = r.state === 'merged';
  if (v === 'run') return `<div class="card rv-verdict run"><div class="rv-v-head"><span class="spinner"></span><span class="rv-v-title">正在审查</span></div>
    <div class="rv-sum">${modelName(r.model)} 在读 diff：${r.files.length} 个文件 +${r.add} −${r.del}</div></div>`;
  const [rl, rc] = RISK[r.risk] || RISK.low;
  const appr = reviewApproval(r.pr);
  const gate = appr ? mergeGate(appr) : null;
  const acts = merged ? '' : v === 'block'
    ? `<div class="rv-acts"><button class="btn primary" data-act="rvFixAll" data-pr="${r.pr}">全部交给线程修</button><button class="btn" data-act="rvRerun" data-pr="${r.pr}">重新审查</button></div>`
    : appr ? `<div class="rv-acts">${gate.ok ? `<button class="btn primary" data-act="approve" data-id="${appr.id}">批准合并</button>` : `<button class="btn primary" disabled>${gate.label}</button>`}<button class="btn" data-act="rvRerun" data-pr="${r.pr}">重新审查</button><div class="grow"></div><button class="btn ghost danger" data-act="reject" data-id="${appr.id}">拒绝</button></div>` : '';
  return `<div class="card rv-verdict ${VERDICT[v][2]}">
    <div class="rv-v-head">${ic(VERDICT[v][0] || 'clock', 'sm')}<span class="rv-v-title">${merged ? '已合并' : VERDICT[v][1]}</span><span class="tag rv-risk ${rc}">${rl}</span><div class="grow"></div><span class="muted">第 ${r.round} 次审查 · ${r.time}</span></div>
    <div class="rv-sum">${esc(r.summary)}</div>
    ${ciOf(r.pr) ? `<div class="rv-gate">${ciChip(r.pr)}${reviewChip(r.pr)}</div>` : ''}
    ${acts}
  </div>`;
}
function viewReview(r) {
  const list = reviewList(); const need = reviewsNeedingYou();
  const rv = reviewOf(r.b) || need[0] || list[0];
  const v = reviewVerdict(rv); const t = taskById(rv.thread);
  const order = { P0: 0, P1: 1, P2: 2, P3: 3 }; const live = (f) => (f.state === 'open' || f.state === 'fixing' ? 0 : 1);
  const fs = rv.findings.slice().sort((a, b) => live(a) - live(b) || order[a.sev] - order[b.sev]);
  const main = `<div class="main-head bordered"><span class="head-title ellipsis">PR #${rv.pr} ${esc(rv.title)}</span>
      <div class="grow"></div><button class="btn" data-act="openPR" data-pr="${rv.pr}">${ic('external', 'sm')}在 GitHub 打开</button>${panelBtn('review')}</div>
    <div class="main-body scroll" data-scroll="review-${rv.pr}"><div class="page narrow" style="padding-top:20px">
      ${verdictCard(rv)}
      ${v === 'run' ? '' : `<div class="section"><div class="section-head"><span class="section-title">意见</span><span class="muted">${fs.length ? `${fs.length} 条` : ''}</span></div>
        ${fs.length ? `<div class="col" style="gap:12px">${fs.map((f) => findingCard(rv, f)).join('')}</div>` : `<div class="card pad muted">没有意见</div>`}</div>`}
    </div></div>`;
  const right = S.right.review ? rightHead('详情', 'review') + `<div class="right-body scroll col" style="gap:12px">
      <div class="card" style="padding:8px 8px"><div class="row" style="padding:6px 10px 4px"><span class="card-title grow">看了哪些</span><span class="muted num">+${rv.add} −${rv.del}</span></div>
        ${rv.files.map(([f, a, d]) => `<div class="rv-fl" ${f.includes('/') ? `data-tip="${esc(f)}"` : ''}><span class="grow ellipsis ${f.includes('/') ? 'mono' : ''}">${esc(f.split('/').pop())}</span><span class="num ok-t">+${a}</span><span class="num bad-t">−${d}</span></div>`).join('')}
        <div class="muted" style="padding:6px 10px 8px;font-size:13px">${SCOPE_LABEL[S.set['review.scope']]}，没读仓库其他代码</div></div>
      <div class="card" style="padding:8px 8px"><div class="card-title" style="padding:6px 10px 4px">谁做的</div>
        <button class="item" data-go="#/task/${rv.thread}"><span class="ic">${ic('fork', 'sm')}</span><span class="grow ellipsis">${rv.thread} ${esc(t ? t.title : '')}</span>${ic('right', 'xs')}</button>
        <div class="kv" style="padding:4px 10px"><span class="k">写代码</span><span>${esc(rv.author)}</span></div>
        <div class="kv" style="padding:4px 10px 8px"><span class="k">审查</span><span>${modelName(rv.model)} · 独立上下文</span></div></div>
      ${rv.tokens ? `<div class="grid c2"><div class="card stat" style="min-height:92px"><span class="k">审查用了</span><span class="v num">${rv.tokens}</span></div><div class="card stat" style="min-height:92px"><span class="k">用时</span><span class="v num" style="font-size:22px">${rv.dur}</span></div></div>` : ''}
      <div class="card pad"><div class="row" style="margin-bottom:6px"><span class="card-title grow">规则</span><button class="text-btn" data-go="#/settings/approval">修改${ic('right', 'xs')}</button></div>
        <div class="kv"><span class="k">合并前必须通过</span><span>${S.set['review.required'] ? '是' : '否'}</span></div>
        <div class="kv"><span class="k">不建议合并</span><span>有 ${optLabel('reviewBlock', S.set['review.block'])}</span></div>
        <div class="kv"><span class="k">没通过时</span><span>${optLabel('reviewAfter', S.set['review.after'])}</span></div></div>
    </div>` : '';
  return { rail: 'review', list: reviewListHtml(rv.pr), main, right };
}
VIEWS.review = viewReview;

/* ------------------------------------------------------------ in threads */
function reviewSub(pr) {
  const r = reviewOf(pr); if (!r) return '';
  return `<div class="tl-sub"><div class="row" style="gap:8px;flex-wrap:wrap">${reviewChip(pr)}${r.summary ? `<span class="muted ellipsis grow" style="min-width:0">${esc(r.summary)}</span>` : ''}</div></div>`;
}
function reviewCard(t) {
  const rs = reviewList().filter((r) => r.thread === t.id); if (!rs.length) return '';
  return `<div class="card" style="padding:8px 8px"><div class="row" style="padding:6px 10px 4px"><span class="card-title grow">审查</span><span class="muted">${modelName(rs[0].model)}</span></div>
    ${rs.map((r) => { const v = reviewVerdict(r); return `<button class="item" data-go="#/review/${r.pr}"><span class="ci-ic ${VERDICT[v][2] === 'fail' ? 'bad' : VERDICT[v][2]}">${verdictIcon(v)}</span><span class="grow ellipsis">PR #${r.pr} · ${r.state === 'merged' ? '已合并' : VERDICT[v][1]}</span>${r.risk ? `<span class="muted">${RISK[r.risk][0]}</span>` : ''}</button>`; }).join('')}</div>`;
}

/* ------------------------------------------------------------ actions */
function rvNote(r, title, extra = {}) {
  const t = taskById(r.thread); if (!t) return;
  const tl = S.timeline[t.id] = S.timeline[t.id] || timelineFor(t).slice();
  tl.push({ time: now(), icon: 'review', title, ...extra });
}
// the thread's session fixes what it was handed; once nothing blocking is left, review runs again
function rvAfterFix(r) {
  setTimeout(() => {
    r.findings.forEach((f) => { if (f.state === 'fixing') f.state = 'fixed'; });
    if (r.findings.some((f) => f.state === 'fixing')) return render();
    r.state = 'run'; render();
    setTimeout(() => {
      r.state = 'done'; r.round += 1; r.time = now();
      const v = reviewVerdict(r);
      if (v === 'ok') { r.risk = 'low'; r.summary = `第 ${r.round - 1} 次提出的问题已修好，没有新问题。可以合并。`; }
      rvNote(r, `重新审查：${v === 'ok' ? '可以合并' : '还有问题'}`, { review: r.pr, bad: v !== 'ok' });
      toast(`PR #${r.pr} 重新审查：${v === 'ok' ? '可以合并' : '还有问题'}`, { label: '查看', go: '#/review/' + r.pr });
    }, 1400);
  }, 1600);
}
Object.assign(ACT, {
  rvFix(el) {
    const r = reviewOf(el.dataset.pr); const f = r.findings.find((x) => x.id === el.dataset.f); f.state = 'fixing';
    rvNote(r, `审查意见交给会话修：${f.title}`);
    toast(`已交给 ${r.thread}，修好后自动重新审查`); rvAfterFix(r);
  },
  rvFixAll(el) {
    const r = reviewOf(el.dataset.pr); const fs = r.findings.filter((f) => f.state === 'open'); fs.forEach((f) => { f.state = 'fixing'; });
    rvNote(r, `${fs.length} 条审查意见交给会话修`);
    toast(`${fs.length} 条意见已交给 ${r.thread}，修好后自动重新审查`); rvAfterFix(r);
  },
  rvIgnore(el) { const r = reviewOf(el.dataset.pr); const f = r.findings.find((x) => x.id === el.dataset.f); f.state = 'ignored'; toast(blocking(f.sev) ? '已忽略，这条不再挡着合并' : '已忽略'); },
  rvReopen(el) { const r = reviewOf(el.dataset.pr); r.findings.find((x) => x.id === el.dataset.f).state = 'open'; render(); },
  rvRerun(el) {
    const r = reviewOf(el.dataset.pr); r.state = 'run'; render();
    setTimeout(() => { r.state = 'done'; r.round += 1; r.time = now(); toast(`PR #${r.pr} 重新审查完成，结论没变`); }, 1400);
  },
  rvOpenFile(el) { toast(`已在编辑器里打开 ${el.dataset.v}`); },
});
// merging closes the review out
const approveBeforeReview = ACT.approve;
ACT.approve = (el) => {
  approveBeforeReview(el);
  const a = askById(el.dataset.id);
  if (a && a.review && S.approvals[a.id] && S.approvals[a.id].state === 'approved') S.reviews[a.review].state = 'merged';
};
