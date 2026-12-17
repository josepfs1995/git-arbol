/* global layoutGraph, renderDiff, icon */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const ROW_H = 30, LANE_W = 18, GRAPH_PAD = 14, MAX_GRAPH_W = 320, REFS_W = 200;
const WIP = '__WIP__';

const state = { tabs: [], active: -1, profiles: [], profileId: null };
const profileTabs = new Map(); // id de perfil -> { tabs, active } ya cargados en memoria
let globalIdentity = { name: '', email: '' };
const settings = { ai: { url: 'http://localhost:11434', model: '' }, sideW: 270, detailW: 380, diffLayout: 'split', diffOnly: false };
const failedAvatars = new Set();
let searchText = '';
let dragRef = null;

// ======================================================================
// Utilidades
// ======================================================================
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function h(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }
function hydrate(root = document) { $$('[data-ic]', root).forEach(el => { el.innerHTML = icon(el.dataset.ic, Number(el.dataset.size) || 18); }); }
const fmtDate = ms => new Date(ms).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
function relDate(ms) {
  const s = (Date.now() - ms) / 1000;
  const rtf = new Intl.RelativeTimeFormat('es', { numeric: 'auto' });
  for (const [u, n] of [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]]) {
    if (s >= n) return rtf.format(-Math.floor(s / n), u);
  }
  return 'ahora mismo';
}
function initials(name) {
  const p = String(name || '?').trim().split(/\s+/);
  return ((p[0]?.[0] || '?') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}
function colorFor(str) {
  let x = 0; for (const ch of String(str)) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${x % 360} 45% 42%)`;
}
function highlight(text) {
  if (!searchText) return esc(text);
  const i = text.toLowerCase().indexOf(searchText);
  if (i < 0) return esc(text);
  return esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + searchText.length)) + '</mark>' + esc(text.slice(i + searchText.length));
}
const tab = () => state.tabs[state.active];
const cleanErr = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const short = hsh => (hsh || '').slice(0, 7);

function toast(msg, kind = '', link) {
  const el = h(`<div class="toast ${kind}"></div>`);
  el.textContent = msg;
  if (link) {
    const a = h(`<div style="margin-top:6px"><a>${esc(link)}</a></div>`);
    $('a', a).onclick = e => { e.stopPropagation(); window.api.openExternal(link); };
    el.appendChild(a);
  }
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'err' || kind === 'news' ? 10000 : link ? 15000 : 4500);
  el.onclick = () => el.remove();
}

function avatarEl(c, extraClass = '') {
  const el = h(`<div class="avatar ${extraClass}"></div>`);
  const fallback = () => { el.innerHTML = ''; el.textContent = initials(c.author); el.style.background = colorFor(c.email || c.author); };
  if (c.avatar && !failedAvatars.has(c.avatar)) {
    const img = new Image();
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.alt = '';
    img.src = c.avatar;
    img.onerror = () => { failedAvatars.add(c.avatar); fallback(); };
    el.appendChild(img);
  } else fallback();
  el.title = `${c.author} <${c.email}>`;
  return el;
}

// ======================================================================
// Persistencia
// ======================================================================
const serializeTabs = tabs => tabs.map(t => ({ path: t.path, collapsed: t.collapsed, folders: t.folders, fileView: t.fileView, hiddenStashes: [...(t.hiddenStashes || [])] }));
const profile = () => state.profiles.find(p => p.id === state.profileId);

function persist() {
  const p = profile();
  if (p) { p.tabs = serializeTabs(state.tabs); p.active = state.active; }
  window.api.saveState({
    profiles: state.profiles.map(({ id, name, authorName, authorEmail, avatar, tabs, active }) => ({ id, name, authorName, authorEmail, avatar, tabs, active })),
    profileId: state.profileId,
    settings,
  });
}

// ======================================================================
// Perfiles: cada uno guarda sus pestañas y su autor de git
// ======================================================================
function profileAvatar(p, cls = '') {
  const label = p.authorName || p.name;
  return `<span class="pav ${cls}" style="background:${colorFor(p.authorEmail || p.name)}">${esc(initials(label))}${p.avatar ? `<img class="pav-img" src="${esc(p.avatar)}" alt="" referrerpolicy="no-referrer"/>` : ''}</span>`;
}

function renderProfileBtn() {
  const p = profile(), el = $('#tb-profile');
  if (!p) { el.innerHTML = ''; return; }
  el.innerHTML = `${profileAvatar(p)}<span class="pname">${esc(p.name)}</span><span class="car"></span>`;
  el.title = `Perfil: ${p.name}\nAutor: ${p.authorName || globalIdentity.name || '(git)'} <${p.authorEmail || globalIdentity.email || '(git)'}>`;
}

async function applyIdentity() {
  const p = profile();
  await window.api.setIdentity(p ? { name: p.authorName, email: p.authorEmail, profileId: p.id } : null);
}

function closePMenu() { $('.pmenu')?.remove(); }

function profileMenu() {
  if ($('.pmenu')) return closePMenu();
  const r = $('#tb-profile').getBoundingClientRect();
  const m = h(`<div class="pmenu"><div class="ph">Perfil actual</div><div class="pl"></div>
    <div class="pf"><div class="pi" data-integ>${icon('plug', 16)}Integraciones de este perfil…</div><div class="pi" data-manage>${icon('gear', 16)}Gestionar perfiles…</div><div class="pi" data-new>${icon('plus', 16)}Nuevo perfil…</div></div></div>`);
  for (const p of state.profiles) {
    const n = p.id === state.profileId ? state.tabs.length : (profileTabs.get(p.id)?.tabs.length ?? p.tabs?.length ?? 0);
    const it = h(`<div class="pi ${p.id === state.profileId ? 'cur' : ''}">${profileAvatar(p, 'lg')}<div class="meta"><div class="n">${esc(p.name)}</div>
      <div class="e">${esc(p.authorName || 'Autor de git')} · ${esc(p.authorEmail || 'correo de git')}</div></div><span class="tabs-n">${n} pestaña${n === 1 ? '' : 's'}</span></div>`);
    it.onclick = () => { closePMenu(); switchProfile(p.id); };
    $('.pl', m).appendChild(it);
  }
  $('[data-manage]', m).onclick = () => { closePMenu(); manageProfiles(); };
  $('[data-new]', m).onclick = () => { closePMenu(); editProfile(null); };
  $('[data-integ]', m).onclick = () => { closePMenu(); integrationsDialog(state.profileId); };
  document.body.appendChild(m);
  m.style.top = r.bottom + 6 + 'px';
  m.style.left = Math.max(8, r.right - m.offsetWidth) + 'px';
}

async function switchProfile(id) {
  if (id === state.profileId || !state.profiles.some(p => p.id === id)) return;
  if (tab()) tab().scroll = $('#graph-scroll').scrollTop;
  persist();
  profileTabs.set(state.profileId, { tabs: state.tabs, active: state.active });
  state.profileId = id;
  const p = profile();
  const cached = profileTabs.get(id);
  state.tabs = cached ? cached.tabs : (p.tabs || []).map(t => newTab(t.path, t));
  state.active = cached ? cached.active : Math.min(Math.max(p.active || 0, 0), state.tabs.length - 1);
  await applyIdentity();
  renderProfileBtn();
  persist();
  const t = tab();
  renderAll();
  if (t && !t.data) await refresh(t);
  if (t) $('#graph-scroll').scrollTop = t.scroll || 0;
  autoFetch(t, 60e3);
  toast(`Perfil "${p.name}" · ${state.tabs.length} pestaña${state.tabs.length === 1 ? '' : 's'}`, 'ok');
}

async function editProfile(p) {
  const isNew = !p;
  const dlg = h(`<form class="dialog"><h3>${icon('gear', 18)}${isNew ? 'Nuevo perfil' : `Editar perfil "${esc(p.name)}"`}</h3>
    <label>Nombre del perfil</label><input type="text" name="name" value="${esc(p?.name || '')}" placeholder="Ej. Trabajo, Personal, Cliente X" spellcheck="false"/>
    <label>Nombre de autor para los commits</label><input type="text" name="authorName" value="${esc(p?.authorName || '')}" placeholder="${esc(globalIdentity.name || 'Tu nombre')}" spellcheck="false"/>
    <label>Correo de autor</label><input type="text" name="authorEmail" value="${esc(p?.authorEmail || '')}" placeholder="${esc(globalIdentity.email || 'tu@correo.com')}" spellcheck="false"/>
    ${isNew ? '<label class="check"><input type="checkbox" name="copyTabs"/> Empezar con las pestañas que tengo abiertas ahora</label>' : ''}
    <div class="note">Si dejas el autor vacío se usa la configuración de git (user.name / user.email). La foto sale de GitHub o Gravatar según el correo.</div>
    <div class="actions"><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary">${isNew ? 'Crear y cambiar' : 'Guardar'}</button></div></form>`);
  const close = openModal(dlg);
  $('[data-cancel]', dlg).onclick = () => close();
  dlg.onsubmit = async e => {
    e.preventDefault();
    const name = dlg.elements.name.value.trim();
    if (!name) { dlg.elements.name.focus(); return; }
    const authorName = dlg.elements.authorName.value.trim(), authorEmail = dlg.elements.authorEmail.value.trim();
    const avatar = authorEmail ? await window.api.avatarUrl(authorEmail) : '';
    if (isNew) {
      const np = { id: 'p' + Date.now().toString(36), name, authorName, authorEmail, avatar, tabs: dlg.elements.copyTabs.checked ? serializeTabs(state.tabs) : [], active: dlg.elements.copyTabs.checked ? state.active : 0 };
      state.profiles.push(np);
      close();
      persist();
      await switchProfile(np.id);
    } else {
      Object.assign(p, { name, authorName, authorEmail, avatar });
      close();
      persist();
      if (p.id === state.profileId) { await applyIdentity(); renderProfileBtn(); renderDetail(); }
      toast(`Perfil "${name}" guardado`, 'ok');
    }
  };
}

function manageProfiles() {
  const dlg = h(`<div class="dialog wide"><h3>${icon('gear', 18)}Perfiles</h3><div class="plist"></div>
    <div class="note">Cada perfil recuerda sus pestañas abiertas y usa su propio nombre y correo de autor en los commits que hagas desde la app.</div>
    <div class="actions"><button class="secondary" data-new>${'＋'} Nuevo perfil</button><span class="grow"></span><button class="primary" data-close>Cerrar</button></div></div>`);
  const close = openModal(dlg);
  const fill = () => {
    const list = $('.plist', dlg);
    list.innerHTML = '';
    for (const p of state.profiles) {
      const n = p.id === state.profileId ? state.tabs.length : (profileTabs.get(p.id)?.tabs.length ?? p.tabs?.length ?? 0);
      const row = h(`<div class="prow">${profileAvatar(p, 'lg')}<div class="meta"><div class="n">${esc(p.name)}${p.id === state.profileId ? ' · actual' : ''}</div>
        <div class="e">${esc(p.authorName || '(autor de git)')} &lt;${esc(p.authorEmail || 'correo de git')}&gt; · ${n} pestaña${n === 1 ? '' : 's'}</div></div>
        ${p.id !== state.profileId ? '<button data-use>Usar</button>' : ''}<button data-edit>Editar</button><button data-integ>Integraciones</button>${state.profiles.length > 1 ? '<button class="danger" data-del>Eliminar</button>' : ''}</div>`);
      $('[data-use]', row)?.addEventListener('click', () => { close(); switchProfile(p.id); });
      $('[data-edit]', row).onclick = () => { close(); editProfile(p); };
      $('[data-integ]', row).onclick = () => { close(); integrationsDialog(p.id); };
      $('[data-del]', row)?.addEventListener('click', async () => {
        close();
        if (!await confirmDialog(`¿Eliminar el perfil "${p.name}"?`, 'Se olvidan sus pestañas abiertas y su autor. Los repositorios no se tocan.', 'Eliminar')) return;
        if (p.id === state.profileId) await switchProfile(state.profiles.find(x => x.id !== p.id).id);
        state.profiles = state.profiles.filter(x => x.id !== p.id);
        profileTabs.delete(p.id);
        window.api.integDeleteProfile(p.id);
        persist();
        renderProfileBtn();
        toast(`Perfil "${p.name}" eliminado`, 'ok');
      });
      list.appendChild(row);
    }
  };
  $('[data-new]', dlg).onclick = () => { close(); editProfile(null); };
  $('[data-close]', dlg).onclick = () => close();
  fill();
}

// ======================================================================
// Pestañas
// ======================================================================
function newTab(p, saved = {}) {
  return {
    path: p, data: null, selected: null, limit: 1500, scroll: 0,
    collapsed: saved.collapsed || { tags: true }, folders: saved.folders || {}, fileView: saved.fileView || 'tree',
    hiddenStashes: new Set(saved.hiddenStashes || []),
    showCache: new Map(), explain: {}, closedDirs: new Set(), diff: null, draft: { title: '', description: '' },
  };
}

async function openRepo(dir, activate = true) {
  const existing = state.tabs.findIndex(t => t.path.toLowerCase() === dir.toLowerCase());
  if (existing >= 0) { if (activate) activateTab(existing); return; }
  state.tabs.push(newTab(dir));
  if (activate) await activateTab(state.tabs.length - 1); else renderTabs();
  persist();
}

async function activateTab(i) {
  if (tab()) tab().scroll = $('#graph-scroll').scrollTop;
  state.active = i;
  persist();
  const t = tab();
  if (t && !t.data) { renderAll(); await refresh(t); } else renderAll();
  if (t) $('#graph-scroll').scrollTop = t.scroll || 0;
  autoFetch(t, 60e3);
}

// ---------- Fetch automático: al abrir un repositorio, al volver a la ventana y cada 5 minutos ----------
const AUTO_FETCH_MS = 5 * 60e3;
async function autoFetch(t, maxAge = AUTO_FETCH_MS) {
  if (settings.autoFetch === false || !t?.data?.remotes?.length || t.fetching || t.busy || Date.now() - (t.fetchedAt || 0) < maxAge) return;
  const btn = $('[data-act="fetch"]');
  btn.classList.add('busy');
  let r;
  t.fetching = window.api.action(t.path, 'autoFetch').then(x => { r = x; }, e => { r = { error: cleanErr(e), added: [], removed: [], updated: [] }; });
  await t.fetching;
  t.fetching = null;
  t.fetchedAt = Date.now();
  if (!state.tabs.some(x => x.fetching)) btn.classList.remove('busy');
  t.fetchError = r.error;
  if (r.error && !t.fetchWarned) {
    t.fetchWarned = true;
    if (t === tab()) toast(`No se pudo hacer el fetch automático de ${t.data.name}: puede que no veas los últimos cambios del remoto.\n${r.error.split('\n').slice(0, 4).join('\n')}`, 'err');
  } else if (!r.error) t.fetchWarned = false;
  fetchTitle();
  if (!r.added.length && !r.removed.length && !r.updated.length) return;
  // No se redibuja mientras escribes, arrastras, ves un diff o tienes un menú o diálogo abierto.
  while (t === tab() && uiBusy(t)) await new Promise(ok => setTimeout(ok, 700));
  if (!state.tabs.includes(t)) { t.data = null; return; }
  await refreshKeepingPlace(t);
  if (t === tab()) toast(fetchSummary(t, r), 'news');
}
function uiBusy(t) {
  const a = document.activeElement;
  return !!(t.busy || t.diff || dragRef || $('.af-pop') || !$('#modal').classList.contains('hidden') || !$('#ctxmenu').classList.contains('hidden')
    || (a && a.id !== 'search' && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && document.hasFocus()));
}
// Refresca sin que el árbol salte: la primera fila visible se queda en el mismo sitio aunque entren commits por encima.
async function refreshKeepingPlace(t) {
  const sc = $('#graph-scroll'), side = $('#side-lists'), y = sc.scrollTop, sy = side.scrollTop;
  const i = Math.floor(y / ROW_H), anchor = t === tab() && y > 0 ? t._list?.[i]?.hash : null;
  await refresh(t, true);
  if (t !== tab()) return;
  const j = anchor ? t._list.findIndex(c => c.hash === anchor) : -1;
  sc.scrollTop = j >= 0 ? y + (j - i) * ROW_H : y;
  side.scrollTop = sy;
}
function fetchSummary(t, r) {
  const names = l => l.slice(0, 4).join(', ') + (l.length > 4 ? ` y ${l.length - 4} más` : '');
  const isBranch = k => t.data.remotes.some(x => k.startsWith(x.name + '/'));
  const added = r.added.filter(isBranch), tags = r.added.length - added.length, removed = r.removed.filter(isBranch), upd = r.updated.filter(isBranch);
  const cur = t.data.branches.local.find(b => b.current);
  return ['Novedades del remoto',
    added.length && `· ${added.length} rama(s) nueva(s): ${names(added)}`,
    upd.length && `· ${upd.length} rama(s) con commits nuevos: ${names(upd)}`,
    removed.length && `· ${removed.length} rama(s) eliminada(s): ${names(removed)}`,
    tags && `· ${tags} etiqueta(s) nueva(s)`,
    cur?.behind && `A ${cur.name} le faltan ${cur.behind} commit(s)`].filter(Boolean).join('\n');
}
function fetchTitle() {
  const t = tab(), b = $('[data-act="fetch"]');
  b.title = 'git fetch --all --prune' + (t?.fetchedAt ? `\nÚltimo fetch automático: ${fmtDate(t.fetchedAt)}${t.fetchError ? ' (falló)' : ''}` : '');
}
setInterval(() => { if (document.visibilityState === 'visible') autoFetch(tab()); }, 30e3);

