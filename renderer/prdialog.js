/* global icon, $, $$, h, esc, tab, state, toast, cleanErr, openModal, ensureAi, loadPrs, refresh, avatarEl, profile */
// Diálogo "Crear pull request": repos y ramas de origen/destino, plantilla, título y descripción (con IA),
// revisores, asignados, etiquetas y borrador.

const PROVIDER_NAMES = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', azure: 'Azure DevOps', other: 'Git' };
const PROVIDER_ICON = { github: 'pr', gitlab: 'merge', bitbucket: 'branch', azure: 'cloud', other: 'branch' };
const repoLabel = r => (r?.web ? new URL(r.web).pathname.replace(/^\/+/, '') : r?.url || r?.name || '');

// Selector múltiple con chips y búsqueda.
function multiPick(placeholder, items, { selected = [], kind = 'user' } = {}) {
  const sel = new Set(selected);
  const el = h(`<div class="mp"><div class="mp-box"><span class="mp-chips"></span><input type="text" placeholder="${esc(placeholder)}" spellcheck="false"/>
    <span class="mp-caret">${icon('caretDown', 14)}</span></div><div class="mp-list hidden"></div></div>`);
  const input = $('input', el), list = $('.mp-list', el), chips = $('.mp-chips', el);
  const byId = new Map(items.map(i => [String(i.id), i]));
  const deco = i => (kind === 'label' ? `<span class="mp-dot" style="background:${esc(i.color || '#6b7383')}"></span>` : '<span class="mp-av"></span>');
  const addAvatar = (node, i) => { const a = $('.mp-av', node); if (a) a.appendChild(avatarEl({ author: i.name || i.login, email: i.login, avatar: i.avatar })); };
  const drawChips = () => {
    chips.innerHTML = '';
    for (const id of sel) {
      const i = byId.get(String(id));
      if (!i) continue;
      const c = h(`<span class="mp-chip">${deco(i)}${esc(kind === 'label' ? i.name : i.login)}<button type="button" title="Quitar">${icon('close', 11)}</button></span>`);
      addAvatar(c, i);
      $('button', c).onclick = e => { e.stopPropagation(); sel.delete(id); drawChips(); drawList(); };
      chips.appendChild(c);
    }
    input.placeholder = sel.size ? '' : placeholder;
  };
  const drawList = () => {
    const q = input.value.trim().toLowerCase();
    const found = items.filter(i => !q || `${i.login} ${i.name} ${i.description || ''}`.toLowerCase().includes(q)).slice(0, 80);
    list.innerHTML = found.length ? '' : `<div class="mp-empty">${items.length ? 'Sin coincidencias' : 'No hay opciones disponibles'}</div>`;
    for (const i of found) {
      const row = h(`<div class="mp-opt ${sel.has(i.id) ? 'on' : ''}">${deco(i)}<span class="mp-n">${esc(kind === 'label' ? i.name : i.login)}</span>
        ${kind !== 'label' && i.name && i.name !== i.login ? `<span class="mp-s">${esc(i.name)}</span>` : ''}
        ${i.description ? `<span class="mp-s">${esc(i.description)}</span>` : ''}<span class="grow"></span>${sel.has(i.id) ? icon('check', 13) : ''}</div>`);
      addAvatar(row, i);
      row.onmousedown = e => { e.preventDefault(); if (sel.has(i.id)) sel.delete(i.id); else sel.add(i.id); input.value = ''; drawChips(); drawList(); };
      list.appendChild(row);
    }
  };
  const open = () => { list.classList.remove('hidden'); drawList(); };
  input.onfocus = open;
  input.oninput = open;
  input.onblur = () => setTimeout(() => list.classList.add('hidden'), 120);
  input.onkeydown = e => {
    if (e.key === 'Backspace' && !input.value && sel.size) { sel.delete([...sel].pop()); drawChips(); drawList(); }
    // Enter elige la primera opción de la lista (y no envía el formulario).
    if (e.key === 'Enter') { e.preventDefault(); const first = $('.mp-opt', list); if (first && !list.classList.contains('hidden')) first.dispatchEvent(new MouseEvent('mousedown', { cancelable: true })); }
    if (e.key === 'Escape' && !list.classList.contains('hidden')) { e.stopPropagation(); list.classList.add('hidden'); }
  };
  $('.mp-box', el).onclick = () => input.focus();
  drawChips();
  el.values = () => [...sel];
  return el;
}

