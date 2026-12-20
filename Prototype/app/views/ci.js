/* Dynamic ADE prototype — CI. A PR's checks run before it can merge; when they fail, the thread's session
   fixes them and runs again (up to the limit in 设置 · 审批 · CI). You're only asked to merge once they're green. */
const CI_IC = { ok: ['okCircle', 'ok'], fail: ['xCircle', 'bad'], run: [null, 'run'], wait: ['clock', 'wait'], skip: ['minus', 'skip'] };
const ciOf = (pr) => S.ci[pr];
const ciRun = (pr, n) => { const c = ciOf(pr); return c && (n ? c.runs.find((r) => r.n === n) : c.runs[c.runs.length - 1]); };
const ciState = (pr) => (ciRun(pr) || {}).result || null;
const ciIcon = (st) => (st === 'run' ? '<span class="spinner"></span>' : ic(CI_IC[st] ? CI_IC[st][0] : 'minus', 'xs'));
function ciChip(pr) {
  const r = ciRun(pr); if (!r) return '';
  const done = r.checks.filter((c) => c[1] === 'ok').length; const n = r.checks.length;
  const label = r.result === 'ok' ? `CI ${n} 项全过` : r.result === 'fail' ? `CI 没过 ${r.checks.filter((c) => c[1] === 'fail').length} 项` : `CI 运行中 ${done}/${n}`;
  return `<button class="ci-chip ${r.result}" data-act="modal" data-modal="ciRun" data-id="${pr}" data-n="${r.n}" data-tip="${ciOf(pr).provider} · 第 ${r.n} 次">${ciIcon(r.result)}${label}</button>`;
}
function ciChecks(r) {
  return `<div class="ci-checks">${r.checks.map(([name, st, dur, note]) => `<div class="ci-check ${CI_IC[st] ? CI_IC[st][1] : ''}"><span class="ci-ic">${ciIcon(st)}</span><span class="grow ellipsis">${esc(name)}${note ? `<span class="muted"> · ${esc(note)}</span>` : ''}</span><span class="muted num">${st === 'skip' ? '跳过' : st === 'wait' ? '排队' : st === 'run' ? '运行中' : dur}</span></div>`).join('')}</div>`;
}
// inside a thread milestone: the run's checks, folded to one line until you open it
function ciSub(pr, n) {
  const r = ciRun(pr, n); if (!r) return '';
  const k = `ci-${pr}-${n}`; const open = S.open[k] ?? r.result !== 'ok';
  return `<div class="tl-sub"><button class="collapse-btn" data-act="toggle" data-key="${k}" data-open="${open ? 1 : 0}">${r.checks.length} 项检查${r.dur ? ` · ${r.dur}` : ''}${ic(open ? 'up' : 'down', 'xs')}</button>
    ${open ? `<div style="margin-top:8px">${ciChecks(r)}${r.log ? `<div class="row" style="margin-top:8px"><button class="text-btn" data-act="modal" data-modal="ciRun" data-id="${pr}" data-n="${n}">看日志${ic('right', 'xs')}</button></div>` : ''}</div>` : ''}</div>`;
}
// thread side panel
function ciCard(t) {
  const c = t.pr && ciOf(t.pr); if (!c) return '';
  const r = ciRun(t.pr);
  return `<div class="card" style="padding:8px 8px"><div class="row" style="padding:6px 10px 4px"><span class="card-title grow">CI</span><span class="muted">${c.provider}</span></div>
    <div style="padding:0 10px 4px">${ciChecks(r)}</div>
    <div class="row" style="padding:6px 10px 6px"><span class="muted grow">第 ${r.n} 次${r.dur ? ` · ${r.dur}` : ''}</span><button class="text-btn" data-act="modal" data-modal="ciRun" data-id="${t.pr}" data-n="${r.n}">全部 ${c.runs.length} 次${ic('right', 'xs')}</button></div></div>`;
}
MODAL_EXT.ciRun = (m, wrap) => {
  const c = ciOf(m.id); const n = +(m.n || c.runs.length); const r = ciRun(m.id, n);
  return wrap(`PR #${m.id} · CI`, `<div class="seg" style="margin-bottom:12px">${c.runs.map((x) => `<button class="${x.n === n ? 'on' : ''}" data-act="ciPick" data-id="${m.id}" data-n="${x.n}">${ciIcon(x.result)}第 ${x.n} 次 · ${x.time}</button>`).join('')}</div>
    ${ciChecks(r)}${r.log ? `<div class="code" style="margin-top:12px;white-space:pre-wrap;word-break:break-all">${esc(r.log)}</div>` : ''}`,
    `<button class="btn" data-act="openPR" data-pr="${m.id}">${ic('external', 'sm')}在 GitHub 打开</button><div class="grow"></div>${r.result === 'fail' ? `<button class="btn" data-act="ciRerun" data-id="${m.id}">重新运行</button>` : ''}<button class="btn primary" data-act="closeModal">好</button>`);
};
Object.assign(ACT, {
  ciPick(el) { S.modal.n = el.dataset.n; render(); },
  ciRerun(el) { S.modal = null; toast(`PR #${el.dataset.id} 的 CI 已重新排队`); },
});