function closeTab(i) {
  state.tabs.splice(i, 1);
  if (state.active >= state.tabs.length) state.active = state.tabs.length - 1;
  else if (i < state.active) state.active--;
  persist();
  activateTab(state.active);
}

function renderTabs() {
  const wrap = $('#tabs');
  wrap.innerHTML = '';
  state.tabs.forEach((t, i) => {
    const name = t.data?.name || t.path.split(/[\\/]/).pop();
    const br = t.data ? (t.data.branches.local.find(b => b.current)?.name || 'HEAD desacoplado') : '';
    const el = h(`<div class="tab ${i === state.active ? 'active' : ''}" title="${esc(t.path)}">
      <span class="tab-name">${esc(name)}</span><span class="tab-branch">${esc(br)}</span>
      <button class="tab-close" title="Cerrar (Ctrl+W)">✕</button></div>`);
    el.onclick = () => i !== state.active && activateTab(i);
    el.onauxclick = e => { if (e.button === 1) closeTab(i); };
    $('.tab-close', el).onclick = e => { e.stopPropagation(); closeTab(i); };
    wrap.appendChild(el);
  });
}

async function refresh(t = tab(), quiet = false) {
  if (!t) return;
  try {
    t.data = await window.api.snapshot(t.path, t.limit);
    t.path = t.data.path;
    t.error = null;
  } catch (e) {
    t.error = cleanErr(e);
    if (!quiet) toast(`No se pudo leer ${t.path}\n${t.error}`, 'err');
  }
  if (t !== tab()) return renderTabs();
  if (t.selected === WIP && !t.data?.status.total) t.selected = null;
  renderAll();
  loadPrs(t);
  loadJira(t);
  loadOpenspec(t);
  loadActions(t);
  // Si hay un diff abierto del directorio de trabajo, se recarga para reflejar los cambios.
  if (t.diff && ['staged', 'unstaged', 'untracked'].includes(t.diff.mode)) {
    const still = [...(t.data?.status.staged || []), ...(t.data?.status.unstaged || [])].some(f => f.path === t.diff.file);
    if (still) openDiff(t.diff); else closeDiff();
  }
}

function renderAll() {
  renderTabs();
  const t = tab();
  $('#empty').classList.toggle('hidden', !!t);
  $$('#toolbar .tb-btn').forEach(b => { b.disabled = !t?.data && b.dataset.act !== 'ai'; });
  renderToolbar();
  renderBanner();
  renderSidebar();
  renderGraph();
  renderDetail();
  renderDiffView();
}

function renderToolbar() {
  const t = tab();
  $('#tb-repo-name').textContent = t?.data?.name || (t ? t.path.split(/[\\/]/).pop() : '—');
  const cur = t?.data?.branches.local.find(b => b.current);
  $('#tb-branch-name').textContent = t?.data ? (cur?.name || `HEAD ${short(t.data.head)}`) : '—';
  renderTbJira(cur);
  const push = $('[data-act="push"] small');
  push.textContent = cur && (cur.ahead || !cur.onRemote) ? `Push${cur.ahead ? ' ↑' + cur.ahead : ''}` : 'Push';
  const pull = $('[data-act="pull"] small');
  pull.textContent = cur?.behind ? `Pull ↓${cur.behind}` : 'Pull';
}

function renderBanner() {
  const b = $('#banner'), s = tab()?.data?.status;
  if (!s || (!s.merging && !s.rebasing && !s.picking)) { b.classList.add('hidden'); return; }
  const kind = s.picking ? 'cherryPick' : s.merging ? 'merge' : 'rebase';
  b.innerHTML = `<b>${{ merge: 'Merge', rebase: 'Rebase', cherryPick: 'Cherry-pick' }[kind]} en curso.</b><span class="grow">${s.conflicts.length
    ? `${s.conflicts.length} archivo(s) con conflictos: resuélvelos, prepáralos y continúa.` : 'Sin conflictos pendientes: ya puedes continuar.'}</span>
    <button data-b="continue">Continuar</button><button data-b="abort">Abortar</button>`;
  $('[data-b="continue"]', b).onclick = () => run(kind + 'Continue', {}, `${kind} continuado`);
  $('[data-b="abort"]', b).onclick = () => run(kind + 'Abort', {}, `${kind} abortado`);
  b.classList.remove('hidden');
}

// ======================================================================
// Barra lateral: árbol de ramas por carpetas
// ======================================================================
function buildTree(items, nameOf) {
  const root = { dirs: new Map(), leaves: [] };
  for (const it of items) {
    const parts = nameOf(it).split('/');
    let node = root;
    for (const p of parts.slice(0, -1)) {
      if (!node.dirs.has(p)) node.dirs.set(p, { dirs: new Map(), leaves: [] });
      node = node.dirs.get(p);
    }
    node.leaves.push({ it, leaf: parts[parts.length - 1] });
  }
  return root;
}
function countTree(n) { let c = n.leaves.length; for (const d of n.dirs.values()) c += countTree(d); return c; }
function treeLeaves(n) { return [...n.leaves.map(l => l.it), ...[...n.dirs.values()].flatMap(treeLeaves)]; }

