// ======================================================================
// GitHub Actions: ejecuciones recientes, lanzar workflows (workflow_dispatch), reejecutar y cancelar
// ======================================================================
const GHA_ACTIVE = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);
const ghaState = r => (GHA_ACTIVE.has(r.status) ? 'run' : r.conclusion === 'success' ? 'ok' : ['failure', 'timed_out', 'startup_failure'].includes(r.conclusion) ? 'err' : r.conclusion === 'action_required' ? 'warn' : 'off');
const GHA_LABEL = { run: 'En curso', ok: 'Correcto', err: 'Falló', warn: 'Requiere acción', off: 'Cancelado / omitido' };
const ghaDot = (r, title) => `<span class="gha-dot ${ghaState(r)}" title="${esc(title || GHA_LABEL[ghaState(r)] + (r.conclusion ? ` (${r.conclusion})` : r.status ? ` (${r.status})` : ''))}">${ghaState(r) === 'ok' ? icon('check', 11) : ghaState(r) === 'err' ? icon('close', 10) : ''}</span>`;
const ghaWhen = iso => (iso ? relDate(new Date(iso).getTime()) : '');

async function loadActions(t = tab(), force = false) {
  if (!t?.data) return;
  if (!force && t.gha && (t.gha.state === 'loading' || Date.now() - t.gha.at < 60e3)) return;
  const prev = t.gha?.data;
  t.gha = { state: 'loading', at: Date.now(), data: prev };
  try {
    const cur = t.data.branches.local.find(b => b.current)?.name;
    const data = await window.api.ghaList(state.profileId, t.path, { branch: settings.ghaOnlyBranch && cur ? cur : '' });
    t.gha = { state: 'ok', at: Date.now(), data };
  } catch (e) {
    t.gha = { state: 'error', at: Date.now(), error: cleanErr(e), data: prev };
  }
  if (t === tab()) renderSidebar();
  // Mientras haya ejecuciones en curso, se refresca solo cada 10 s (solo la pestaña activa).
  clearTimeout(t.ghaTimer);
  if (t.gha.data?.runs?.some(r => ghaState(r) === 'run')) t.ghaTimer = setTimeout(() => { if (t === tab()) loadActions(t, true); }, 10000);
}

