/* Dynamic ADE prototype — devices. Loaded as a classic script; shares globals with core.js. */
/* --------------------------------------------------------------- devices */
function viewDevices(r) {
  const d = S.devices.find((x) => x.id === r.b) || S.devices[0];
  const listHtml = `<div class="list-head"><button class="icon-btn" data-go="#/settings" data-tip="返回设置">${ic('left')}</button><div class="list-title">设备</div><button class="icon-btn" data-act="modal" data-modal="addDevice" data-tip="接入设备">${ic('plus')}</button></div>
    <div class="list-body scroll">${S.devices.map((x) => `<button class="item ${x.id === d.id ? 'on' : ''}" data-go="#/devices/${x.id}" style="min-height:44px"><span class="ic">${ic(x.icon)}</span><span class="grow ellipsis" style="font-weight:500">${x.name}</span><span class="tail">${x.role}</span>${dotOnly(x.status).replace('margin-top:6px', 'margin:0')}</button>`).join('')}</div>`;
  const jobs = S.sessions.filter((s) => s.device === d.id && s.id !== 'main' && (s.status === 'run' || s.status === 'wait'));
  let content;
  if (d.status === 'offline') {
    content = `<div class="page narrow"><div class="empty" style="padding-top:64px"><div class="serif" style="font-size:24px">${d.name} 还没有接入</div><p>在这台机器上运行下面的命令，它会自动加入 Tailscale 网络并注册成 Worker。</p></div>
      <div class="code" style="position:relative">curl -fsSL https://hub.dynamic.local/install.sh | sh -s -- --join ${d.name}</div>
      <div class="row" style="justify-content:center;margin-top:16px"><button class="btn" data-act="copy" data-v="curl -fsSL https://hub.dynamic.local/install.sh | sh">${ic('copy', 'sm')}复制命令</button><button class="btn primary" data-act="connectDevice" data-id="${d.id}">我已运行</button></div></div>`;
  } else {
    content = `<div class="page">
      ${d.status === 'sleep' ? `<div class="card row" style="padding:12px 16px;margin-top:8px"><span class="muted">${ic('moon', 'sm')}</span><span class="grow">${d.name} 正在休眠，有任务派给它时会自动唤醒。</span><button class="btn primary" data-act="wake" data-id="${d.id}">现在唤醒</button></div>` : ''}
      <div class="section"><div class="grid c3">${[['CPU', d.cpu + '%', d.cpu / 100], ['内存', `${d.mem[0]} / ${d.mem[1]} GB`, d.mem[0] / d.mem[1]], ['磁盘', `${d.disk[0]} / ${d.disk[1]} GB`, d.disk[0] / d.disk[1]]].map(([k, v, p]) => `<div class="card stat"><span class="k">${k}</span><span class="v num">${v}</span><div style="margin-top:auto">${meter(p, p > 0.8 ? 'danger' : 'accent')}</div></div>`).join('')}</div></div>
      <div class="section"><div class="section-head"><span class="section-title">正在运行</span><button class="text-btn" data-go="#/sessions">全部会话${ic('right', 'xs')}</button></div>
        <div class="rows">${jobs.length ? jobs.map((t) => `<div class="r click" data-go="#/sessions/${t.id}">${t.status === 'run' ? '<span class="spinner"></span>' : `<span style="color:var(--warn)">${ic('clock', 'sm')}</span>`}<span class="lbl ellipsis">${esc(t.title)}</span><span class="muted">${modelName(t.model)}</span><span class="muted num" style="width:72px;text-align:right">${t.time}</span>${ic('right', 'xs')}</div>`).join('') : `<div class="r"><span class="lbl muted">现在没有会话在这台设备上运行</span></div>`}</div></div>
      <div class="section"><div class="section-head"><span class="section-title">能力</span><button class="text-btn" data-act="toastOnly" data-msg="正在重新扫描 ${d.name} 上的工具…">${ic('refresh', 'xs')}重新扫描</button></div>
        <div class="row" style="flex-wrap:wrap;gap:8px">${d.caps.map((c) => `<span class="tag outline" style="height:30px;padding:0 10px">${esc(c)}</span>`).join('')}</div></div>
      <div class="section"><div class="section-head"><span class="section-title">网络</span></div>
        <div class="rows">${[['系统', d.os], ['Tailscale 地址', `<span class="mono">${d.ip}</span>`], ['延迟', d.latency], ['运行时间', d.uptime]].map(([k, v]) => `<div class="r"><span class="lbl">${k}</span><span class="muted">${v}</span></div>`).join('')}</div></div>
    </div>`;
  }
  const main = `<div class="main-head bordered"><span class="head-title">${d.name}</span>${status(d.status)}<span class="tag">${d.role}</span><div class="grow"></div>
      ${d.status === 'online' ? `<button class="btn" data-act="modal" data-modal="terminal" data-id="${d.id}">${ic('terminal', 'sm')}打开终端</button>` : ''}
      <button class="icon-btn" data-act="menu" data-menu="devMore" data-id="${d.id}" data-tip="更多">${ic('more')}</button></div>
    <div class="main-body scroll">${content}</div>`;
  return { rail: 'settings', list: listHtml, main };
}

VIEWS.devices = viewDevices;