function renderTreeInto(box, node, key, depth, leafFn, onFolderCtx) {
  const t = tab();
  for (const [name, child] of [...node.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const k = `${key}/${name}`;
    const open = !!searchText || t.folders[k] !== false;
    const el = h(`<div class="item folder ${open ? 'open' : ''}" style="padding-left:${8 + depth * 14}px">
      <span class="tw">${icon('chevron', 11)}</span><span class="i-ico">${icon('folder', 14)}</span>
      <span class="i-name">${highlight(name)}</span><span class="i-meta">${countTree(child)}</span></div>`);
    el.onclick = () => { t.folders[k] = !open; persist(); renderSidebar(); };
    if (onFolderCtx) el.oncontextmenu = e => { e.preventDefault(); onFolderCtx(e, k.split('/').slice(1).join('/'), treeLeaves(child), depth); };
    box.appendChild(el);
    if (open) renderTreeInto(box, child, k, depth + 1, leafFn, onFolderCtx);
  }
  for (const { it, leaf } of node.leaves) box.appendChild(leafFn(it, leaf, depth));
}

function section(key, title, ico, count, fill, extraBtn = '') {
  const t = tab();
  const collapsed = !searchText && t.collapsed[key];
  const sec = h(`<div class="sec ${collapsed ? 'collapsed' : ''}">
    <div class="sec-head"><span class="caret">${icon('chevron', 11)}</span>${icon(ico, 15)}${esc(title)}${extraBtn}<span class="count">${count}</span></div>
    <div class="sec-items"></div></div>`);
  $('.sec-head', sec).onclick = e => {
    if (e.target.closest('.sec-btn')) return;
    t.collapsed[key] = !t.collapsed[key]; persist(); sec.classList.toggle('collapsed');
  };
  const box = $('.sec-items', sec);
  fill(box);
  if (!box.children.length) box.appendChild(h(`<div class="side-empty">${searchText ? 'Sin coincidencias' : 'Nada por aquí'}</div>`));
  return sec;
}

function sideItem({ ico, name, sub, meta, hideMetaOnHover = true, acts, current, title, depth = 0, ref, onClick, onDbl, onCtx }) {
  const el = h(`<div class="item ${current ? 'current' : ''}" title="${esc(title || name)}" style="padding-left:${8 + depth * 14}px">
    <span class="tw"></span><span class="i-ico">${ico}</span>
    <span class="i-name">${highlight(name)}${sub ? ` <span class="i-sub">${esc(sub)}</span>` : ''}</span>
    <span class="i-meta ${hideMetaOnHover ? 'hide-hover' : ''}">${meta || ''}</span><span class="i-acts"></span></div>`);
  for (const [label, fn, tip] of acts || []) {
    const b = h(`<button title="${esc(tip || label)}">${esc(label)}</button>`);
    b.onclick = e => { e.stopPropagation(); fn(); };
    $('.i-acts', el).appendChild(b);
  }
  if (ref) makeDraggable(el, ref);
  if (onClick) el.onclick = onClick;
  if (onDbl) el.ondblclick = onDbl;
  if (onCtx) el.oncontextmenu = e => { e.preventDefault(); onCtx(e); };
  return el;
}

function remoteMeta(b) {
  let m = '';
  if (b.ahead || b.behind) m += `<span class="ab">${b.ahead ? '↑' + b.ahead : ''}${b.behind ? ' ↓' + b.behind : ''}</span>`;
  if (b.upstreamGone) m += '<span class="gone" title="El upstream se borró del origen">✕ origen</span>';
  else if (b.onRemote) m += `<span class="on" title="Existe en el origen (${esc(b.remoteRef)})">${icon('cloud', 14)}</span>`;
  else m += '<span class="off" title="Solo existe en local: no está en el origen">local</span>';
  return m;
}

function renderSidebar() {
  const box = $('#side-lists');
  box.innerHTML = '';
  const t = tab();
  const fi = $('#filter-info');
  if (!t?.data) { fi.classList.add('hidden'); return; }
  const d = t.data;
  const match = (...s) => !searchText || s.some(x => String(x || '').toLowerCase().includes(searchText));

  const locals = d.branches.local.filter(b => match(b.name));
  const remotes = d.branches.remote.filter(r => match(r.name));
  const total = d.branches.local.length + d.branches.remote.length;
  fi.classList.toggle('hidden', !searchText);
  $('#filter-count').textContent = `${locals.length + remotes.length}/${total}`;

  // LOCAL
  box.appendChild(section('local', 'Local', 'laptop', locals.length, el => {
    const cur = locals.find(b => b.current);
    const leaf = (b, leafName, depth) => sideItem({
      ico: b.current ? icon('check', 14) : icon('branch', 14), name: leafName, current: b.current, depth, meta: prBadge(b.name) + remoteMeta(b),
      ref: `L:${b.name}`,
      title: `${b.name}${b.upstream ? '\nupstream: ' + b.upstream : '\nsin upstream'}\nDoble clic: cambiar a esta rama · Arrastra sobre otra rama para merge / PR`,
      acts: [
        ...(!b.current ? [['Checkout', () => checkout(b.name)]] : []),
        ...(!b.onRemote || b.upstreamGone ? [['Push', () => run('pushBranch', { name: b.name }, `${b.name} subida al origen`), 'Publicar la rama en el origen']] : []),
      ],
      onClick: () => selectCommit(b.hash, true),
      onDbl: () => !b.current && checkout(b.name),
      onCtx: e => branchMenu(e, `L:${b.name}`),
    });
    // La rama actual siempre arriba; el resto en árbol de carpetas.
    if (cur) el.appendChild(leaf(cur, cur.name, 0));
    renderTreeInto(el, buildTree(locals.filter(b => !b.current), b => b.name), 'L', 0, leaf,
      (e, folder, list) => branchFolderMenu(e, 'local', folder, list));
  }, `<button class="sec-btn" data-new-branch title="Nueva rama">${icon('plus', 14)}</button>`));

  // REMOTE
  box.appendChild(section('remote', 'Remoto', 'cloud', remotes.length, el => {
    if (!d.remotes.length) {
      const pub = h(`<div class="side-empty">Sin remotos. <a class="link">Publicar en GitHub…</a></div>`);
      $('a', pub).onclick = () => publishRepoDialog(tab().path, tab().data.name);
      el.appendChild(pub);
    }
    const byRemote = new Map();
    for (const r of remotes) { if (!byRemote.has(r.remote)) byRemote.set(r.remote, []); byRemote.get(r.remote).push(r); }
    for (const [rem, list] of byRemote) {
      const tree = { dirs: new Map([[rem, buildTree(list, r => r.branch)]]), leaves: [] };
      renderTreeInto(el, tree, 'R', 0, (r, leafName, depth) => sideItem({
        ico: icon('branch', 14), name: leafName, depth, ref: `R:${r.name}`,
        meta: r.hasLocal ? '' : '<span class="ab" title="No hay rama local con este nombre">sin local</span>',
        title: `${r.name}\nDoble clic: ir a la rama local (la crea o la actualiza con el remoto) · Arrastra para merge / PR`,
        acts: [[d.branches.local.some(b => b.current && b.name === r.branch) ? 'Actualizar' : 'Checkout', () => checkoutRemote(r)]],
        onClick: () => selectCommit(r.hash, true),
        onDbl: () => checkoutRemote(r),
        onCtx: e => branchMenu(e, `R:${r.name}`),
      }), (e, folder, list, depth) => branchFolderMenu(e, 'remote', folder, list, depth));
    }
  }));

  // PULL REQUESTS (de la integración del perfil activo)
  box.appendChild(prSection());

  // JIRA (tareas sin asignar / mías)
  box.appendChild(jiraSection());

  // GITHUB ACTIONS (ejecuciones recientes y lanzar workflows)
  const gha = actionsSection();
  if (gha) box.appendChild(gha);

  // OPENSPEC (cambios abiertos del repositorio)
  const os = ospecSection();
  if (os) box.appendChild(os);

  // WORKTREES
  const wts = d.worktrees.filter(w => match(w.path, w.branch));
  box.appendChild(section('worktrees', 'Worktrees', 'worktree', wts.length, el => {
    wts.forEach((w, i) => {
      const isThis = w.path.toLowerCase() === d.path.toLowerCase();
      el.appendChild(sideItem({
        ico: icon('worktree', 14), name: w.path.split(/[\\/]/).pop(), sub: w.branch || (w.detached ? 'desacoplado' : w.bare ? 'bare' : ''),
        current: isThis,
        meta: `${i === 0 ? '<span class="ab">principal</span>' : ''}${w.locked ? '<span class="ab">🔒</span>' : ''}${w.prunable ? '<span class="gone">huérfano</span>' : ''}`,
        title: `${w.path}\nClic: abrirlo en una pestaña`,
        acts: [
          ['Abrir', () => openRepo(w.path), 'Abrir en una pestaña nueva'],
          ['Carpeta', () => window.api.openPath(w.path), 'Abrir en el explorador'],
          ...(i > 0 && !isThis ? [['✕', () => removeWorktree(w), 'Eliminar worktree']] : []),
        ],
        onClick: () => (isThis ? w.hash && selectCommit(w.hash, true) : openRepo(w.path)),
      }));
    });
  }, `<button class="sec-btn" data-new-wt title="Nuevo worktree">${icon('plus', 14)}</button>`));

  // STASHES
  const sts = d.stashes.filter(s => match(s.message, s.ref));
  box.appendChild(section('stashes', 'Stashes', 'stash', sts.length, el => {
    sts.forEach(s => el.appendChild(sideItem({
      ico: icon('stash', 14), name: s.message.replace(/^(WIP on|On) /, ''), sub: s.ref.replace('stash@', ''),
      title: `${s.ref}\n${s.message}\n${fmtDate(s.date)}${t.hiddenStashes.has(s.hash) ? '\nOculto en el árbol' : ''}`,
      meta: t.hiddenStashes.has(s.hash) ? `<span class="off" title="Oculto en el árbol">${icon('eye', 13)}</span>` : '',
      onCtx: e => stashMenu(e, s),
      acts: [
        ['Apply', () => run('stashApply', { ref: s.ref }, `${s.ref} aplicado`)],
        ['Pop', () => run('stashPop', { ref: s.ref }, `${s.ref} aplicado y eliminado`)],
        ['✕', () => confirmDialog(`¿Eliminar ${s.ref}?`, s.message, 'Eliminar').then(ok => ok && run('stashDrop', { ref: s.ref }, `${s.ref} eliminado`)), 'Eliminar stash'],
      ],
      onClick: () => selectCommit(s.hash, true),
    })));
  }));

  // TAGS
  const tags = d.tags.filter(tg => match(tg.name));
  box.appendChild(section('tags', 'Etiquetas', 'tag', tags.length, el => {
    tags.forEach(tg => el.appendChild(sideItem({ ico: icon('tag', 14), name: tg.name, onClick: () => selectCommit(tg.hash, true) })));
  }));

  const nb = $('[data-new-branch]', box); if (nb) nb.onclick = () => newBranch();
  const nw = $('[data-new-wt]', box); if (nw) nw.onclick = () => newWorktree();
}

// ======================================================================
// Árbol de commits
// ======================================================================
function graphList(d) {
  const commits = d.commits.slice();
  // Stashes como nodos del árbol, colgando del commit en el que se hicieron.
  const hidden = tab()?.hiddenStashes || new Set();
  for (const s of d.stashes) {
    if (hidden.has(s.hash)) continue;
    let pos = commits.findIndex(c => c.hash === s.parent);
    if (pos < 0) continue;
    const byDate = commits.findIndex(c => !c.stash && c.cdate <= s.date);
    if (byDate >= 0 && byDate < pos) pos = byDate;
    commits.splice(pos, 0, {
      hash: s.hash, parents: [s.parent], subject: s.message, author: s.author, email: s.email,
      date: s.date, cdate: s.date, refs: [], stash: s,
    });
  }
  if (d.status.total && d.head) {
    commits.unshift({ hash: WIP, parents: [d.head], subject: '// WIP', refs: [], wip: true, author: '', email: '', date: Date.now() });
  }
  return applyAuthorFilter(commits, tab());
}

// ---------- Filtro por autor ----------
const authorKey = c => (c.author || '').trim().toLowerCase();
// Deja solo los commits de los autores elegidos y une cada uno con su antecesor visible más cercano,
// para que el árbol siga conectado (como git log --author con el historial simplificado).
function applyAuthorFilter(commits, t) {
  const f = t?.authorFilter;
  if (!f?.size) return commits;
  const keep = c => c.wip || f.has(authorKey(c));
  const idx = new Map(commits.map(c => [c.hash, c]));
  const near = new Map();
  // --date-order: los padres siempre van después de sus hijos, así que se recorre de abajo arriba.
  for (let i = commits.length - 1; i >= 0; i--) {
    const c = commits[i];
    if (keep(c)) { near.set(c.hash, [c.hash]); continue; }
    const s = new Set();
    for (const p of c.parents) for (const a of near.get(p) || []) s.add(a);
    near.set(c.hash, [...s].slice(0, 6));
  }
  return commits.filter(keep).map(c => {
    const ps = new Set();
    for (const p of c.parents) for (const a of idx.has(p) ? near.get(p) || [] : [p]) ps.add(a);
    return { ...c, parents: [...ps] };
  });
}

function setAuthorFilter(t, keys) {
  t.authorFilter = new Set(keys);
  renderGraph();
  if (t.selected && t.selected !== WIP && !$(`.commit-row[data-hash="${t.selected}"]`)) { t.selected = null; renderDetail(); }
}

function renderAuthorFilterBar() {
  const t = tab(), bar = $('#graph-filter'), f = t?.authorFilter;
  $('#af-head')?.classList.toggle('on', !!f?.size);
  if (!bar) return;
  if (!f?.size || !t.data) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  const names = new Map();
  for (const c of t.data.commits) { const k = authorKey(c); if (f.has(k) && !names.has(k)) names.set(k, c.author); }
  const n = t.data.commits.filter(c => f.has(authorKey(c))).length;
  bar.innerHTML = `<span class="af-lbl">Autor:</span>${[...f].map(k => `<span class="af-chip" data-k="${esc(k)}">${esc(names.get(k) || k)}<button title="Quitar">${icon('close', 11)}</button></span>`).join('')}
    <button class="af-edit">Cambiar…</button><span class="grow"></span>
    <span class="af-n">${n} de ${t.data.commits.length} commits cargados</span><button class="af-clear">Quitar filtro</button>`;
  $$('.af-chip button', bar).forEach(b => b.onclick = () => { const s = new Set(f); s.delete(b.parentElement.dataset.k); setAuthorFilter(t, s); });
  $('.af-edit', bar).onclick = e => authorPicker(e.currentTarget);
  $('.af-clear', bar).onclick = () => setAuthorFilter(t, []);
}

function closeAuthorPicker() { $('.af-pop')?.remove(); }
function authorPicker(anchor) {
  const t = tab();
  if (!t?.data) return;
  if ($('.af-pop')) return closeAuthorPicker();
  const counts = new Map();
  for (const c of t.data.commits) {
    const k = authorKey(c);
    if (!k) continue;
    const a = counts.get(k) || { k, name: c.author, email: c.email, n: 0 };
    a.n++; counts.set(k, a);
  }
  const me = (profile()?.authorName || globalIdentity.name || '').trim().toLowerCase();
  const list = [...counts.values()].sort((a, b) => (b.k === me) - (a.k === me) || b.n - a.n || a.name.localeCompare(b.name));
  const sel = new Set(t.authorFilter || []);
  const pop = h(`<div class="af-pop"><input class="af-q" placeholder="Buscar autor…" spellcheck="false">
    <div class="af-list"></div>
    <div class="af-foot"><span class="af-hint">Ctrl+clic: elegir varios</span><span class="grow"></span><button class="secondary af-none">Todos</button></div></div>`);
  const box = $('.af-list', pop), q = $('.af-q', pop);
  const draw = () => {
    const term = q.value.trim().toLowerCase();
    box.innerHTML = '';
    for (const a of list) {
      if (term && !a.k.includes(term) && !(a.email || '').toLowerCase().includes(term)) continue;
      const it = h(`<div class="af-it ${sel.has(a.k) ? 'on' : ''}" title="${esc(a.email || '')}"><span class="af-ck">${sel.has(a.k) ? icon('check', 12) : ''}</span>
        <span class="af-name">${esc(a.name)}${a.k === me ? ' <i>(tú)</i>' : ''}</span><span class="af-cnt">${a.n}</span></div>`);
      it.onclick = e => {
        if (e.ctrlKey || e.metaKey) { sel.has(a.k) ? sel.delete(a.k) : sel.add(a.k); draw(); setAuthorFilter(t, sel); return; }
        setAuthorFilter(t, sel.has(a.k) && sel.size === 1 ? [] : [a.k]);
        closeAuthorPicker();
      };
      box.appendChild(it);
    }
    if (!box.children.length) box.innerHTML = '<div class="af-empty">Ningún autor coincide</div>';
  };
  q.oninput = draw;
  q.onkeydown = e => {
    if (e.key === 'Escape') closeAuthorPicker();
    if (e.key === 'Enter') $('.af-it', box)?.click();
  };
  $('.af-none', pop).onclick = () => { setAuthorFilter(t, []); closeAuthorPicker(); };
  draw();
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.top = Math.min(r.bottom + 4, innerHeight - pop.offsetHeight - 8) + 'px';
  pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
  q.focus();
}

function refsFor(c, d) {
  const res = [];
  let headTarget = null;
  for (const r of c.refs) if (r.startsWith('HEAD -> ')) headTarget = r.slice(8);
  for (let r of c.refs) {
    if (r.startsWith('HEAD -> ')) r = r.slice(8);
    if (r.startsWith('tag: ')) { res.push({ kind: 'tag', name: r.slice(5) }); continue; }
    if (r === 'HEAD') { res.push({ kind: 'head', name: 'HEAD' }); continue; }
    if (r.endsWith('/HEAD')) continue;
    const b = d._local.get(r);
    if (b) { res.push({ kind: 'local', name: r, b, current: r === headTarget, remoteHere: !!b.remoteRef && b.remoteHash === c.hash }); continue; }
    const rem = d._remote.get(r);
    if (rem) {
      const lb = d._local.get(rem.branch);
      if (lb && lb.remoteRef === r && lb.hash === c.hash) continue; // ya lo indica el icono de nube de la rama local
      res.push({ kind: 'remote', name: r, rem });
    }
  }
  const order = { local: 1, remote: 2, head: 3, tag: 4 };
  return res.sort((a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0) || order[a.kind] - order[b.kind]);
}

function pillHtml(r) {
  if (r.kind === 'tag') return `<span class="pill tag" title="Etiqueta ${esc(r.name)}">${icon('tag', 12)}<span class="pn">${esc(r.name)}</span></span>`;
  if (r.kind === 'head') return '<span class="pill head-only" title="HEAD desacoplado">HEAD</span>';
  if (r.kind === 'remote') {
    return `<span class="pill remote" draggable="true" data-ref="R:${esc(r.name)}" title="Rama remota ${esc(r.name)}\nArrastra sobre otra rama para merge / pull request">${icon('cloud', 13)}<span class="pn">${esc(r.name)}</span>${prBadge(r.rem.branch)}</span>`;
  }
  const b = r.b;
  let flag, tip;
  if (b.upstreamGone) { flag = `<span class="flag-local">${icon('cloudOff', 13)}</span>`; tip = 'su upstream se borró del origen'; }
  else if (!b.onRemote) { flag = `<span class="flag-local">${icon('cloudOff', 13)}</span>`; tip = 'solo existe en local (no está en el origen)'; }
  else if (r.remoteHere) { flag = `<span class="flag-on">${icon('cloud', 13)}</span>`; tip = `sincronizada con ${b.remoteRef}`; }
  else {
    flag = `<span class="ab">${b.ahead ? '↑' + b.ahead : ''}${b.behind ? '↓' + b.behind : ''}</span><span class="flag-on" style="opacity:.6">${icon('cloud', 13)}</span>`;
    tip = `existe en el origen (${b.remoteRef}) en otro commit`;
  }
  return `<span class="pill ${r.current ? 'current' : ''}" draggable="true" data-ref="L:${esc(r.name)}"
    title="${esc(r.name)}${r.current ? ' (rama actual)' : ''}\n${esc(tip)}\nDoble clic: checkout · Arrastra sobre otra rama: merge / pull request">${r.current ? icon('check', 12) : ''}<span class="pn">${esc(r.name)}</span>${icon('laptop', 13)}${flag}${prBadge(r.name)}</span>`;
}

function renderGraph() {
  const body = $('#graph-body');
  body.innerHTML = '';
  const t = tab();
  if (!t?.data) return;
  const d = t.data;
  d._local = new Map(d.branches.local.map(b => [b.name, b]));
  d._remote = new Map(d.branches.remote.map(r => [r.name, r]));
  const commits = graphList(d);
  t._list = commits;
  renderAuthorFilterBar();
  const { rows, maxLanes } = layoutGraph(commits);
  const graphW = Math.min(MAX_GRAPH_W, Math.max(70, GRAPH_PAD * 2 + (maxLanes - 1) * LANE_W + 6));
  document.documentElement.style.setProperty('--graph-w', graphW + 'px');
  document.documentElement.style.setProperty('--refs-w', REFS_W + 'px');
  const x = k => REFS_W + GRAPH_PAD + k * LANE_W;
  const y = r => r * ROW_H + ROW_H / 2;
  const totalH = commits.length * ROW_H + (d.commits.length >= d.limit ? 50 : 0);
  body.style.height = totalH + 'px';
  const maxX = REFS_W + graphW;

  let paths = '';
  const frag = document.createDocumentFragment();
  rows.forEach((row, r) => {
    const c = commits[r];
    for (const s of row.segs) {
      const x1 = x(s.from), y1 = y(r), x2 = x(s.to), y2 = s.end ? y(r) + ROW_H / 2 : y(r + 1);
      if (x1 > maxX || x2 > maxX) continue;
      const dash = c.wip || c.stash ? ' stroke-dasharray="3 3"' : '';
      const p = x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${y1 + ROW_H * 0.8} ${x2} ${y2 - ROW_H * 0.8} ${x2} ${y2}`;
      paths += `<path d="${p}" stroke="${s.color}" stroke-width="2" fill="none"${dash}/>`;
    }
    const refs = c.wip || c.stash ? [] : refsFor(c, d);
    if (refs.length && x(row.lane) <= maxX) paths += `<path d="M8 ${y(r)}H${x(row.lane)}" stroke="${row.color}" stroke-width="1.5" opacity=".8"/>`;

    let bt = '';
    if (refs.length) {
      bt = `<div class="bt">${pillHtml(refs[0])}${refs.length > 1 ? `<span class="more">+${refs.length - 1}</span>` : ''}
        ${refs.length > 1 ? `<div class="bt-pop">${refs.map(pillHtml).join('')}</div>` : ''}</div>`;
    }
    const isHead = c.hash === d.head;
    const subject = c.wip ? `// WIP · ${d.status.total} cambio${d.status.total > 1 ? 's' : ''}` : c.subject;
    const el = h(`<div class="row commit-row ${isHead ? 'head' : ''} ${c.wip ? 'wip' : ''} ${c.stash ? 'stash-row' : ''} ${t.selected === c.hash ? 'selected' : ''}"
      style="top:${r * ROW_H}px;--lane:${row.color}" data-hash="${c.hash}">
      <div class="c-refs">${bt}</div><div class="c-graph"></div>
      <div class="c-msg"><span class="subject">${esc(subject)}</span></div>
      <div class="c-author">${esc(c.author)}</div>
      <div class="c-date" title="${c.wip ? '' : relDate(c.date)}">${c.wip ? '' : fmtDate(c.date)}</div>
      <div class="c-hash">${c.wip ? '' : short(c.hash)}</div></div>`);
    frag.appendChild(el);

    const lx = x(row.lane);
    if (lx <= maxX) {
      let node;
      if (c.wip) { node = h(`<div class="avatar wip-dot" style="--lane:${row.color}"></div>`); node.title = 'Cambios sin confirmar'; }
      else if (c.stash) { node = h(`<div class="avatar stash-dot" style="--lane:${row.color}">${icon('stash', 12)}</div>`); node.title = c.stash.ref; }
      else if (c.parents.length > 1) { node = h(`<div class="avatar merge" style="--lane:${row.color}"></div>`); node.title = `Merge · ${c.author}`; }
      else { node = avatarEl(c); node.style.setProperty('--lane', row.color); }
      node.style.left = lx + 'px';
      node.style.top = y(r) + 'px';
      node.dataset.hash = c.hash;
      frag.appendChild(node);
    }
  });

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.id = 'graph-svg';
  svg.setAttribute('width', maxX);
  svg.setAttribute('height', totalH);
  svg.innerHTML = paths;
  body.appendChild(svg);
  body.appendChild(frag);
  $$('.pill[data-ref]', body).forEach(p => makeDraggable(p, p.dataset.ref));
  $$('.bt .more', body).forEach(makeDropZone);
  $$('.bt', body).filter(b => $('.bt-pop', b)).forEach(openOnDrag);

  if (d.commits.length >= d.limit) {
    const more = h(`<div class="load-more" style="top:${commits.length * ROW_H}px"><button>Cargar más commits (mostrando ${d.limit})</button></div>`);
    $('button', more).onclick = () => { t.limit += 1500; refresh(t); };
    body.appendChild(more);
  }
}

let focusArea = 'graph';
function selectCommit(hash, scroll) {
  const t = tab();
  if (!t?.data) return;
  t.selected = hash;
  $$('.commit-row.selected').forEach(r => r.classList.remove('selected'));
  const row = $(`.commit-row[data-hash="${hash}"]`);
  if (row) {
    row.classList.add('selected');
    if (scroll) {
      if (t.diff) closeDiff();
      const sc = $('#graph-scroll');
      const top = parseInt(row.style.top, 10);
      if (top < sc.scrollTop || top > sc.scrollTop + sc.clientHeight - ROW_H) sc.scrollTop = top - sc.clientHeight / 3;
      row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
    }
  } else if (scroll && hash !== WIP) {
    toast(t.authorFilter?.size ? 'Ese commit está oculto por el filtro de autor.' : 'Ese commit no está entre los cargados. Usa "Cargar más commits" al final del árbol.');
  }
  renderDetail();
}

// ======================================================================
// Panel derecho: detalle del commit
// ======================================================================
function statusIcon(s) {
  const map = { M: ['pencil', 'Modificado'], A: ['plus', 'Añadido'], D: ['minus', 'Borrado'], R: ['chevron', 'Renombrado'], C: ['plus', 'Copiado'], U: ['close', 'Conflicto'], T: ['pencil', 'Tipo cambiado'] };
  const [ic, label] = map[s] || ['file', s];
  return `<span class="fs ${s}" title="${label}">${icon(ic, 13)}</span>`;
}

function dirFiles(n) { return [...n.files, ...[...n.dirs.values()].flatMap(dirFiles)]; }
function folderStage(dir, files, mode) {
  const paths = files.map(f => f.path);
  return mode === 'staged'
    ? run('unstage', { paths }, `${dir}/ quitada de preparados (${paths.length} archivo(s))`)
    : run('stage', { paths }, `${dir}/ preparada (${paths.length} archivo(s))`);
}
function folderMenu(e, dir, files, mode) {
  const nNew = files.filter(f => f.untracked).length;
  menu(e, [
    { head: `${dir}/ · ${files.length} archivo(s)` },
    [icon(mode === 'staged' ? 'minus' : 'plus', 14) + (mode === 'staged' ? 'Quitar la carpeta de preparados' : 'Preparar toda la carpeta'), () => folderStage(dir, files, mode)],
    [icon('close', 14) + 'Descartar los cambios de la carpeta…', async () => {
      const txt = `${files.length} archivo(s) en ${dir}/.\n\n`
        + (mode === 'staged' ? 'Se perderán los cambios preparados y sin preparar de estos archivos (vuelven a como están en HEAD).' : 'Se perderán los cambios sin preparar de estos archivos. Lo preparado se mantiene.')
        + (nNew ? `\n\n${nNew} archivo(s) nuevo(s) se enviarán a la papelera de reciclaje.` : '');
      if (await confirmDialog(`¿Descartar los cambios de ${dir}/?`, txt, 'Descartar')) {
        run('discardFiles', { files: files.map(f => ({ path: f.path, untracked: !!f.untracked })), staged: mode === 'staged' }, `Cambios de ${dir}/ descartados`);
      }
    }, 'danger'],
    '-',
    [icon('stash', 14) + 'Guardar la carpeta en stash', () => run('stashFile', { path: dir, message: `Stash de ${dir}/` }, `${dir}/ guardada en stash`)],
    [icon('eye', 14) + `Ignorar la carpeta (${dir}/)`, () => run('ignore', { pattern: dir + '/' }, '')],
    [icon('folder', 14) + 'Mostrar en la carpeta', () => window.api.action(tab().path, 'showInFolder', { path: files[0].path }).catch(() => {})],
    [icon('file', 14) + 'Copiar ruta', () => { navigator.clipboard.writeText(dir + '/'); toast('Ruta copiada'); }],
  ]);
}

function fileList(files, { mode, hash, act, base, head }) {
  const t = tab();
  const box = h('<div class="files"></div>');
  const isSel = f => t.diff && t.diff.file === f.path && t.diff.mode === (f.untracked ? 'untracked' : mode)
    && (mode !== 'commit' || t.diff.hash === hash) && (mode !== 'range' || (t.diff.base === base && t.diff.head === head));
  const fileRow = (f, depth, label, dir) => {
    const el = h(`<div class="f-row ${isSel(f) ? 'sel' : ''}" style="padding-left:${12 + depth * 14}px" title="${esc(f.from ? f.from + ' → ' + f.path : f.path)}">
      ${statusIcon(f.status)}<span class="fn">${esc(label)}${dir ? ` <span class="fdir">${esc(dir)}</span>` : ''}</span></div>`);
    if (act) {
      const b = h(`<button class="f-act">${esc(act.label)}</button>`);
      b.onclick = e => { e.stopPropagation(); act.fn(f); };
      el.appendChild(b);
    }
    el.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); fileMenu(e, f, { mode, hash, base, head }); };
    el.onclick = () => {
      if (f.status === 'U') { window.api.openPath(`${t.data.path}\\${f.path.replace(/\//g, '\\')}`); return; }
      openDiff({ mode: f.untracked ? 'untracked' : mode, hash, base, head, file: f.path, from: f.from, status: f.status });
    };
    return el;
  };
  if (t.fileView === 'path') {
    files.forEach(f => {
      const i = f.path.lastIndexOf('/');
      box.appendChild(fileRow(f, 0, f.path.slice(i + 1), i > 0 ? f.path.slice(0, i) : ''));
    });
    return box;
  }
  // Vista de árbol (carpetas compactadas)
  const root = { dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split('/');
    let n = root;
    for (const p of parts.slice(0, -1)) { if (!n.dirs.has(p)) n.dirs.set(p, { dirs: new Map(), files: [] }); n = n.dirs.get(p); }
    n.files.push(f);
  }
  const walk = (n, depth, prefix) => {
    for (let [name, child] of [...n.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      while (child.files.length === 0 && child.dirs.size === 1) { const [[n2, c2]] = child.dirs; name += '/' + n2; child = c2; }
      const key = `${mode}:${prefix}${name}`;
      const open = !t.closedDirs.has(key);
      const inDir = dirFiles(child);
      const el = h(`<div class="f-row dir ${open ? 'open' : ''}" style="padding-left:${12 + depth * 14}px" title="${esc(prefix + name)} · ${inDir.length} archivo(s)">
        <span class="tw">${icon('chevron', 11)}</span><span class="fn">${esc(name)} <span class="fdir">${inDir.length}</span></span></div>`);
      el.onclick = () => { if (open) t.closedDirs.add(key); else t.closedDirs.delete(key); renderDetail(); };
      // Carpeta en los cambios sin confirmar: preparar / quitar / descartar todo lo que contiene.
      if (act && ['unstaged', 'staged'].includes(mode) && !inDir.some(f => f.status === 'U')) {
        const b = h(`<button class="f-act">${mode === 'staged' ? 'Quitar' : 'Preparar'}</button>`);
        b.title = `${mode === 'staged' ? 'Quitar de preparados' : 'Preparar'} los ${inDir.length} archivo(s) de ${prefix + name}`;
        b.onclick = e => { e.stopPropagation(); folderStage(prefix + name, inDir, mode); };
        el.appendChild(b);
        el.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); folderMenu(e, prefix + name, inDir, mode); };
      }
      box.appendChild(el);
      if (open) walk(child, depth + 1, prefix + name + '/');
    }
    n.files.sort((a, b) => a.path.localeCompare(b.path)).forEach(f => box.appendChild(fileRow(f, depth, f.path.split('/').pop())));
  };
  walk(root, 0, '');
  return box;
}

