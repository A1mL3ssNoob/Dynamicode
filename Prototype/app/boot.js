/* Dynamic ADE prototype — first render and URL-driven demo states (?open=, ?approved=). */
render();
const open = qs.get('open');
if (open) setTimeout(() => {
  if (open === 'palette' || open === 'handoff' || open === 'newSession' || open === 'keys') { openModal(open, { id: route().b }); return; }
  if (open === 'terminal') { openModal('terminal', { id: 'mac-mini' }); return; }
  if (MODAL_EXT[open]) { openModal(open, { id: qs.get('id') || undefined, n: qs.get('n') || undefined }); return; }
  const [kind, id] = open.replace(/^menu:/, '').split(':');
  const el = (id && document.querySelector(`[data-ctx="${kind}"][data-id="${id}"]`)) || document.querySelector(`[data-menu="${kind}"]${id ? `[data-id="${id}"]` : ''}`);
  if (el && el.dataset.menu) ACT.menu(el);
  else if (el) { const r = el.getBoundingClientRect(); S.menu = { kind, id, x: r.left + 120, y: r.top + 20, top: r.top, right: r.left + 120, anim: false }; render(); placeMenu(); }
}, 60);
if (qs.get('approved')) { approve('ap-128'); S.toast = null; render(); }
