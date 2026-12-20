/* Dynamic ADE prototype — 设置 · 版本与更新.
   Dynamic ADE is developed with itself. The stable build (the one you use) works on the dev build, a separate install
   with its own data directory and port. A merge to main runs CI and review, then publishes a release. The stable build
   updates itself only when no session is running, and keeps earlier versions so a bad release can be rolled back. */
const relOf = (v) => RELEASES.find((r) => r.ver === v);
const runningSessions = () => S.sessions.filter((s) => s.status === 'run' && s.id !== 'main').length;
Object.assign(OPTS, {
  relChannel: [['stable', '稳定版'], ['beta', '每次合并都更新']],
});
function releasePage() {
  const R = S.rel; const cur = relOf(R.cur); const nxt = R.avail && relOf(R.avail); const busy = runningSessions();
  const notes = (r) => `<ul class="rel-notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`;
  const update = !nxt ? `<div class="r"><span class="lbl grow">已是最新</span><button class="btn" data-act="relCheck">检查更新</button></div>`
    : R.phase ? `<div class="r"><span class="spinner"></span><span class="lbl grow">${R.phase === 'down' ? `正在下载 v${nxt.ver}` : `正在安装 v${nxt.ver}，完成后自动重启`}</span></div>`
      : `<div class="r rel-new"><div class="col grow" style="gap:6px"><span class="lbl" style="font-weight:600">新版本 v${nxt.ver}<span class="muted" style="font-weight:400"> · ${nxt.date}</span></span>${notes(nxt)}
          <span class="muted">${!S.set['rel.auto'] ? '自动更新已关' : S.set['rel.idle'] && busy ? `${busy} 个会话在跑，它们结束后自动更新` : '马上就会自动更新'}</span></div>
          <div class="col" style="gap:8px;align-items:stretch"><button class="btn primary" data-act="relUpdate">现在更新</button><button class="btn" data-act="relNotes" data-v="${nxt.ver}">看改了什么</button></div></div>`;
  const history = RELEASES.filter((r) => R.kept.includes(r.ver));
  return `<div class="section"><div class="section-head"><span class="section-title">正在用</span></div>
      <div class="rows">
        <div class="r"><span class="lbl">稳定版</span><span class="grow"></span><span class="mono">v${cur.ver}</span><span class="muted">${cur.date}</span></div>
        ${update}
      </div></div>
    <div class="section"><div class="section-head"><span class="section-title">开发版</span></div>
      <div class="rows">
        <div class="r"><span class="lbl">状态</span><span class="grow"></span>${status('online', '运行中')}<span class="mono muted">v${DEV_BUILD.ver}</span></div>
        <div class="r"><span class="lbl">跑在</span><span class="grow"></span><span class="muted">${DEV_BUILD.device} · 端口 ${DEV_BUILD.port}</span></div>
        <div class="r"><span class="lbl">数据目录</span><span class="grow"></span><span class="mono muted">${DEV_BUILD.data}</span></div>
        <div class="r"><span class="lbl grow">和稳定版完全分开：数据、端口、Hub 都不共用</span><button class="btn" data-act="toastOnly" data-msg="已在新窗口打开开发版 · 端口 ${DEV_BUILD.port}">${ic('external', 'sm')}打开开发版</button></div>
      </div></div>
    <div class="section"><div class="section-head"><span class="section-title">更新</span></div>
      <div class="rows">
        <div class="r"><span class="lbl">自动更新</span>${settingControl(['', 'sw', 'rel.auto'])}</div>
        <div class="r"><span class="lbl">只在没有会话运行时更新</span>${settingControl(['', 'sw', 'rel.idle'])}</div>
        <div class="r"><span class="lbl">跟随</span>${settingControl(['', 'sel', 'rel.channel', 'relChannel'])}</div>
      </div></div>
    <div class="section"><div class="section-head"><span class="section-title">发版</span></div>
      <div class="rows">
        <div class="r"><span class="lbl">合并到 main 后自动发版</span>${settingControl(['', 'sw', 'rel.autoRelease'])}</div>
        <div class="r"><span class="lbl">发版前再问我一次</span>${settingControl(['', 'sw', 'rel.ask'])}</div>
        <div class="r"><span class="lbl">发到</span><span class="grow"></span><span class="muted">GitHub Releases</span></div>
      </div></div>
    <div class="section"><div class="section-head"><span class="section-title">之前的版本</span></div>
      <div class="rows">${history.map((r) => `<div class="r"><span class="mono" style="width:56px">v${r.ver}</span><span class="grow ellipsis muted">${esc(r.notes.join('；'))}</span><span class="muted">${r.date}</span><button class="btn" data-act="modal" data-modal="rollback" data-id="${r.ver}">回到这个版本</button></div>`).join('')}</div></div>`;
}
SETTINGS.splice(SETTINGS.findIndex((c) => c.id === 'look'), 0, { id: 'release', name: '版本与更新', icon: 'download', groups: [], page: releasePage });

MODAL_EXT.rollback = (m, wrap) => wrap(`回到 v${m.id}？`, `<p style="margin:0;color:var(--text-200);line-height:1.6">稳定版换回 v${m.id}，数据保持不变。v${S.rel.cur} 会保留，之后可以再换回来。回滚期间正在跑的会话会先暂停，回滚后继续。</p>`,
  `<button class="btn" data-act="closeModal">取消</button><button class="btn primary" data-act="relRollback" data-id="${m.id}">回到 v${m.id}</button>`);
MODAL_EXT.relNotes = (m, wrap) => {
  const r = relOf(m.id);
  return wrap(`v${r.ver} 改了什么`, `<ul class="rel-notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
    <div class="col" style="gap:6px;margin-top:12px">${r.prs.map((n) => `<button class="item" data-act="openPR" data-pr="${n}"><span class="ic">${ic('pr', 'sm')}</span><span class="grow">PR #${n}</span>${ic('external', 'xs')}</button>`).join('')}</div>`,
    `<button class="btn primary" data-act="closeModal">好</button>`);
};
Object.assign(ACT, {
  relCheck() { toast('已是最新版本'); },
  relNotes(el) { openModal('relNotes', { id: el.dataset.v }); },
  relUpdate() {
    const R = S.rel; R.phase = 'down'; render();
    setTimeout(() => { R.phase = 'install'; render(); }, 900);
    setTimeout(() => { R.kept = [R.cur, ...R.kept].slice(0, 3); R.cur = R.avail; R.avail = null; R.phase = null; toast(`已更新到 v${R.cur}`); }, 1900);
  },
  relRollback(el) {
    const R = S.rel; const to = el.dataset.id;
    R.kept = [R.cur, ...R.kept.filter((v) => v !== to)].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    R.cur = to; R.avail = RELEASES[0].ver !== to ? RELEASES[0].ver : null; S.modal = null; toast(`已回到 v${to}，自动更新先暂停到你再开`); S.set['rel.auto'] = false;
  },
});