function viewToggle() {
  const t = tab();
  const seg = h(`<div class="seg"><button data-v="path" class="${t.fileView === 'path' ? 'on' : ''}">${icon('list', 13)}Ruta</button>
    <button data-v="tree" class="${t.fileView === 'tree' ? 'on' : ''}">${icon('tree', 13)}Árbol</button></div>`);
  $$('button', seg).forEach(b => { b.onclick = () => { t.fileView = b.dataset.v; persist(); renderDetail(); }; });
  return seg;
}

async function renderDetail() {
  const t = tab(), panel = $('#detail');
  if (!t?.data || !t.selected) { panel.classList.add('hidden'); return; }
  panel.classList.remove('hidden');
  if (t.selected === WIP) return renderWip();
  if (String(t.selected).startsWith('PR:')) return renderPrDetail(Number(t.selected.slice(3)));
  const hash = t.selected;
  let c = t.showCache.get(hash);
  if (!c) {
    if (!panel.dataset.hash || panel.dataset.hash !== hash) panel.innerHTML = '<div class="dt-top"><span class="sha">Cargando…</span></div>';
    try {
      c = await window.api.action(t.path, 'show', { hash });
      t.showCache.set(hash, c);
    } catch (e) { toast(cleanErr(e), 'err'); return; }
    if (tab() !== t || t.selected !== hash) return;
  }
  panel.dataset.hash = hash;
  const scrollTop = $('.dt-scroll', panel)?.scrollTop || 0;
  const stash = t.data.stashes.find(s => s.hash === hash);
  let [title, ...rest] = c.body.split('\n');
  if (stash) title = stash.message; // el mensaje del stash puede haberse editado
  const counts = {};
  c.files.forEach(f => { counts[f.status] = (counts[f.status] || 0) + 1; });
  panel.innerHTML = '';
  const top = h(`<div class="dt-top"><span class="sha">${stash ? esc(stash.ref) : 'commit:'} <b class="sha-copy" title="Copiar SHA completo (${c.hash})">${short(c.hash)}</b></span><span class="grow"></span>
    <button class="ai-btn" data-explain title="Explicar este commit con IA">${icon('sparkle', 14)}Explicar commit</button>
    <button class="dt-x" title="Cerrar">${icon('close', 16)}</button></div>`);
  $('.sha-copy', top).onclick = () => { navigator.clipboard.writeText(c.hash); toast(`SHA copiado: ${c.hash}`, 'ok'); };
  $('.dt-x', top).onclick = () => { t.selected = null; closeDiff(); $$('.commit-row.selected').forEach(r => r.classList.remove('selected')); renderDetail(); };
  $('[data-explain]', top).onclick = e => explainCommit(hash, e.currentTarget);
  panel.appendChild(top);

  const sc = h('<div class="dt-scroll"></div>');
  sc.appendChild(h(`<div class="dt-msg"><div class="t">${esc(title)}</div>${rest.join('\n').trim() ? `<div class="b">${esc(rest.join('\n').trim())}</div>` : ''}</div>`));
  const jiraRow = h('<div class="jira-row" style="padding:0 12px"></div>');
  sc.appendChild(jiraRow);
  fillJira(jiraRow, [c.body]);
  if (t.explain[hash]) {
    const ex = typeof t.explain[hash] === 'string' ? { text: t.explain[hash] } : t.explain[hash];
    const by = ex.by ? `<span class="by" title="Generado ${ex.at ? fmtDate(ex.at) : ''}">${esc(ex.by)}</span>` : '';
    const jx = ex.jira?.length ? `<span class="by jx" title="La explicación usó estas tareas de Jira como contexto">+ Jira ${esc(ex.jira.join(', '))}</span>` : '';
    const box = h(`<div class="dt-ai"><div class="h">${icon('sparkle', 14)}Explicación (IA)${jx}${by}</div><div class="md">${markdown(ex.text)}</div></div>`);
    sc.appendChild(box);
  }
  const author = h(`<div class="dt-author"><div class="who"><div class="name">${esc(c.author)}</div>
    <div class="when">${fmtDate(c.date)} · ${relDate(c.date)}</div>${c.committer !== c.author ? `<div class="when">commit de ${esc(c.committer)}</div>` : ''}</div>
    <div class="parents">${c.parents.length > 1 ? 'padres' : 'padre'}${c.parents.map(p => `<a data-goto="${p}">${short(p)}</a>`).join('')}</div></div>`);
  author.prepend(avatarEl(c));
  $$('[data-goto]', author).forEach(a => { a.onclick = () => selectCommit(a.dataset.goto, true); });
  sc.appendChild(author);

  const names = { M: 'modificados', A: 'añadidos', D: 'borrados', R: 'renombrados', C: 'copiados', T: 'cambio de tipo' };
  const sum = h(`<div class="dt-sum">${Object.entries(counts).map(([k, n]) => `<span>${statusIcon(k)}${n} ${names[k] || k}</span>`).join('')}<span class="grow"></span></div>`);
  sum.appendChild(viewToggle());
  sc.appendChild(sum);
  if (c.stat) sc.appendChild(h(`<div style="padding:0 12px 6px;color:var(--text-3);font-size:12px">${esc(c.stat)}</div>`));
  sc.appendChild(fileList(c.files, { mode: 'commit', hash }));
  panel.appendChild(sc);
  sc.scrollTop = scrollTop;
}

// ======================================================================
// Panel derecho: directorio de trabajo (WIP) y commit
// ======================================================================
function renderWip() {
  const t = tab(), panel = $('#detail'), s = t.data.status;
  panel.dataset.hash = WIP;
  const prevScroll = $('.dt-scroll', panel)?.scrollTop || 0;
  const cur = t.data.branches.local.find(b => b.current);
  panel.innerHTML = '';
  const top = h(`<div class="dt-top"><span class="sha"><b>${s.total}</b> cambio${s.total === 1 ? '' : 's'} en el directorio de trabajo</span><span class="grow"></span>
    <button class="dt-x" title="Cerrar">${icon('close', 16)}</button></div>`);
  $('.dt-x', top).onclick = () => { t.selected = null; closeDiff(); renderGraph(); renderDetail(); };
  panel.appendChild(top);

  const sc = h('<div class="dt-scroll"></div>');
  if (cur?.jira) {
    const strip = h('<div class="wip-jira"><span>Trabajando en</span></div>');
    strip.appendChild(jiraChip(cur.jira));
    sc.appendChild(strip);
  }
  const sec = (title, files, btnLabel, btnFn, mode, act) => {
    const el = h(`<div class="wip-sec"><div class="wip-head">${esc(title)} (${files.length})<span class="grow"></span>${files.length && btnLabel ? `<button>${esc(btnLabel)}</button>` : ''}</div></div>`);
    const b = $('button', el); if (b) b.onclick = btnFn;
    if (files.length) el.appendChild(fileList(files, { mode, act }));
    sc.appendChild(el);
  };
  if (s.conflicts.length) sec('Conflictos', s.conflicts, null, null, 'unstaged', { label: 'Resuelto', fn: f => run('stage', { paths: [f.path] }, `${f.path} marcado como resuelto`) });
  sec('Sin preparar', s.unstaged, 'Preparar todo', () => run('stageAll', {}, 'Todo preparado'), 'unstaged', { label: 'Preparar', fn: f => run('stage', { paths: [f.path] }, `${f.path} preparado`) });
  sec('Preparados', s.staged, 'Quitar todo', () => run('unstageAll', {}, 'Nada preparado'), 'staged', { label: 'Quitar', fn: f => run('unstage', { paths: [f.path] }, `${f.path} quitado`) });
  const vt = h('<div style="display:flex;justify-content:flex-end;padding:8px 12px"></div>');
  vt.appendChild(viewToggle());
  sc.prepend(vt);
  panel.appendChild(sc);
  sc.scrollTop = prevScroll;

  const stageAll = !s.staged.length;
  const box = h(`<div class="commit-box">
    <div class="cb-head"><span>Commit</span><button class="ai-btn" data-ai title="Generar título y descripción con IA a partir de los cambios ${stageAll ? '(todos, no hay nada preparado)' : 'preparados'}">${icon('sparkle', 14)}Generar con IA</button></div>
    <div class="author">${icon('laptop', 13)}Autor: <b>${esc(profile()?.authorName || globalIdentity.name || 'config. de git')}</b> &lt;${esc(profile()?.authorEmail || globalIdentity.email || '—')}&gt; · perfil ${esc(profile()?.name || '')}</div>
    <input type="text" data-title placeholder="Título del commit" spellcheck="false" />
    <div class="cnt"></div>
    <textarea data-desc placeholder="Descripción (opcional)" spellcheck="false"></textarea>
    <button class="primary cb-btn" data-commit></button>
    <div class="ai-hint"><a class="ai-switch" title="Cambiar de IA">${icon('sparkle', 12)}${esc(aiLabel())} ${icon('caretDown', 11)}</a> · usa ${stageAll ? 'todos los cambios (no hay nada preparado)' : 'solo los ' + s.staged.length + ' archivo(s) preparados'}</div>
    <div class="ai-rules hidden" title="Reglas que sigue la IA al generar el mensaje (clic para verlas o añadir las tuyas)"></div></div>`);
  fillRulesHint($('.ai-rules', box), t);
  const ti = $('[data-title]', box), de = $('[data-desc]', box), cnt = $('.cnt', box), btn = $('[data-commit]', box);
  ti.value = t.draft.title; de.value = t.draft.description;
  const upd = () => {
    t.draft.title = ti.value; t.draft.description = de.value;
    cnt.textContent = `${ti.value.length}/72`; cnt.classList.toggle('over', ti.value.length > 72);
    btn.disabled = !ti.value.trim() || !!s.conflicts.length;
  };
  btn.textContent = stageAll ? `Preparar todo y hacer commit${cur ? ' en ' + cur.name : ''}` : `Commit de ${s.staged.length} archivo(s)${cur ? ' en ' + cur.name : ''}`;
  ti.oninput = upd; de.oninput = upd; upd();
  ti.onkeydown = e => { if (e.key === 'Enter' && e.ctrlKey) btn.click(); };
  de.onkeydown = ti.onkeydown;
  btn.onclick = async () => {
    if (btn.dataset.busy) return;
    btn.dataset.busy = '1'; btn.disabled = true;
    const args = { title: ti.value, description: de.value, stageAll };
    let ok;
    try {
      // Hooks de Husky.Net: si falta restaurar las herramientas de dotnet del repo, se ofrece hacerlo y reintentar.
      await window.api.action(t.path, 'commit', args);
      ok = true;
      toast('Commit creado', 'ok');
    } catch (e) {
      const msg = cleanErr(e);
      if (/dotnet tool restore/i.test(msg) && await confirmDialog('Falta restaurar las herramientas de .NET',
        'El hook de commit de este repositorio usa Husky.Net, una herramienta local de dotnet que aún no está restaurada en tu equipo.\n\n'
        + 'Git Árbol puede ejecutar "dotnet tool restore" en la carpeta del repositorio (solo descarga las herramientas declaradas en .config/dotnet-tools.json; no cambia archivos del proyecto) y reintentar el commit.',
        'Restaurar y reintentar')) {
        try {
          toast('Ejecutando dotnet tool restore…');
          await window.api.action(t.path, 'dotnetToolRestore', {});
          await window.api.action(t.path, 'commit', { ...args, stageAll: false });
          ok = true;
          toast('Herramientas restauradas y commit creado', 'ok');
        } catch (e2) { toast(cleanErr(e2), 'err'); }
      } else toast(msg, 'err');
    }
    delete btn.dataset.busy;
    await refresh(t);
    if (ok) { t.draft = { title: '', description: '' }; t.selected = null; closeDiff(); renderAll(); }
    else upd();
  };
  $('.ai-switch', box).onclick = e => aiMenu(e);
  $('[data-ai]', box).onclick = async e => {
    const b = e.currentTarget;
    b.disabled = true; b.classList.add('busy'); b.lastChild.textContent = 'Generando…';
    try {
      const ai = await ensureAi();
      const r = await window.api.action(t.path, 'aiCommitMessage', { ai, rules: aiRulesOf(t) });
      t.draft = { title: r.title, description: r.description };
      if (tab() === t && t.selected === WIP) { ti.value = r.title; de.value = r.description; upd(); }
      toast(`Generado a partir de ${r.scope}${r.rulesFrom?.length ? `\nSiguiendo: ${r.rulesFrom.join(', ')}` : ''}`, 'ok');
      if (r.ruleWarning) toast(r.ruleWarning, 'err');
    } catch (err) { toast(cleanErr(err), 'err'); }
    b.disabled = false; b.classList.remove('busy'); b.lastChild.textContent = 'Generar con IA';
  };
  panel.appendChild(box);
}