async function prDialog(source, target) {
  const t = tab(), d = t.data;
  const remotes = d.remotes.length ? d.remotes : [];
  const def = remotes.find(r => r.name === 'origin') || remotes[0];
  if (!def) { toast('El repositorio no tiene remotos: no se puede crear un pull request.', 'err'); return; }
  const localNames = d.branches.local.map(b => b.name);
  const branchesOf = (remote, includeLocal) => [...new Set([
    ...(includeLocal ? localNames : []),
    ...d.branches.remote.filter(r => r.remote === remote && r.branch !== 'HEAD').map(r => r.branch),
  ])].sort((a, b) => a.localeCompare(b));
  const opts = (list, cur) => list.map(b => `<option ${b === cur ? 'selected' : ''}>${esc(b)}</option>`).join('');
  const remoteOpts = cur => remotes.map(r => `<option value="${esc(r.name)}" ${r.name === cur ? 'selected' : ''}>${esc(repoLabel(r))}</option>`).join('');

  const dlg = h(`<form class="dialog prd">
    <div class="prd-top"><h3>${icon('pr', 18)}Crear pull request</h3><button type="button" class="dt-x" data-x>${icon('close', 16)}</button></div>
    <div class="prd-prov"></div>
    <div class="prd-grid">
      <div><label>Repo de origen</label><select name="fromRemote">${remoteOpts(def.name)}</select>
        <label>Rama</label><select name="source"></select></div>
      <div class="prd-arrow">${icon('chevron', 16)}</div>
      <div><label>Repo de destino</label><select name="toRemote">${remoteOpts(def.name)}</select>
        <label>Rama</label><select name="target"></select></div>
    </div>
    <label>Plantilla</label><select name="template"><option value="">Sin plantilla</option></select>
    <div class="prd-lbl"><label>Título</label><button type="button" class="ai-btn" data-ai>${icon('sparkle', 14)}Generar título y descripción</button></div>
    <input type="text" name="title" placeholder="Título del pull request" spellcheck="false"/>
    <label>Descripción</label><textarea name="body" rows="8" spellcheck="false"></textarea>
    <div data-f="reviewers"><label>Revisores</label><div class="slot"></div></div>
    <div data-f="assignees"><label>Asignados</label><div class="slot"></div></div>
    <div data-f="labels"><label>Etiquetas</label><div class="slot"></div></div>
    <label class="check prd-draft"><input type="checkbox" name="draft"/> Crear como borrador (draft)</label>
    <div class="note prd-note"></div>
    <div class="prd-actions"><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary prd-create">Crear pull request</button></div>
    <a class="prd-web" data-web>${icon('external', 13)}<span>Continuar editando en el navegador</span></a>
  </form>`);
  const close = openModal(dlg);
  const E = dlg.elements;
  $('[data-x]', dlg).onclick = () => close();
  $('[data-cancel]', dlg).onclick = () => close();

  const fillBranches = () => {
    const fromList = branchesOf(E.fromRemote.value, true);
    const curSrc = E.source.value || source;
    E.source.innerHTML = opts(fromList, fromList.includes(curSrc) ? curSrc : fromList[0]);
    let toList = branchesOf(E.toRemote.value, false);
    if (!toList.length) toList = localNames.slice().sort();
    const curTgt = E.target.value || target;
    const pick = toList.includes(curTgt) ? curTgt : ['develop', 'main', 'master'].find(b => toList.includes(b)) || toList[0];
    E.target.innerHTML = opts(toList.filter(b => b !== E.source.value || E.fromRemote.value !== E.toRemote.value), pick);
  };
  fillBranches();

  // Proveedor y cuenta del repo destino
  const toInfo = () => remotes.find(r => r.name === E.toRemote.value) || def;
  const drawProvider = meta => {
    const p = toInfo().provider || 'other';
    const how = meta?.via === 'integration' ? `con la cuenta ${meta.me || ''} del perfil "${profile()?.name || ''}"`
      : meta?.via === 'gh' ? 'con la sesión de GitHub CLI' : meta ? 'sin integración: se abrirá el navegador' : 'cargando…';
    $('.prd-prov', dlg).innerHTML = `<span class="prd-tab on">${icon(PROVIDER_ICON[p] || 'branch', 18)}<b>${esc(PROVIDER_NAMES[p] || p)}</b></span><span class="prd-how">${esc(how)}</span>`;
    $('[data-web] span', dlg).textContent = `Continuar editando en ${PROVIDER_NAMES[p] || 'el navegador'}`;
  };
  drawProvider(null);

  // Revisores, asignados y etiquetas
  const pickers = {};
  const loadMeta = async () => {
    for (const f of ['reviewers', 'assignees', 'labels']) $(`[data-f="${f}"] .slot`, dlg).innerHTML = '<div class="mp-loading">Cargando…</div>';
    let meta;
    try { meta = await window.api.prMeta(state.profileId, t.path, E.toRemote.value); } catch (e) { meta = { fields: {}, users: [], labels: [], error: cleanErr(e) }; }
    if (!dlg.isConnected) return;
    drawProvider(meta);
    const me = meta.me;
    const users = (meta.users || []).filter(u => u.login !== me);
    const show = (f, el) => {
      const box = $(`[data-f="${f}"]`, dlg);
      box.classList.toggle('hidden', !meta.fields?.[f]);
      $('.slot', box).innerHTML = '';
      if (meta.fields?.[f]) { pickers[f] = el; $('.slot', box).appendChild(el); } else delete pickers[f];
    };
    show('reviewers', multiPick('Añadir revisores…', users, { selected: meta.defaultReviewers || [] }));
    show('assignees', multiPick('Añadir asignados…', meta.users || []));
    show('labels', multiPick('Añadir etiquetas…', meta.labels || [], { kind: 'label' }));
    const note = $('.prd-note', dlg);
    note.textContent = meta.via === 'none'
      ? `No hay integración ni gh para ${repoLabel(toInfo())}: se abrirá el formulario en el navegador.${meta.error ? ' (' + meta.error + ')' : ''}`
      : 'Si la rama no está subida o va por delante, se hará push antes de crear el pull request.';
  };
  loadMeta();

  // Plantillas
  let templates = [], lastTemplate = '';
  const loadTemplates = async () => {
    try { templates = await window.api.action(t.path, 'prTemplates', { target: E.target.value, toRemote: E.toRemote.value }); } catch { templates = []; }
    if (!dlg.isConnected) return;
    const cur = E.template.value;
    E.template.innerHTML = '<option value="">Sin plantilla</option>' + templates.map(tp => `<option value="${esc(tp.path)}" title="${esc(tp.path)}">${esc(tp.name)}</option>`).join('');
    const keep = templates.find(tp => tp.path === cur) || templates[0];
    if (keep) { E.template.value = keep.path; applyTemplate(); }
  };
  const applyTemplate = () => {
    const tp = templates.find(x => x.path === E.template.value);
    const untouched = !E.body.value.trim() || E.body.value === lastTemplate;
    if (untouched) E.body.value = tp ? tp.content : '';
    lastTemplate = tp ? tp.content : '';
  };
  E.template.onchange = applyTemplate;
  loadTemplates();

  E.fromRemote.onchange = fillBranches;
  E.toRemote.onchange = () => { fillBranches(); loadMeta(); loadTemplates(); };
  E.target.onchange = loadTemplates;
  E.title.value = '';

  // IA: título y descripción (rellenando la plantilla si hay una)
  $('[data-ai]', dlg).onclick = async e => {
    const b = e.currentTarget;
    b.disabled = true; b.classList.add('busy'); b.lastChild.textContent = 'Generando…';
    try {
      const tp = templates.find(x => x.path === E.template.value);
      const r = await window.api.action(t.path, 'aiPullRequest', { ai: await ensureAi(), source: E.source.value, target: E.target.value, template: tp?.content || '', rules: aiRulesOf(t) });
      E.title.value = r.title; E.body.value = r.description; lastTemplate = '';
      if (r.rulesFrom?.length) toast(`Siguiendo: ${r.rulesFrom.join(', ')}`, 'ok');
      if (r.ruleWarning) toast(r.ruleWarning, 'err');
    } catch (err) { toast(cleanErr(err), 'err'); }
    b.disabled = false; b.classList.remove('busy'); b.lastChild.textContent = 'Generar título y descripción';
  };

  const values = () => ({
    source: E.source.value, target: E.target.value, fromRemote: E.fromRemote.value, toRemote: E.toRemote.value,
    title: E.title.value.trim(), body: E.body.value, draft: E.draft.checked,
    reviewers: pickers.reviewers?.values() || [], assignees: pickers.assignees?.values() || [], labels: pickers.labels?.values() || [],
  });

  $('[data-web]', dlg).onclick = async () => {
    try { window.api.openExternal(await window.api.action(t.path, 'prWebUrl', values())); } catch (err) { toast(cleanErr(err), 'err'); }
  };

  dlg.onsubmit = async e => {
    e.preventDefault();
    const v = values();
    if (!v.title) { E.title.focus(); toast('Escribe un título para el pull request.', 'err'); return; }
    if (v.source === v.target && v.fromRemote === v.toRemote) { toast('La rama de origen y la de destino son la misma.', 'err'); return; }
    const sb = $('.prd-create', dlg);
    sb.disabled = true; sb.textContent = 'Creando…';
    try {
      const r = await window.api.action(t.path, 'createPullRequest', { ...v, profileId: state.profileId });
      loadPrs(t, true);
      close();
      if (r.created) {
        toast(`Pull request${r.number ? ' #' + r.number : ''} creado`, 'ok', r.url);
        // Lo que no se pudo aplicar (revisores, asignados, etiquetas) se muestra en un aviso que no desaparece solo.
        if (r.warnings?.length) confirmDialog(`Pull request${r.number ? ' #' + r.number : ''} creado, pero con avisos`, r.warnings.join('\n\n') + '\n\nPuedes completarlo en la web del pull request.', 'Abrir en el navegador').then(ok => ok && r.url && window.api.openExternal(r.url));
      }
      else if (r.existing) toast('Ya existe un pull request para esta rama', '', r.url);
      else toast('Se abrió el navegador para terminar de crear el pull request', 'ok', r.url);
      refresh(t, true);
    } catch (err) {
      toast(cleanErr(err), 'err');
      sb.disabled = false; sb.textContent = 'Crear pull request';
    }
  };
}