function actionsSection() {
  const t = tab(), st = t?.gha, d = st?.data;
  if (!d || d.unsupported) return null;
  const runs = (d.runs || []).filter(r => !searchText || `${r.name} ${r.title} ${r.branch} ${r.actor}`.toLowerCase().includes(searchText)).slice(0, 12);
  const btns = `<button class="sec-btn" data-gha-run title="Ejecutar un workflow">${icon('play', 13)}</button>
    <button class="sec-btn" data-gha-reload title="Recargar ejecuciones">${icon('refresh', 13)}</button>`;
  const running = (d.runs || []).filter(r => ghaState(r) === 'run').length;
  const sec = section('actions', 'Actions', 'play', running ? `${running} ▶` : runs.length, box => {
    const msg = (html, onClick, cls = '') => {
      const el = h(`<div class="side-empty ${cls}" ${onClick ? 'style="cursor:pointer;font-style:normal"' : ''}>${html}</div>`);
      if (onClick) el.onclick = onClick;
      box.appendChild(el);
    };
    if (d.needs) return msg(`${icon('plus', 12)} Conectar <b>GitHub</b> en el perfil "${esc(profile()?.name || '')}" para ver los Actions`, () => integrationsDialog(state.profileId, 'github'), 'pr-connect');
    if (d.noAccess) return msg(esc(d.error), null, 'pr-err');
    const cur = t.data.branches.local.find(b => b.current)?.name;
    const bar = h(`<div class="jr-bar gha-bar"><button data-all class="${settings.ghaOnlyBranch ? '' : 'on'}">Todas</button><button data-mine class="${settings.ghaOnlyBranch ? 'on' : ''}" title="Solo las ejecuciones de ${esc(cur || 'la rama actual')}">Esta rama</button>
      <span class="jr-proj" title="Abrir Actions en GitHub">${icon('external', 11)} GitHub</span></div>`);
    $('[data-all]', bar).onclick = e => { e.stopPropagation(); if (!settings.ghaOnlyBranch) return; settings.ghaOnlyBranch = false; persist(); loadActions(t, true); };
    $('[data-mine]', bar).onclick = e => { e.stopPropagation(); if (settings.ghaOnlyBranch) return; settings.ghaOnlyBranch = true; persist(); loadActions(t, true); };
    $('.jr-proj', bar).onclick = () => window.api.openExternal(d.web);
    box.appendChild(bar);
    if (st.state === 'error') msg(`${esc(st.error)}<br><u>Reintentar</u>`, () => loadActions(t, true), 'pr-err');
    if (!runs.length && st.state !== 'error') msg(searchText ? 'Ninguna ejecución coincide' : 'No hay ejecuciones recientes');
    for (const r of runs) {
      box.appendChild(sideItem({
        ico: ghaDot(r),
        name: `${r.name} #${r.number}`,
        sub: `${r.branch || ''}${r.title ? ' · ' + r.title : ''}`,
        meta: `<span class="gha-when">${esc(ghaWhen(r.created))}</span>`,
        title: `${r.name} #${r.number}${r.attempt > 1 ? ` (intento ${r.attempt})` : ''}\n${GHA_LABEL[ghaState(r)]}${r.conclusion ? ' · ' + r.conclusion : ''}\nRama: ${r.branch} · ${r.event} · ${r.actor}\n${r.title}\n\nClic: ver jobs y pasos`,
        acts: ghaState(r) === 'run' ? [['Cancelar', () => ghaDo(t, { op: 'cancel', runId: r.id }, 'Cancelación solicitada')]] : ghaState(r) === 'err' ? [['Reintentar', () => ghaDo(t, { op: 'rerunFailed', runId: r.id }, 'Reejecutando los jobs fallidos')]] : [],
        onClick: () => ghaRunDlg(r),
        onCtx: e => menu(e, [
          { head: `${r.name} #${r.number}` },
          [icon('eye', 14) + 'Ver jobs y pasos', () => ghaRunDlg(r)],
          [icon('external', 14) + 'Abrir en GitHub', () => window.api.openExternal(r.url)],
          '-',
          ghaState(r) === 'run' ? [icon('close', 14) + 'Cancelar', () => ghaDo(t, { op: 'cancel', runId: r.id }, 'Cancelación solicitada')] : null,
          ghaState(r) !== 'run' ? [icon('refresh', 14) + 'Reejecutar todo', () => ghaDo(t, { op: 'rerun', runId: r.id }, 'Reejecución solicitada')] : null,
          ghaState(r) === 'err' ? [icon('refresh', 14) + 'Reejecutar solo los jobs fallidos', () => ghaDo(t, { op: 'rerunFailed', runId: r.id }, 'Reejecutando los jobs fallidos')] : null,
          [icon('play', 14) + `Ejecutar ${r.name} de nuevo…`, () => ghaDispatchDlg(r.workflowId)],
        ].filter(Boolean)),
      }));
    }
  }, btns);
  $('[data-gha-reload]', sec).onclick = e => { e.stopPropagation(); loadActions(t, true); };
  $('[data-gha-run]', sec).onclick = e => { e.stopPropagation(); ghaDispatchDlg(); };
  return sec;
}

async function ghaDo(t, args, okMsg) {
  try {
    await window.api.ghaDo(state.profileId, t.path, args);
    toast(okMsg, 'ok');
    setTimeout(() => loadActions(t, true), 2500);
  } catch (e) { toast(cleanErr(e), 'err'); }
}