// ======================================================================
// Visor de diferencias
// ======================================================================
async function openDiff(spec) {
  const t = tab();
  const prev = t.diff;
  const same = prev && prev.file === spec.file && prev.mode === spec.mode && prev.hash === spec.hash && prev.head === spec.head;
  t.diff = { ...spec, loading: true, expanded: same ? prev.expanded : new Set(), cur: -1 };
  const myDiff = t.diff;
  if (!same) renderDiffView();
  $$('.f-row.sel').forEach(r => r.classList.remove('sel'));
  try {
    const r = await window.api.action(t.path, 'diffFile', { hash: spec.hash, file: spec.file, from: spec.from, mode: spec.mode, base: spec.base, head: spec.head });
    if (t.diff !== myDiff) return;
    Object.assign(myDiff, { text: r.text, binary: r.binary, loading: false });
  } catch (e) {
    if (t.diff !== myDiff) return;
    Object.assign(myDiff, { error: cleanErr(e), loading: false });
  }
  const keep = same ? $('#diff-scroll').scrollTop : 0;
  renderDiffView();
  $('#diff-scroll').scrollTop = keep;
  renderDetail();
}

function closeDiff() {
  const t = tab();
  if (!t?.diff) return;
  t.diff = null;
  renderDiffView();
  $$('.f-row.sel').forEach(r => r.classList.remove('sel'));
}

function renderDiffView() {
  const t = tab(), dv = $('#diff-view'), gv = $('#graph-view');
  const df = t?.diff;
  dv.classList.toggle('hidden', !df);
  gv.classList.toggle('hidden', !!df);
  if (!df) return;
  dv.classList.toggle('unified', settings.diffLayout === 'unified');
  $$('[data-dv]', dv).forEach(b => {
    const v = b.dataset.dv;
    b.classList.toggle('on', v === settings.diffLayout || (v === 'changes' && settings.diffOnly) || (v === 'full' && !settings.diffOnly));
  });
  $('#dv-path').textContent = df.from && df.from !== df.file ? `${df.from} → ${df.file}` : df.file;
  const c = df.hash && t.showCache.get(df.hash);
  const ctx = { commit: c ? `${short(df.hash)} · ${c.body.split('\n')[0]}` : short(df.hash), staged: 'Preparado (índice)', unstaged: 'Sin preparar', untracked: 'Archivo nuevo sin seguimiento', range: `Pull request · ${df.base}...${df.head}` }[df.mode];
  $('#dv-ctx').textContent = ctx || '';
  const parentLbl = c ? (c.parents[0] ? short(c.parents[0]) : '(vacío)') : `${short(df.hash)}^`;
  const before = { commit: df.status === 'A' ? '(no existía)' : parentLbl, staged: 'HEAD', unstaged: 'índice', untracked: '(no existía)', range: `${df.base} (punto en común)` }[df.mode];
  const after = { commit: df.status === 'D' ? `${short(df.hash)} (eliminado)` : short(df.hash), staged: 'índice', unstaged: 'directorio de trabajo', untracked: 'directorio de trabajo', range: df.head }[df.mode];
  $('#dv-before').textContent = before; $('#dv-after').textContent = after;
  const el = $('#diff-scroll'), ov = $('#diff-overview');
  ov.innerHTML = '';
  if (df.loading) { el.innerHTML = '<div class="diff-msg">Cargando diferencias…</div>'; $('#dv-stats').innerHTML = ''; return; }
  if (df.error) { el.innerHTML = `<div class="diff-msg">${esc(df.error)}</div>`; return; }
  const res = renderDiff(el, {
    text: df.text, binary: df.binary, path: df.file, layout: settings.diffLayout, onlyChanges: settings.diffOnly, expanded: df.expanded,
    onFold: id => { df.expanded.add(id); const s = el.scrollTop; renderDiffView(); el.scrollTop = s; },
  });
  $('#dv-stats').innerHTML = res.adds !== undefined ? `<span class="a">+${res.adds}</span> <span class="d">−${res.dels}</span>` : '';
  // Mapa de cambios a la derecha
  requestAnimationFrame(() => {
    const table = $('table.diff', el);
    if (!table) return;
    const H = table.offsetHeight || 1;
    for (const tr of $$('tr[data-blk]', table)) {
      let end = tr, add = false, del = false;
      for (let n = tr; n && (n === tr || !n.dataset.blk) && !n.classList.contains('fold') && $('td.add, td.del', n); n = n.nextElementSibling) {
        end = n; add ||= !!$('td.add', n); del ||= !!$('td.del', n);
      }
      const topPct = tr.offsetTop / H * 100, hPct = (end.offsetTop + end.offsetHeight - tr.offsetTop) / H * 100;
      ov.appendChild(h(`<div class="mk ${add && del ? 'm' : add ? 'a' : 'd'}" style="top:${topPct}%;height:${hPct}%"></div>`));
    }
  });
  if (df.cur < 0 && !settings.diffOnly) setTimeout(() => jumpChange(1, true), 0);
}

function jumpChange(dir, first = false) {
  const t = tab(), df = t?.diff;
  if (!df) return;
  const blocks = $$('#diff-scroll tr[data-blk]');
  if (!blocks.length) return;
  df.cur = first ? 0 : Math.max(0, Math.min(blocks.length - 1, df.cur + dir));
  $$('#diff-scroll tr.cur').forEach(r => r.classList.remove('cur'));
  const tr = blocks[df.cur];
  tr.classList.add('cur');
  const sc = $('#diff-scroll');
  sc.scrollTop = Math.max(0, tr.offsetTop - sc.clientHeight / 3);
}

// ======================================================================
// Acciones git
// ======================================================================
async function run(name, args, okMsg, btn) {
  const t = tab();
  if (!t?.data) return false;
  btn?.classList.add('busy');
  $$('#toolbar .tb-btn').forEach(b => { b.disabled = true; });
  let ok = true, rejected = false;
  t.busy = true;
  // Si hay un fetch automático en marcha, se le deja terminar para no chocar con él (como mucho 15 s).
  if (t.fetching) await Promise.race([t.fetching, new Promise(r => setTimeout(r, 15000))]);
  try {
    const out = await window.api.action(t.path, name, args);
    const txt = typeof out === 'string' ? out.trim() : '';
    toast(okMsg ? okMsg + (txt && txt.length < 500 ? '\n' + txt : '') : (txt || 'Hecho'), 'ok');
  } catch (e) {
    ok = false;
    rejected = PUSH_REJECTED.test(cleanErr(e)) && ['push', 'pushBranch', 'rebaseAndPush'].includes(name);
    if (!rejected) toast(cleanErr(e), 'err');
  } finally {
    btn?.classList.remove('busy');
    await refresh(t);
    t.busy = false;
  }
  if (rejected) await pushRejectedDlg(t, name === 'push' ? undefined : args.name || args.branch, name === 'pushBranch' || !!args.named);
  return ok;
}

// ---------- Push rechazado porque el remoto tiene commits que faltan en local ----------
const PUSH_REJECTED = /! \[rejected\].*\((fetch first|non-fast-forward)\)/;
async function pushRejectedDlg(t, branch, named) {
  let d;
  try {
    d = await window.api.action(t.path, 'pushDivergence', { name: named ? branch : undefined });
  } catch (e) { return toast('El remoto rechazó el push porque tiene commits que no tienes en local, y no se pudieron consultar.\n' + cleanErr(e), 'err'); }
  await refresh(t); // el árbol muestra ya los commits recién traídos
  if (t !== tab()) return;
  const n = d.incoming.length;
  if (!n) return toast(`${d.branch} ya está al día con ${d.remote}. Vuelve a pulsar Push.`);
  const can = d.current && !d.rewritten;
  const rows = d.incoming.slice(0, 30).map(c => `<div class="pr-row"><code>${esc(short(c.hash))}</code><span class="pr-s" title="${esc(c.subject)}">${esc(c.subject)}</span><span class="pr-a">${esc(c.author)} · ${esc(relDate(c.date))}</span></div>`).join('');
  const dlg = h(`<div class="dialog pushrej"><h3>${icon('push', 16)} El remoto tiene commits que no tienes</h3>
    <p>No es un problema de permisos. <b>${esc(d.remote)}/${esc(d.branch)}</b> tiene ${n === 1 ? '1 commit que falta' : `${n} commits que faltan`} en tu rama, y por eso se rechazó el push:</p>
    <div class="pr-list">${rows}${n > 30 ? `<div class="pr-row">… y ${n - 30} más</div>` : ''}</div>
    <p>${d.rewritten ? 'Alguno de esos commits ya estuvo en tu rama: parece que la reescribiste (amend, rebase o reset) después de subirla. Un rebase podría duplicar cambios, así que revísalo en el árbol antes de seguir.'
    : d.current ? `Git Árbol puede poner ${d.outgoing.length === 1 ? 'tu commit' : `tus ${d.outgoing.length} commits`} encima y volver a subir. No se pierde nada del remoto, y si hay conflictos se detiene para que los resuelvas.`
      : `Para integrarlos, cambia primero a ${esc(d.branch)} y pulsa Push.`}</p>
    <div class="actions"><button class="secondary" data-no>${can ? 'Cancelar' : 'Cerrar'}</button>${can ? `<button class="primary" data-yes>Pull con rebase y volver a subir</button>` : ''}</div></div>`);
  const close = openModal(dlg);
  $('[data-no]', dlg).onclick = () => close();
  if (can) {
    $('[data-yes]', dlg).onclick = () => {
      close();
      if (t !== tab()) return;
      run('rebaseAndPush', { branch: d.branch, named: !!named }, `${d.branch} actualizada y subida a ${d.remote}`, $('[data-act="push"]'));
    };
  }
}

const checkout = name => run('checkout', { branch: name }, `Cambiado a ${name}`);

function checkoutRemote(r) {
  const d = tab().data;
  const local = d.branches.local.find(b => b.name === r.branch);
  // Ya existe la local: se cambia a ella y se pone al día con la del remoto.
  if (local) return run('goToRemoteBranch', { name: r.branch, remoteBranch: r.name }, '');
  return run('checkoutRemote', { remoteBranch: r.name, localName: r.branch }, `Creada ${r.branch} siguiendo a ${r.name}`);
}

async function newBranch(from) {
  const v = await formDialog({ title: from ? `Nueva rama desde ${short(from)}` : 'Nueva rama desde HEAD', ok: 'Crear y cambiar', fields: [{ name: 'name', label: 'Nombre de la rama' }] });
  if (v?.name) run('createBranch', { name: v.name.trim(), from }, `Rama ${v.name} creada`);
}

async function newWorktree(base) {
  const d = tab().data;
  const parent = d.path.replace(/[\\/][^\\/]+$/, '');
  const v = await formDialog({
    title: 'Nuevo worktree', ok: 'Crear',
    fields: [
      { name: 'branch', label: 'Rama o commit de partida', value: base || d.branches.local.find(b => b.current)?.name || 'HEAD' },
      { name: 'newBranch', label: 'Nueva rama (opcional, vacío = usar la rama existente)' },
      { name: 'dir', label: 'Carpeta', value: `${parent}\\${d.name}-wt`, browse: true },
    ],
    checks: [{ name: 'open', label: 'Abrir en una pestaña al terminar', value: true }],
  });
  if (!v?.dir) return;
  const ok = await run('addWorktree', { dir: v.dir, branch: v.branch, newBranch: v.newBranch?.trim() }, `Worktree creado en ${v.dir}`);
  if (ok && v.open) openRepo(v.dir);
}

async function removeWorktree(w) {
  if (await confirmDialog('¿Eliminar worktree?', `${w.path}\nLa carpeta se borrará (git worktree remove). Falla si hay cambios sin confirmar.`, 'Eliminar')) {
    run('removeWorktree', { dir: w.path }, 'Worktree eliminado');
  }
}

// ---------- Referencias "L:nombre" / "R:origin/nombre" ----------
function parseRef(ref) {
  const d = tab().data;
  const kind = ref[0], name = ref.slice(2);
  if (kind === 'L') return { kind, name, branch: name, local: d.branches.local.find(b => b.name === name) };
  const r = d.branches.remote.find(x => x.name === name);
  const branch = r ? r.branch : name.slice(name.indexOf('/') + 1);
  return { kind, name, branch, remote: r, local: d.branches.local.find(b => b.name === branch) };
}
function guessBaseBranch(except) {
  const d = tab().data;
  const names = new Set([...d.branches.local.map(b => b.name), ...d.branches.remote.map(r => r.branch)]);
  return ['develop', 'main', 'master', 'dev'].find(n => names.has(n) && n !== except) || 'main';
}

function branchMenu(e, ref) {
  const r = parseRef(ref), d = tab().data;
  const cur = d.branches.local.find(b => b.current);
  const isCur = r.kind === 'L' && r.local?.current;
  const hash = r.kind === 'L' ? r.local?.hash : r.remote?.hash;
  const items = [{ head: r.name }];
  if (r.kind === 'L' && r.local?.jira) {
    items.push([icon('ticket', 14) + `Ver tarea de Jira ${r.local.jira}`, () => openJiraCard(r.local.jira)]);
    if (r.local.current) items.push([icon('sparkle', 14) + `Atender ${r.local.jira} con IA…`, () => attendIssueByKey(r.local.jira)]);
    items.push('-');
  }
  if (r.kind === 'L') {
    const b = r.local || {};
    const up = b.upstream && !b.upstreamGone ? b.upstream : '';
    items.push([icon('pull', 14) + (up ? `Pull (fast-forward si es posible)${b.behind ? ` · ↓${b.behind}` : ''}` : 'Pull (sin upstream)'),
      () => run('pullBranch', { name: r.name }, isCur ? `Pull de ${r.name} hecho` : ''), up ? '' : 'disabled']);
    items.push([icon('push', 14) + `Push${b.ahead ? ` · ↑${b.ahead}` : ''}`, () => run('pushBranch', { name: r.name }, `${r.name} subida al origen`)]);
    items.push([icon('cloud', 14) + (up ? `Cambiar upstream (${up})…` : 'Establecer upstream…'), () => setUpstreamDlg(r.name, b.upstream)]);
    if (b.upstream) items.push([icon('cloudOff', 14) + 'Quitar upstream', () => run('unsetUpstream', { name: r.name }, `${r.name} ya no sigue a ${b.upstream}`)]);
    if (cur && !isCur) {
      items.push('-');
      items.push([icon('up', 14) + `Fast-forward ${cur.name} hasta ${r.name}`, () => run('fastForward', { name: cur.name, to: r.name }, '')]);
      items.push([icon('up', 14) + `Fast-forward ${r.name} hasta ${cur.name}`, () => run('fastForward', { name: r.name, to: cur.name }, '')]);
      items.push([icon('merge', 14) + `Merge ${r.name} en ${cur.name}`, () => doMerge(r.name, cur.name)]);
      items.push([icon('rebase', 14) + `Rebase ${cur.name} sobre ${r.name}`, () => doRebase(cur.name, r.name)]);
    }
    items.push('-');
    if (!isCur) items.push([icon('check', 14) + 'Cambiar a esta rama', () => checkout(r.name)]);
  } else {
    items.push([icon('check', 14) + (r.local ? (r.local.current ? `Actualizar ${r.branch} con ${r.name}` : `Cambiar a ${r.branch} y actualizarla`) : `Checkout como rama local ${r.branch}`), () => checkoutRemote(r.remote || { name: r.name, branch: r.branch })]);
    if (r.local && r.local.upstream === r.name) {
      items.push([icon('pull', 14) + `Pull: actualizar ${r.branch} desde ${r.name}`, () => run('pullBranch', { name: r.branch }, r.local.current ? `Pull de ${r.branch} hecho` : '')]);
    }
    if (cur) {
      items.push('-');
      items.push([icon('up', 14) + `Fast-forward ${cur.name} hasta ${r.name}`, () => run('fastForward', { name: cur.name, to: r.name }, '')]);
      items.push([icon('merge', 14) + `Merge ${r.name} en ${cur.name}`, () => doMerge(r.name, cur.name)]);
      items.push([icon('rebase', 14) + `Rebase ${cur.name} sobre ${r.name}`, () => doRebase(cur.name, r.name)]);
    }
    items.push('-');
  }
  items.push([icon('branch', 14) + `Crear rama desde ${r.name}…${d.status.total ? ' (guarda tus cambios en stash)' : ''}`, () => newBranchFrom(r.name)]);
  if (r.kind === 'L') items.push([icon('worktree', 14) + 'Crear worktree con esta rama', () => newWorktree(r.name)]);
  items.push([icon('sparkle', 14) + `Explicar rama con IA (commits respecto a ${guessBaseBranch(r.kind === 'L' ? r.name : r.branch)})…`, () => explainBranch(r.name)]);
  if (d.remotes.length) items.push([icon('pr', 14) + `Crear pull request desde ${r.branch}…`, () => prDialog(r.branch, guessBaseBranch(r.branch))]);
  if (hash) items.push([icon('tag', 14) + 'Crear etiqueta aquí…', () => createTagDlg(hash, r.name)]);
  items.push('-');
  items.push([icon('file', 14) + 'Copiar nombre de la rama', () => navigator.clipboard.writeText(r.kind === 'L' ? r.name : r.branch)]);
  if (hash) items.push([icon('file', 14) + 'Copiar SHA del commit', () => navigator.clipboard.writeText(hash)]);
  if (r.kind === 'L') {
    items.push('-');
    items.push([icon('pencil', 14) + `Renombrar ${r.name}…`, () => renameBranchDlg(r.name)]);
    items.push(...deleteBranchItems(r));
  } else {
    const del = deleteBranchItems(r);
    if (del.length) items.push('-', ...del);
  }
  menu(e, items);
}

function commitMenu(e, hash) {
  const t = tab(), c = t?.data?.commits.find(x => x.hash === hash);
  const k = c && authorKey(c);
  const items = [
    [icon('file', 14) + 'Copiar hash', () => navigator.clipboard.writeText(hash)],
    c && k && (t.authorFilter?.size === 1 && t.authorFilter.has(k)
      ? [icon('close', 14) + 'Quitar filtro de autor', () => setAuthorFilter(t, [])]
      : [icon('search', 14) + `Ver solo commits de ${esc(c.author)}`, () => setAuthorFilter(t, [k])]),
    cherryPickItem(hash),
    [icon('branch', 14) + 'Crear rama aquí', () => newBranch(hash)],
    [icon('worktree', 14) + 'Crear worktree aquí', () => newWorktree(hash)],
    [icon('sparkle', 14) + 'Explicar con IA', () => { selectCommit(hash); explainCommit(hash); }],
  ];
  menu(e, items);
}

// ---------- Cherry-pick ----------
function cherryPickItem(hash) {
  const d = tab()?.data;
  if (!d || hash === d.head) return null;
  const cur = d.branches.local.find(b => b.current)?.name || 'HEAD';
  return [icon('merge', 14) + `Cherry-pick en ${esc(cur)}…`, () => cherryPickDlg(hash)];
}

function cherryPickDlg(hash) {
  const t = tab(), d = t.data, c = d.commits.find(x => x.hash === hash);
  const cur = d.branches.local.find(b => b.current)?.name;
  const merge = (c?.parents.length || 0) > 1;
  const dlg = h(`<form class="dialog cp-dlg"><h3>${icon('merge', 16)} Cherry-pick</h3>
    <div class="cp-what"><b>${short(hash)}</b> ${esc(c?.subject || '')}<div class="cp-by">${esc(c?.author || '')}${c ? ' · ' + fmtDate(c.date) : ''}</div></div>
    <p class="cp-txt">Se copiarán los cambios de este commit como un commit nuevo en <b>${esc(cur || 'HEAD (desacoplado)')}</b>.
    ${merge ? '<br>Es un merge: se aplicarán sus cambios respecto a su primer padre (<code>-m 1</code>).' : ''}</p>
    ${d.status.total ? '<p class="cp-warn">Tienes cambios sin confirmar: git puede negarse si tocan los mismos archivos.</p>' : ''}
    <label class="chk"><input type="checkbox" name="x" ${settings.cherryX ? 'checked' : ''}> Añadir al mensaje «cherry picked from commit …» (-x)</label>
    <label class="chk"><input type="checkbox" name="n"> Solo aplicar los cambios, sin hacer commit (--no-commit)</label>
    <div class="actions"><button type="button" class="secondary" data-no>Cancelar</button><button class="primary">Hacer cherry-pick</button></div></form>`);
  const close = openModal(dlg);
  $('[data-no]', dlg).onclick = () => close();
  dlg.elements.n.onchange = () => { dlg.elements.x.disabled = dlg.elements.n.checked; };
  dlg.onsubmit = async e => {
    e.preventDefault();
    const noCommit = dlg.elements.n.checked, recordOrigin = dlg.elements.x.checked;
    settings.cherryX = recordOrigin; persist();
    close();
    const ok = await run('cherryPick', { hashes: [hash], noCommit, recordOrigin },
      noCommit ? `Cambios de ${short(hash)} aplicados (sin commit): revísalos en "Cambios"` : `Cherry-pick de ${short(hash)} en ${cur || 'HEAD'} hecho`);
    if (ok && noCommit) selectCommit(WIP, true);
  };
}

// ---------- Merge / rebase / pull request ----------
async function doMerge(source, target) {
  const d = tab().data, cur = d.branches.local.find(b => b.current)?.name;
  const msg = `${cur === target ? '' : `Se cambiará a ${target} (ahora estás en ${cur || 'HEAD desacoplado'}) y `}se ejecutará:\n\n  git merge ${source}`
    + (d.status.total ? '\n\nTienes cambios sin confirmar: git puede negarse a cambiar de rama o a hacer el merge.' : '');
  if (await confirmDialog(`Merge de ${source} en ${target}`, msg, 'Hacer merge')) run('merge', { source, target }, `${source} fusionada en ${target}`);
}

async function doRebase(source, target) {
  const s = parseRef('L:' + source).local;
  const msg = `Se reescribirán los commits de ${source} encima de ${target}:\n\n  git rebase ${target} ${source}`
    + (s?.onRemote ? `\n\n${source} ya está en el origen: después tendrás que subirla con push --force.` : '');
  if (await confirmDialog(`Rebase de ${source} sobre ${target}`, msg, 'Hacer rebase')) run('rebase', { source, target }, `${source} rebasada sobre ${target}`);
}

function onDropRef(e, srcRef, dstRef) {
  const s = parseRef(srcRef), t = parseRef(dstRef);
  if (s.name === t.name) return;
  const items = [{ head: `${s.name}  →  ${t.name}` }];
  const dstLocal = t.kind === 'L' ? t.name : t.local?.name;
  if (dstLocal) items.push([icon('merge', 14) + `Merge ${s.name} en ${dstLocal}`, () => doMerge(s.name, dstLocal)]);
  if (s.kind === 'L') items.push([icon('rebase', 14) + `Rebase ${s.name} sobre ${t.name}`, () => doRebase(s.name, t.name)]);
  if (tab().data.remotes.length && s.branch !== t.branch) {
    items.push([icon('pr', 14) + `Crear pull request ${s.branch} → ${t.branch}`, () => prDialog(s.branch, t.branch)]);
  }
  items.push('-', [icon('close', 14) + 'Cancelar', () => {}]);
  menu(e, items);
}