// ---------- Ejecutar un workflow (workflow_dispatch) ----------
async function ghaDispatchDlg(preselect) {
  const t = tab();
  if (!t?.data) return;
  if (!t.gha?.data?.workflows) await loadActions(t, true);
  const d = t.gha?.data;
  if (!d?.workflows) return toast(d?.needs ? 'Conecta GitHub en las integraciones del perfil para usar Actions.' : (d?.error || t.gha?.error || 'No se pudieron leer los workflows.'), 'err');
  const meta = await window.api.action(t.path, 'workflowsMeta', { paths: d.workflows.map(w => w.path) }).catch(() => ({}));
  const all = d.workflows.filter(w => w.state === 'active').map(w => ({ ...w, meta: meta[w.path] }));
  const runnable = all.filter(w => w.meta?.dispatch);
  if (!runnable.length) return toast('Ningún workflow de este repositorio se puede ejecutar a mano (no tienen "workflow_dispatch"), o no están en tu copia local.', 'err');
  const cur = t.data.branches.local.find(b => b.current);
  const remoteBranches = [...new Set(t.data.branches.remote.filter(r => !/\/HEAD$/.test(r.name)).map(r => r.branch))].sort();
  const defRef = cur && remoteBranches.includes(cur.name) ? cur.name : (remoteBranches.find(b => /^(main|master|develop)$/.test(b)) || remoteBranches[0] || '');
  const first = runnable.find(w => w.id === preselect) || runnable[0];
  const dlg = h(`<form class="dialog gha-dlg"><h3>${icon('play', 16)} Ejecutar workflow</h3>
    <label>Workflow</label><select name="wf">${runnable.map(w => `<option value="${w.id}" ${w.id === first.id ? 'selected' : ''}>${esc(w.name)} — ${esc(w.path.split('/').pop())}</option>`).join('')}</select>
    <label>Rama</label><select name="ref">${remoteBranches.map(b => `<option ${b === defRef ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select>
    ${cur && !remoteBranches.includes(cur.name) ? `<div class="note">Tu rama <b>${esc(cur.name)}</b> no está en el remoto: haz push para poder ejecutarla.</div>` : ''}
    <div class="gha-inputs"></div>
    <div class="note gha-note">El workflow se ejecuta con la versión del archivo que hay en la rama elegida en GitHub.</div>
    <div class="actions"><span class="at-msg"></span><span class="grow"></span><button type="button" class="secondary" data-no>Cancelar</button><button class="primary">${icon('play', 13)} Ejecutar</button></div></form>`);
  const close = openModal(dlg);
  $('[data-no]', dlg).onclick = () => close();
  const box = $('.gha-inputs', dlg), E = dlg.elements;
  const draw = () => {
    const w = runnable.find(x => String(x.id) === E.wf.value);
    box.innerHTML = (w.meta.inputs || []).map(i => {
      const lbl = `<label>${esc(i.description || i.name)}${i.required ? ' <span class="req">*</span>' : ''} <small>${esc(i.name)}</small></label>`;
      if (i.type === 'boolean') return `<label class="check gha-bool"><input type="checkbox" data-in="${esc(i.name)}" ${/^true$/i.test(i.default) ? 'checked' : ''}/> ${esc(i.description || i.name)} <small>${esc(i.name)}</small></label>`;
      if (i.type === 'choice' && i.options.length) return lbl + `<select data-in="${esc(i.name)}">${i.options.map(o => `<option ${o === i.default ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
      return lbl + `<input data-in="${esc(i.name)}" value="${esc(i.default || '')}" ${i.type === 'number' ? 'type="number"' : ''} spellcheck="false" ${i.required ? 'required' : ''}>`;
    }).join('') || '<div class="note">Este workflow no pide parámetros.</div>';
  };
  E.wf.onchange = draw;
  draw();
  dlg.onsubmit = async e => {
    e.preventDefault();
    const inputs = {};
    $$('[data-in]', box).forEach(x => { inputs[x.dataset.in] = x.type === 'checkbox' ? x.checked : x.value; });
    const btn = $('button.primary', dlg);
    btn.disabled = true; $('.at-msg', dlg).textContent = 'Enviando a GitHub…';
    try {
      await window.api.ghaDo(state.profileId, t.path, { op: 'dispatch', workflowId: Number(E.wf.value), ref: E.ref.value, inputs });
      close();
      toast(`Workflow lanzado en ${E.ref.value}. Aparecerá en la sección Actions en unos segundos.`, 'ok');
      t.collapsed.actions = false;
      setTimeout(() => loadActions(t, true), 3000);
      setTimeout(() => loadActions(t, true), 9000);
    } catch (err) { $('.at-msg', dlg).textContent = cleanErr(err); btn.disabled = false; }
  };
}

// ---------- Detalle de una ejecución: jobs y pasos ----------
async function ghaRunDlg(run) {
  const t = tab();
  const dlg = h(`<div class="dialog gha-run"><h3>${ghaDot(run)} ${esc(run.name)} #${run.number}</h3>
    <div class="muted gha-sub"></div><div class="gha-jobs"><div class="side-empty">Cargando jobs…</div></div>
    <div class="actions"><span class="grow"></span><button class="secondary" data-web>${icon('external', 13)} Abrir en GitHub</button>
      <button class="secondary hidden" data-cancel>${icon('close', 13)} Cancelar ejecución</button>
      <button class="secondary hidden" data-failed>${icon('refresh', 13)} Reejecutar fallidos</button>
      <button class="secondary hidden" data-rerun>${icon('refresh', 13)} Reejecutar</button>
      <button class="primary" data-close>Cerrar</button></div></div>`);
  let open = true, timer;
  const close = openModal(dlg, () => { open = false; clearTimeout(timer); });
  $('[data-close]', dlg).onclick = () => close();
  $('[data-web]', dlg).onclick = () => window.api.openExternal(run.url);
  const act = (op, msg) => async () => { await ghaDo(t, { op, runId: run.id }, msg); setTimeout(() => open && load(), 3000); };
  $('[data-cancel]', dlg).onclick = act('cancel', 'Cancelación solicitada');
  $('[data-failed]', dlg).onclick = act('rerunFailed', 'Reejecutando los jobs fallidos');
  $('[data-rerun]', dlg).onclick = act('rerun', 'Reejecución solicitada');
  const load = async () => {
    let r;
    try { r = await window.api.ghaDo(state.profileId, t.path, { op: 'run', runId: run.id }); } catch (e) { $('.gha-jobs', dlg).innerHTML = `<div class="side-empty pr-err">${esc(cleanErr(e))}</div>`; return; }
    if (!open) return;
    const s = ghaState(r.run);
    $('h3', dlg).innerHTML = `${ghaDot(r.run)} ${esc(r.run.name)} #${r.run.number}${r.run.attempt > 1 ? ` <small>intento ${r.run.attempt}</small>` : ''}`;
    $('.gha-sub', dlg).textContent = `${GHA_LABEL[s]} · ${r.run.branch} · ${r.run.event} · ${r.run.actor} · ${ghaWhen(r.run.created)}${r.run.title ? ' · ' + r.run.title : ''}`;
    $('[data-cancel]', dlg).classList.toggle('hidden', s !== 'run');
    $('[data-failed]', dlg).classList.toggle('hidden', s !== 'err');
    $('[data-rerun]', dlg).classList.toggle('hidden', s === 'run');
    $('.gha-jobs', dlg).innerHTML = r.jobs.map(j => `<details class="gha-job" ${ghaState(j) !== 'ok' ? 'open' : ''}><summary>${ghaDot(j)} <b>${esc(j.name)}</b><span class="grow"></span><span class="muted">${j.started && j.completed ? Math.max(1, Math.round((new Date(j.completed) - new Date(j.started)) / 1000)) + ' s' : ''}</span></summary>
      ${j.steps.map(st => `<div class="gha-step">${ghaDot(st)} ${esc(st.name)}</div>`).join('')}</details>`).join('') || '<div class="side-empty">Sin jobs todavía.</div>';
    if (s === 'run') timer = setTimeout(() => open && load(), 5000);
    else loadActions(t, true);
  };
  load();
}