function makeDraggable(el, ref) {
  el.draggable = true;
  el.dataset.ref = ref;
  el.addEventListener('dragstart', e => {
    dragRef = ref;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', ref.slice(2));
    e.stopPropagation();
  });
  el.addEventListener('dragend', () => { dragRef = null; $$('.drop-ok').forEach(x => x.classList.remove('drop-ok')); });
  el.addEventListener('dragover', e => {
    if (!dragRef || dragRef === ref) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    el.classList.add('drop-ok');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-ok'));
  el.addEventListener('drop', e => {
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove('drop-ok');
    const src = dragRef;
    dragRef = null;
    if (src && src !== ref) dropOnRefs(e, src, el, ref);
  });
}

// Mientras se arrastra una rama no hay :hover, así que la lista de ramas del commit ("+N") se abre a mano
// para poder soltar sobre la rama concreta.
function openOnDrag(bt) {
  bt.addEventListener('dragenter', () => {
    if (!dragRef) return;
    $$('.bt.drag-open').forEach(x => x !== bt && x.classList.remove('drag-open'));
    bt.classList.add('drag-open');
  });
  bt.addEventListener('dragleave', e => { if (!bt.contains(e.relatedTarget)) bt.classList.remove('drag-open'); });
  bt.addEventListener('drop', () => bt.classList.remove('drag-open'), true);
}
document.addEventListener('dragend', () => $$('.bt.drag-open').forEach(x => x.classList.remove('drag-open')));

// La pastilla "+N" de un commit con varias ramas también acepta que se suelte una rama encima.
function makeDropZone(el) {
  el.addEventListener('dragover', e => { if (!dragRef) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; el.classList.add('drop-ok'); });
  el.addEventListener('dragleave', () => el.classList.remove('drop-ok'));
  el.addEventListener('drop', e => {
    e.preventDefault(); e.stopPropagation();
    el.classList.remove('drop-ok');
    const src = dragRef;
    dragRef = null;
    if (src) dropOnRefs(e, src, el, null);
  });
}

// Si el commit de destino tiene varias ramas, se pregunta sobre cuál se suelta (para merge, rebase o pull request).
function dropOnRefs(e, src, el, ref) {
  const bt = el.closest('.bt');
  let refs = [ref];
  if (bt && !el.closest('.bt-pop')) refs = [...new Set($$('.bt-pop .pill[data-ref]', bt).map(p => p.dataset.ref))];
  const srcName = src.slice(2);
  refs = refs.filter(r => r && r !== src && r.slice(2) !== srcName);
  if (!refs.length) return;
  if (refs.length === 1) return onDropRef(e, src, refs[0]);
  menu(e, [
    { head: `${srcName}  →  ¿sobre qué rama?` },
    ...refs.map(r => [icon(r[0] === 'L' ? 'laptop' : 'cloud', 14) + esc(r.slice(2)), () => onDropRef(e, src, r)]),
    '-', [icon('close', 14) + 'Cancelar', () => {}],
  ]);
}

// prDialog está en prdialog.js

// ---------- IA: Ollama (local), GitHub Copilot (tu licencia) o GitHub Models ----------
const AI_PROVIDERS = {
  ollama: { name: 'Ollama', key: 'model', desc: 'Local, en tu equipo' },
  copilot: { name: 'GitHub Copilot', key: 'copilotModel', desc: 'Tu licencia de Copilot (CLI oficial)' },
  github: { name: 'GitHub Models', key: 'ghModel', desc: 'API de modelos de GitHub' },
};
const aiProv = () => AI_PROVIDERS[settings.ai.provider] ? settings.ai.provider : 'ollama';
const aiLabel = () => {
  const p = aiProv(), m = settings.ai[AI_PROVIDERS[p].key];
  if (p === 'copilot') return `${AI_PROVIDERS[p].name} · ${m ? prettyModel(m) : 'Automático'}`;
  return `${AI_PROVIDERS[p].name} · ${m || 'sin modelo'}`;
};

async function ensureAi() {
  const p = aiProv(), key = AI_PROVIDERS[p].key;
  if (p === 'copilot') return { ...settings.ai, provider: p, profileId: state.profileId }; // el modelo es opcional
  if (!settings.ai[key]) {
    try {
      const models = await window.api.aiModels({ ...settings.ai, provider: p, profileId: state.profileId });
      const pick = p === 'github' ? models.find(m => /gpt-4\.1-mini|gpt-4o-mini/.test(m)) || models[0] : models[0];
      if (pick) { settings.ai[key] = pick; persist(); }
    } catch { /* se pide configurar */ }
  }
  if (!settings.ai[key]) { aiSettings(); throw new Error('Configura primero el modelo de IA.'); }
  return { ...settings.ai, provider: p, profileId: state.profileId };
}

// Menú rápido para cambiar de proveedor (botón IA de la barra y aviso del panel de commit).
function aiMenu(e) {
  const cur = aiProv();
  menu(e, [
    { head: 'Generar con…' },
    ...Object.entries(AI_PROVIDERS).map(([id, p]) => [
      `${id === cur ? icon('check', 14) : '<span style="width:14px;display:inline-block"></span>'}<span><b>${esc(p.name)}</b> <span class="muted">${esc(settings.ai[p.key] || (id === 'copilot' ? 'modelo por defecto' : ''))}</span><br><span class="muted">${esc(p.desc)}</span></span>`,
      () => { settings.ai.provider = id; persist(); renderToolbarAi(); renderDetail(); toast(`IA: ${aiLabel()}`, 'ok'); },
      id === cur ? 'cur' : '',
    ]),
    '-',
    ...(cur === 'copilot' ? [[icon('sparkle', 14) + `<span>Modelo de Copilot: <b>${esc(prettyModel(settings.ai.copilotModel || 'auto'))}</b> ›</span>`, () => copilotModelPicker()]] : []),
    [icon('sparkle', 14) + 'Explicar la rama actual…', () => explainBranch()],
    [icon('list', 14) + 'Reglas de IA de este repositorio…', () => aiRulesDlg()],
    [icon('gear', 14) + 'Configurar IA…', () => aiSettings()],
  ]);
}
function renderToolbarAi() {
  const b = $('#toolbar [data-act="ai"]');
  if (!b) return;
  $('small', b).textContent = { ollama: 'IA · Ollama', copilot: 'IA · Copilot', github: 'IA · Models' }[aiProv()];
  b.title = `IA: ${aiLabel()} (clic para cambiar)`;
}

async function explainCommit(hash, btn) {
  const t = tab();
  btn = btn || $('[data-explain]');
  if (btn) { btn.disabled = true; btn.classList.add('busy'); btn.lastChild.textContent = 'Pensando…'; }
  try {
    const ai = await ensureAi(), by = aiLabel();
    const jira = await jiraContext([t.showCache.get(hash)?.body]);
    const text = await window.api.action(t.path, 'aiExplainCommit', { ai, hash, jira });
    t.explain[hash] = { text, by, at: new Date().toISOString(), jira: jira.map(i => i.key) };
  } catch (e) { toast(cleanErr(e), 'err'); }
  if (tab() === t && t.selected === hash) renderDetail();
}

async function aiSettings() {
  const dlg = h(`<form class="dialog"><h3>${icon('sparkle', 18)}Inteligencia artificial</h3>
    <label>Proveedor</label>
    <select name="provider">
      <option value="ollama">Ollama (local, en tu equipo)</option>
      <option value="copilot">GitHub Copilot (tu licencia, mediante la CLI oficial)</option>
      <option value="github">GitHub Models (API de modelos de GitHub)</option></select>
    <div data-ollama><label>URL de Ollama</label><input type="text" name="url" value="${esc(settings.ai.url)}" spellcheck="false"/></div>
    <label>Modelo</label><div class="row-input"><select name="model"></select>
      <input type="text" name="cmodel" list="copilot-models" placeholder="auto (Copilot elige)" spellcheck="false" class="hidden"/><datalist id="copilot-models"></datalist>
      <button type="button" class="secondary" data-reload title="Volver a leer los modelos">${icon('refresh', 14)}</button></div>
    <div class="note" data-st>Leyendo modelos…</div>
    <div class="actions"><button type="button" class="secondary hidden" data-install>${icon('pop', 14)} Instalar CLI de Copilot</button><span class="grow"></span>
      <button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary">Guardar</button></div></form>`);
  const close = openModal(dlg);
  const prov = dlg.elements.provider, sel = dlg.elements.model, st = $('[data-st]', dlg), inst = $('[data-install]', dlg);
  prov.value = aiProv();
  const fillModels = (models, current, def) => {
    sel.innerHTML = models.map(m => `<option value="${esc(m)}" ${m === (current || def) ? 'selected' : ''}>${esc(m)}</option>`).join('');
  };
  const load = async () => {
    const p = prov.value, key = AI_PROVIDERS[p].key, current = settings.ai[key];
    $('[data-ollama]', dlg).classList.toggle('hidden', p !== 'ollama');
    sel.classList.toggle('hidden', p === 'copilot');
    dlg.elements.cmodel.classList.toggle('hidden', p !== 'copilot');
    inst.classList.add('hidden');
    sel.innerHTML = current ? `<option>${esc(current)}</option>` : '';
    st.textContent = 'Leyendo modelos…';
    const cfg = { ...settings.ai, provider: p, url: dlg.elements.url.value, profileId: state.profileId };
    try {
      if (p === 'copilot') {
        const r = await window.api.copilotStatus(cfg, false);
        dlg.elements.cmodel.value = settings.ai.copilotModel || '';
        if (!r.installed) {
          st.textContent = 'Para usar tu licencia de Copilot hace falta la CLI oficial de GitHub Copilot. Se descarga con GitHub CLI (gh copilot) '
            + 'en %LOCALAPPDATA%\\GitHub CLI\\copilot. Pulsa "Instalar CLI de Copilot".';
          inst.classList.remove('hidden');
          return;
        }
        $('#copilot-models', dlg).innerHTML = r.models.map(m => `<option value="${esc(m)}">`).join('');
        st.textContent = `${r.version || 'CLI de Copilot instalada'}. Escribe el modelo o déjalo vacío para que Copilot elija. Usa la licencia de Copilot de la cuenta de GitHub del perfil "${profile()?.name || ''}" (o la de gh). `
          + 'Copilot solo recibe el texto de los cambios: se ejecuta en una carpeta vacía y sin permiso para usar herramientas.';
        return;
      }
      const models = await window.api.aiModels(cfg);
      fillModels(models, current, p === 'github' ? models.find(m => /gpt-4\.1-mini|gpt-4o-mini/.test(m)) : models[0]);
      st.textContent = models.length
        ? (p === 'github' ? `${models.length} modelo(s). Usa el token de GitHub del perfil "${profile()?.name || ''}".` : `${models.length} modelo(s) disponibles.`)
          + ' Se usa para mensajes de commit, explicar commits y pull requests.'
        : (p === 'github' ? 'No hay modelos disponibles para esta cuenta.' : 'Ollama no tiene modelos: descarga uno con "ollama pull <modelo>".');
    } catch (e) { st.textContent = cleanErr(e); }
  };
  inst.onclick = async () => {
    inst.disabled = true; inst.lastChild.textContent = ' Instalando…';
    st.textContent = 'Descargando la CLI de GitHub Copilot con gh. Puede tardar un par de minutos…';
    try { await window.api.copilotStatus({ ...settings.ai, provider: 'copilot', profileId: state.profileId }, true); await load(); } catch (e) { st.textContent = cleanErr(e); }
    inst.disabled = false; inst.lastChild.textContent = ' Instalar CLI de Copilot';
  };
  prov.onchange = load;
  $('[data-reload]', dlg).onclick = load;
  $('[data-cancel]', dlg).onclick = () => close();
  dlg.onsubmit = e => {
    e.preventDefault();
    const p = prov.value;
    const model = p === 'copilot' ? dlg.elements.cmodel.value.trim().replace(/^auto$/i, '') : sel.value;
    settings.ai = { ...settings.ai, provider: p, url: dlg.elements.url.value.trim() || 'http://localhost:11434', [AI_PROVIDERS[p].key]: model };
    persist(); close(); renderToolbarAi(); renderDetail();
    toast(`IA: ${aiLabel()}`, 'ok');
  };
  load();
}

// ======================================================================
// Menú contextual y diálogos
// ======================================================================
function closeSubmenu() { $('.ctxsub')?.remove(); }
function menu(e, items) {
  const m = $('#ctxmenu');
  m.innerHTML = '';
  closeSubmenu();
  const fill = (box, list, isSub) => {
    for (const it of list.filter(Boolean)) {
      if (it === '-') { box.appendChild(h('<div class="sep"></div>')); continue; }
      if (it.head) { box.appendChild(h(`<div class="mh">${esc(it.head)}</div>`)); continue; }
      const sub = it[3];
      const el = h(`<div class="mi ${it[2] || ''} ${sub ? 'has-sub' : ''}">${it[0]}${sub ? `<span class="grow"></span>${icon('chevron', 11)}` : ''}</div>`);
      if (sub) {
        const open = () => {
          closeSubmenu();
          const sm = h('<div class="ctxsub"></div>');
          fill(sm, sub, true);
          document.body.appendChild(sm);
          const r = el.getBoundingClientRect();
          const left = r.right + sm.offsetWidth + 4 > innerWidth ? r.left - sm.offsetWidth - 2 : r.right + 2;
          sm.style.left = Math.max(4, left) + 'px';
          sm.style.top = Math.max(4, Math.min(r.top - 4, innerHeight - sm.offsetHeight - 8)) + 'px';
        };
        el.onmouseenter = open;
        el.onclick = ev => { ev.stopPropagation(); open(); };
      } else {
        if (!isSub) el.onmouseenter = closeSubmenu;
        el.onclick = () => { m.classList.add('hidden'); closeSubmenu(); it[1](); };
      }
      box.appendChild(el);
    }
  };
  fill(m, items, false);
  m.classList.remove('hidden');
  const x = e.clientX ?? e.x, y = e.clientY ?? e.y;
  m.style.left = Math.max(4, Math.min(x, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = Math.max(4, Math.min(y, innerHeight - m.offsetHeight - 8)) + 'px';
}

function openModal(dlg, onClose) {
  const modal = $('#modal');
  modal.innerHTML = '';
  modal.appendChild(dlg);
  modal.classList.remove('hidden');
  const close = v => { modal.classList.add('hidden'); modal.innerHTML = ''; document.removeEventListener('keydown', onKey, true); onClose?.(v); };
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
  document.addEventListener('keydown', onKey, true);
  modal.onmousedown = e => { if (e.target === modal) close(null); };
  setTimeout(() => dlg.querySelector('input[type=text], textarea, button.primary')?.focus(), 0);
  return close;
}

function formDialog({ title, fields = [], checks = [], ok = 'Aceptar' }) {
  return new Promise(resolve => {
    const dlg = h(`<form class="dialog"><h3>${esc(title)}</h3>
      ${fields.map(f => `<label>${esc(f.label)}</label><div class="row-input"><input type="text" name="${f.name}" value="${esc(f.value || '')}" spellcheck="false"/>
        ${f.browse ? `<button type="button" class="secondary" data-browse="${f.name}">…</button>` : ''}</div>`).join('')}
      ${checks.map(c => `<label class="check"><input type="checkbox" name="${c.name}" ${c.value ? 'checked' : ''}/> ${esc(c.label)}</label>`).join('')}
      <div class="actions"><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary">${esc(ok)}</button></div></form>`);
    const close = openModal(dlg, v => resolve(v ?? null));
    dlg.onsubmit = e => {
      e.preventDefault();
      const v = {};
      fields.forEach(f => { v[f.name] = dlg.elements[f.name].value; });
      checks.forEach(c => { v[c.name] = dlg.elements[c.name].checked; });
      close(v);
    };
    $('[data-cancel]', dlg).onclick = () => close(null);
    $$('[data-browse]', dlg).forEach(b => {
      b.onclick = async () => { const p = await window.api.pickDir('Elegir carpeta'); if (p) dlg.elements[b.dataset.browse].value = p; };
    });
  });
}

function confirmDialog(title, text, ok = 'Aceptar') {
  return new Promise(resolve => {
    const dlg = h(`<div class="dialog"><h3>${esc(title)}</h3><div style="white-space:pre-wrap;color:var(--text-2);line-height:1.45">${esc(text)}</div>
      <div class="actions"><button class="secondary" data-no>Cancelar</button><button class="primary" data-yes>${esc(ok)}</button></div></div>`);
    const close = openModal(dlg, v => resolve(!!v));
    $('[data-no]', dlg).onclick = () => close(false);
    $('[data-yes]', dlg).onclick = () => close(true);
  });
}

// ======================================================================
// Eventos
// ======================================================================
async function pickAndOpen() {
  try {
    const dir = await window.api.pickRepo();
    if (dir?.notRepo) return initRepoDialog(dir.dir);
    if (dir) openRepo(dir);
  } catch (e) {
    toast('Esa carpeta no es un repositorio git.\n' + cleanErr(e), 'err');
  }
}

function moveSelection(dir) {
  const t = tab();
  if (!t?._list?.length) return;
  let i = t._list.findIndex(c => c.hash === t.selected);
  i = Math.max(0, Math.min(t._list.length - 1, i < 0 ? 0 : i + dir));
  const hash = t._list[i].hash;
  selectCommit(hash, false);
  const sc = $('#graph-scroll'), top = i * ROW_H;
  if (top < sc.scrollTop) sc.scrollTop = top;
  else if (top + ROW_H > sc.scrollTop + sc.clientHeight) sc.scrollTop = top + ROW_H - sc.clientHeight;
}

function wire() {
  hydrate();
  $('#btn-add-tab').onclick = pickAndOpen;
  $('#btn-empty-open').onclick = pickAndOpen;

  $('#tb-repo').onclick = e => {
    const r = e.currentTarget.getBoundingClientRect();
    menu({ clientX: r.left, clientY: r.bottom }, [
      { head: 'Repositorios abiertos' },
      ...state.tabs.map((t, i) => [`${i === state.active ? icon('check', 14) : icon('folder', 14)}${esc(t.data?.name || t.path)}`, () => activateTab(i)]),
      '-',
      [icon('plus', 14) + 'Abrir otro repositorio…', pickAndOpen],
    ]);
  };
  $('#tb-branch').onclick = e => {
    const t = tab(); if (!t?.data) return;
    const r = e.currentTarget.getBoundingClientRect();
    const list = t.data.branches.local.slice().sort((a, b) => (b.current - a.current) || (b.date - a.date));
    menu({ clientX: r.left, clientY: r.bottom }, [
      { head: 'Cambiar de rama' },
      ...list.map(b => [`${b.current ? icon('check', 14) : icon('branch', 14)}${esc(b.name)}`, () => !b.current && checkout(b.name), b.current ? 'cur' : '']),
      '-',
      [icon('plus', 14) + 'Nueva rama…', () => newBranch()],
    ]);
  };

  $$('#toolbar [data-act]').forEach(btn => {
    btn.onclick = async e => {
      const a = btn.dataset.act, t = tab();
      if (a === 'ai') return aiMenu(e);
      if (!t?.data) return;
      if (a === 'refresh') { btn.classList.add('busy'); await refresh(); btn.classList.remove('busy'); return; }
      if (a === 'findFile') return searchDeletedFiles();
      if (a === 'findCommit') return searchCommits();
      if (a === 'terminal') return window.api.action(t.path, 'openTerminal');
      if (a === 'branch') return newBranch();
      if (a === 'pullMenu') {
        const r = btn.getBoundingClientRect();
        return menu({ clientX: r.left, clientY: r.bottom }, [
          [icon('fetch', 14) + 'Fetch (todos los remotos)', () => run('fetch', {}, 'Fetch completado', $('[data-act="fetch"]'))],
          [icon('pull', 14) + 'Pull (solo fast-forward)', () => run('pull', {}, 'Pull completado', $('[data-act="pull"]'))],
          [icon('rebase', 14) + 'Pull con rebase', () => run('pullRebase', {}, 'Pull con rebase completado', $('[data-act="pull"]'))],
          '-',
          [icon(settings.autoFetch === false ? 'close' : 'check', 14) + `Fetch automático: ${settings.autoFetch === false ? 'desactivado' : 'activado (al abrir y cada 5 min)'}`, () => {
            settings.autoFetch = settings.autoFetch === false;
            persist();
            toast(`Fetch automático ${settings.autoFetch ? 'activado' : 'desactivado'}`, 'ok');
            autoFetch(tab(), 0);
          }],
        ]);
      }
      if (a === 'stash') {
        if (!t.data.status.total) return toast('No hay cambios que guardar en un stash.');
        const v = await formDialog({ title: 'Guardar cambios en un stash', ok: 'Stash', fields: [{ name: 'message', label: 'Mensaje (opcional)' }] });
        if (v) run('stash', { message: v.message.trim() }, 'Cambios guardados en el stash', btn);
        return;
      }
      if (a === 'stashPop' && !t.data.stashes.length) return toast('No hay stashes.');
      const labels = { fetch: 'Fetch completado', pull: 'Pull completado', push: 'Push completado', stashPop: 'Stash aplicado y eliminado' };
      run(a, {}, labels[a], btn);
      e.stopPropagation();
    };
  });

  // Buscador
  const search = $('#search');
  const applySearch = () => {
    searchText = search.value.trim().toLowerCase();
    $('#search-x').classList.toggle('hidden', !search.value);
    renderSidebar();
  };
  search.oninput = applySearch;
  search.onkeydown = e => { if (e.key === 'Escape') { search.value = ''; applySearch(); search.blur(); } };
  $('#search-x').onclick = () => { search.value = ''; applySearch(); };
  $('#filter-clear').onclick = () => { search.value = ''; applySearch(); };

  // Árbol de commits
  const body = $('#graph-body');
  body.addEventListener('click', e => {
    // "+N": fija el desplegable con las demás ramas del mismo commit (otro clic o clic fuera lo cierra).
    const more = e.target.closest('.more');
    if (more) {
      const bt = more.closest('.bt');
      $$('.bt.pinned').forEach(x => { if (x !== bt) x.classList.remove('pinned'); });
      bt.classList.toggle('pinned');
      return;
    }
    if (e.target.closest('.pill') && e.detail > 1) return;
    const el = e.target.closest('[data-hash]');
    if (el) selectCommit(el.dataset.hash, false);
  });
  body.addEventListener('dblclick', e => {
    const p = e.target.closest('.pill[data-ref]');
    if (!p) return;
    const r = parseRef(p.dataset.ref);
    if (r.kind === 'L') { if (!r.local?.current) checkout(r.name); } else checkoutRemote(r.remote || { name: r.name, branch: r.branch });
  });
  body.addEventListener('contextmenu', e => {
    const p = e.target.closest('.pill[data-ref]');
    if (p) { e.preventDefault(); branchMenu(e, p.dataset.ref); return; }
    const row = e.target.closest('[data-hash]');
    const st = row && tab().data.stashes.find(x => x.hash === row.dataset.hash);
    if (st) { e.preventDefault(); stashMenu(e, st); return; }
    if (row && row.dataset.hash !== WIP) { e.preventDefault(); commitMenu(e, row.dataset.hash); }
  });

  // Visor de diferencias
  $$('[data-dv]').forEach(b => {
    b.onclick = () => {
      const v = b.dataset.dv;
      if (v === 'close') return closeDiff();
      if (v === 'prev') return jumpChange(-1);
      if (v === 'next') return jumpChange(1);
      if (v === 'split' || v === 'unified') settings.diffLayout = v;
      if (v === 'full' || v === 'changes') settings.diffOnly = v === 'changes';
      persist();
      const df = tab()?.diff; if (df) df.cur = -1;
      renderDiffView();
    };
  });
  $('#diff-overview').onclick = e => {
    const r = e.currentTarget.getBoundingClientRect(), sc = $('#diff-scroll');
    sc.scrollTop = (e.clientY - r.top) / r.height * sc.scrollHeight - sc.clientHeight / 2;
  };

  // Redimensionar la barra lateral
  $('#side-resize').onmousedown = e => {
    e.preventDefault();
    const move = ev => { settings.sideW = Math.max(200, Math.min(520, ev.clientX)); document.documentElement.style.setProperty('--side-w', settings.sideW + 'px'); };
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); persist(); };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  };
  // Redimensionar el panel derecho (detalle del commit, WIP o pull request)
  const rz = $('#detail-resize');
  const setDetailW = w => {
    const max = Math.max(320, innerWidth - settings.sideW - 420);
    settings.detailW = Math.round(Math.max(300, Math.min(max, w)));
    document.documentElement.style.setProperty('--detail-w', settings.detailW + 'px');
  };
  rz.onmousedown = e => {
    e.preventDefault();
    rz.classList.add('drag'); document.body.classList.add('resizing');
    const move = ev => setDetailW(innerWidth - ev.clientX);
    const up = () => {
      rz.classList.remove('drag'); document.body.classList.remove('resizing');
      document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); persist();
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  };
  rz.ondblclick = () => { setDetailW(380); persist(); };
  window.addEventListener('resize', () => setDetailW(settings.detailW));
  new ResizeObserver(([en]) => {
    const w = en.contentRect.width, c = $('#center');
    c.classList.toggle('narrow', w < 940); c.classList.toggle('narrower', w < 800); c.classList.toggle('narrowest', w < 660);
  }).observe($('#center'));

  $('#af-head').onclick = e => authorPicker(e.currentTarget);
  document.addEventListener('mousedown', e => {
    if (!e.target.closest('.af-pop, #af-head, .af-edit')) closeAuthorPicker();
    if (!e.target.closest('#ctxmenu, .ctxsub')) { $('#ctxmenu').classList.add('hidden'); closeSubmenu(); }
    if (!e.target.closest('.bt.pinned, #ctxmenu, .ctxsub')) $$('.bt.pinned').forEach(x => x.classList.remove('pinned'));
    if (!e.target.closest('.pmenu, #tb-profile')) closePMenu();
  });
  $('#tb-profile').onclick = profileMenu;
  // Si la foto del perfil no existe, se quedan las iniciales.
  document.addEventListener('error', e => { if (e.target.classList?.contains('pav-img')) e.target.remove(); }, true);
  // Zona en la que está trabajando el usuario (último clic o foco): decide qué busca Ctrl+F.
  const setArea = e => {
    if (e.target.closest?.('#modal, #ctxmenu, .ctxsub')) return;
    const a = e.target.closest?.('#sidebar') ? 'sidebar' : e.target.closest?.('#center, #detail') ? 'graph' : null;
    if (a && a !== focusArea) { focusArea = a; document.body.dataset.area = a; }
  };
  document.addEventListener('mousedown', setArea, true);
  document.addEventListener('focusin', setArea, true);
  document.addEventListener('keydown', e => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
    const k = e.key.toLowerCase();
    if (e.ctrlKey && k === 'o') { e.preventDefault(); pickAndOpen(); }
    else if (e.ctrlKey && e.shiftKey && k === 'f') { e.preventDefault(); searchDeletedFiles(); }
    else if (e.ctrlKey && k === 'g') { e.preventDefault(); searchCommits(); }
    else if (e.ctrlKey && k === 'f') {
      // Ctrl+F depende de dónde estés: en la barra de ramas filtra ramas; en el árbol o el detalle busca commits.
      e.preventDefault();
      if (focusArea === 'sidebar' || !tab()?.data) { search.focus(); search.select(); } else searchCommits();
    }
    else if (e.ctrlKey && k === 'w') { e.preventDefault(); if (tab()) closeTab(state.active); }
    else if (e.ctrlKey && e.key === 'Tab' && state.tabs.length > 1) {
      e.preventDefault();
      activateTab((state.active + (e.shiftKey ? -1 : 1) + state.tabs.length) % state.tabs.length);
    } else if (e.key === 'F5') { e.preventDefault(); refresh(); }
    else if (e.key === 'Escape' && !typing) {
      if (!$('#ctxmenu').classList.contains('hidden')) { $('#ctxmenu').classList.add('hidden'); closeSubmenu(); }
      else if (tab()?.diff) closeDiff();
    } else if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && tab()?.diff) { e.preventDefault(); jumpChange(e.key === 'ArrowDown' ? 1 : -1); }
    else if (!typing && !tab()?.diff && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); moveSelection(e.key === 'ArrowDown' ? 1 : -1); }
  });

  // Al volver a la ventana, refrescar en silencio la pestaña activa.
  let last = 0;
  window.api.onFocus(() => {
    if (Date.now() - last < 2000 || !tab()) return;
    last = Date.now();
    const sc = $('#graph-scroll').scrollTop;
    refresh(tab(), true).then(() => { $('#graph-scroll').scrollTop = sc; autoFetch(tab(), 60e3); });
  });
}

(async function init() {
  wire();
  const saved = await window.api.loadState();
  if (saved.settings) {
    Object.assign(settings, saved.settings);
    settings.ai = { provider: 'ollama', url: 'http://localhost:11434', model: '', ghModel: '', copilotModel: '', ...(saved.settings.ai || {}) };
  }
  document.documentElement.style.setProperty('--side-w', settings.sideW + 'px');
  document.documentElement.style.setProperty('--detail-w', (settings.detailW || 380) + 'px');
  renderToolbarAi();
  globalIdentity = await window.api.globalIdentity().catch(() => globalIdentity);
  // Perfiles (los datos antiguos sin perfiles se convierten en el perfil "Principal").
  state.profiles = saved.profiles?.length ? saved.profiles : [{
    id: 'p' + Date.now().toString(36), name: 'Principal', authorName: '', authorEmail: '', avatar: '',
    tabs: saved.tabs || [], active: saved.active || 0,
  }];
  state.profileId = state.profiles.some(p => p.id === saved.profileId) ? saved.profileId : state.profiles[0].id;
  const p = profile();
  state.tabs = (p.tabs || []).map(t => newTab(t.path, t));
  await applyIdentity();
  renderProfileBtn();
  await activateTab(Math.min(Math.max(p.active || 0, 0), state.tabs.length - 1));
  for (const p of await window.api.argv()) await openRepo(p);
})();

// ======================================================================
// Explicar una rama completa con IA (todos sus commits respecto a la base)
// ======================================================================
async function explainBranch(branch, base) {
  const t = tab(), d = t.data;
  branch = branch || d.branches.local.find(b => b.current)?.name;
  if (!branch) { toast('No hay una rama seleccionada.', 'err'); return; }
  const short = branch.replace(/^[^/]+\//, m => (d.remotes.some(r => `${r.name}/` === m) ? '' : m));
  base = base || guessBaseBranch(short);
  const names = [...new Set([...d.branches.local.map(b => b.name), ...d.branches.remote.map(r => r.name)])].sort();
  const dlg = h(`<div class="dialog eb-dlg">
    <div class="fh-top"><h3>${icon('sparkle', 16)} Explicar rama con IA</h3><button class="dt-x" data-x>${icon('close', 16)}</button></div>
    <div class="eb-row"><label>Rama</label><code>${esc(branch)}</code><label>comparada con</label>
      <input list="eb-bases" class="eb-base" value="${esc(base)}" spellcheck="false"><datalist id="eb-bases">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      <button class="primary" data-go>${icon('sparkle', 14)} Explicar</button></div>
    <div class="eb-info"></div><div class="jira-row eb-jira"></div><div class="eb-out"></div>
    <div class="actions"><span class="eb-by"></span><span class="grow"></span><button class="secondary" data-copy disabled>Copiar</button><button class="secondary" data-close>Cerrar</button></div></div>`);
  const close = openModal(dlg);
  $('[data-x]', dlg).onclick = $('[data-close]', dlg).onclick = () => close();
  const out = $('.eb-out', dlg), info = $('.eb-info', dlg), go = $('[data-go]', dlg), jiraRow = $('.eb-jira', dlg);
  let text = '';
  $('[data-copy]', dlg).onclick = () => { navigator.clipboard.writeText(text); toast('Explicación copiada', 'ok'); };
  const cacheKey = () => `${branch}..${$('.eb-base', dlg).value.trim()}`;
  t.branchExplain = t.branchExplain || {};
  const show = r => {
    text = r.text;
    out.innerHTML = `<div class="dt-ai"><div class="h">${icon('sparkle', 14)}Explicación de ${r.commits} commit(s)<span class="by" title="Generado ${fmtDate(r.at)}">${esc(r.by)}</span></div><div class="md">${markdown(r.text)}</div></div>`;
    $('.eb-by', dlg).textContent = r.jira?.length ? `Con contexto de Jira: ${r.jira.join(', ')}` : '';
    $('[data-copy]', dlg).disabled = false;
  };
  const run = async () => {
    const b = $('.eb-base', dlg).value.trim();
    if (!b) return;
    go.disabled = true; go.classList.add('busy'); go.lastChild.textContent = ' Pensando…';
    out.innerHTML = ''; jiraRow.innerHTML = ''; info.textContent = 'Leyendo los commits…';
    try {
      const log = await window.api.action(t.path, 'rangeLog', { base: b, head: branch });
      if (!log.count) throw new Error(`${branch} no tiene commits que no estén ya en ${b}.`);
      fillJira(jiraRow, [branch, log.text]);
      const jira = await jiraContext([branch, log.text]);
      info.textContent = `${log.count} commit(s) de ${branch} que no están en ${b}${jira.length ? ` · usando ${jira.length} tarea(s) de Jira como contexto` : ''}. Generando con ${aiLabel()}…`;
      const ai = await ensureAi(), by = aiLabel();
      const r = await window.api.action(t.path, 'aiExplainBranch', { ai, branch, base: b, jira });
      const res = { ...r, by, at: new Date().toISOString(), jira: jira.map(i => i.key) };
      t.branchExplain[cacheKey()] = res;
      info.textContent = `${log.count} commit(s) de ${branch} que no están en ${b}.`;
      show(res);
    } catch (e) { info.textContent = ''; out.innerHTML = `<div class="side-empty">${esc(cleanErr(e))}</div>`; }
    go.disabled = false; go.classList.remove('busy'); go.lastChild.textContent = ' Explicar';
  };
  go.onclick = run;
  $('.eb-base', dlg).onkeydown = e => { if (e.key === 'Enter') run(); };
  const prev = t.branchExplain[cacheKey()];
  if (prev) { show(prev); fillJira(jiraRow, [branch, ...(prev.jira || [])]); info.textContent = 'Explicación anterior (pulsa Explicar para regenerarla).'; }
  else run();
}

// ======================================================================
// Selector de modelo de GitHub Copilot (lista de la CLI oficial)
// ======================================================================
const VENDORS = [[/^claude/, 'Anthropic'], [/^(gpt|o\d)/, 'OpenAI'], [/^gemini/, 'Google'], [/^mai/, 'Microsoft'], [/^grok/, 'xAI']];
function prettyModel(id) {
  if (!id || id === 'auto') return 'Automático';
  const up = { gpt: 'GPT', mai: 'MAI', xai: 'xAI' };
  const parts = id.split('-');
  if (parts[0] === 'gpt' && parts[1]) parts.splice(0, 2, `GPT-${parts[1]}`);
  return parts.map(p => up[p] || (/^[a-z]/.test(p) ? p[0].toUpperCase() + p.slice(1) : p)).join(' ');
}
let copilotModelList = null;
async function copilotModelPicker() {
  const dlg = h(`<div class="dialog cmp-dlg"><div class="cmp-head">${icon('sparkle', 15)}<b>Modelo de GitHub Copilot</b><span class="grow"></span><button class="dt-x" data-x>${icon('close', 15)}</button></div>
    <div class="jbd-search">${icon('search', 14)}<input type="text" spellcheck="false" placeholder="Buscar modelo…"/></div>
    <div class="cmp-list"><div class="side-empty">Leyendo los modelos de la CLI de Copilot…</div></div>
    <div class="cmp-foot">La disponibilidad depende de tu plan de Copilot. Si un modelo no está disponible, Copilot lo indicará al usarlo.</div></div>`);
  const close = openModal(dlg);
  $('[data-x]', dlg).onclick = () => close();
  const list = $('.cmp-list', dlg), q = $('input', dlg);
  const cur = settings.ai.copilotModel || 'auto';
  const pick = id => {
    settings.ai.copilotModel = id === 'auto' ? '' : id;
    persist(); renderToolbarAi(); close();
    toast(`Copilot usará ${prettyModel(id)}`, 'ok');
  };
  const draw = () => {
    const f = q.value.trim().toLowerCase();
    const models = (copilotModelList || []).filter(m => !f || m.includes(f) || prettyModel(m).toLowerCase().includes(f));
    list.innerHTML = '';
    if (!models.length) { list.appendChild(h('<div class="side-empty">Ningún modelo coincide.</div>')); return; }
    const groups = new Map();
    for (const m of models) {
      const g = m === 'auto' ? '' : (VENDORS.find(([re]) => re.test(m)) || [0, 'Otros'])[1];
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(m);
    }
    let first = null;
    for (const [g, ms] of groups) {
      if (g) list.appendChild(h(`<div class="cmp-g">${esc(g)}</div>`));
      for (const m of ms) {
        const el = h(`<div class="cmp-item ${m === cur ? 'on' : ''}" tabindex="0"><span class="cmp-chk">${m === cur ? icon('check', 13) : ''}</span>
          <span>${esc(prettyModel(m))}${m === 'auto' ? ' <small>Copilot elige el mejor modelo</small>' : ''}</span><code>${esc(m)}</code></div>`);
        el.onclick = () => pick(m);
        el.onkeydown = e => { if (e.key === 'Enter') pick(m); };
        list.appendChild(el);
        first = first || el;
      }
    }
    $('.cmp-item.on', list)?.scrollIntoView({ block: 'nearest' });
  };
  q.oninput = draw;
  q.onkeydown = e => {
    if (e.key === 'Enter') { const el = $('.cmp-item', list); if (el) el.click(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); $('.cmp-item', list)?.focus(); }
  };
  list.onkeydown = e => {
    const items = $$('.cmp-item', list), i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' && i < items.length - 1) { e.preventDefault(); items[i + 1].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? items[i - 1] : q).focus(); }
  };
  setTimeout(() => q.focus(), 30);
  if (!copilotModelList) {
    try {
      const r = await window.api.copilotStatus({ ...settings.ai, provider: 'copilot', profileId: state.profileId }, false);
      if (!r.installed) { list.innerHTML = '<div class="side-empty">La CLI de Copilot no está instalada. Instálala en <b>Configurar IA…</b>.</div>'; return; }
      copilotModelList = r.models;
    } catch (e) { list.innerHTML = `<div class="side-empty pr-err">${esc(cleanErr(e))}</div>`; return; }
  }
  if (!copilotModelList.includes(cur)) copilotModelList = [...copilotModelList, cur];
  draw();
}
