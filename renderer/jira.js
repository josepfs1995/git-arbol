// Tareas de Jira en la barra lateral y creación de ramas a partir de un ticket.

const JIRA_BUG = /bug|defect|error|incidenc|fallo/i;

// Proyectos de Jira que usa el repositorio, deducidos de las ramas y los mensajes de commit.
function jiraGuessProjects(d) {
  const count = new Map();
  const texts = [...d.branches.local.map(b => b.name), ...d.branches.remote.map(r => r.branch), ...d.commits.slice(0, 400).map(c => c.subject)];
  for (const k of texts.join(' ').match(JIRA_RE) || []) {
    if (NOT_JIRA.test(k)) continue;
    const p = k.split('-')[0];
    count.set(p, (count.get(p) || 0) + 1);
  }
  return [...count].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([p]) => p);
}
const jiraCfgOf = t => ((settings.jira ||= {})[t.path] ||= {});

async function loadJira(t = tab(), force = false) {
  if (!t?.data) return;
  if (!force && t.jira && (t.jira.state === 'loading' || Date.now() - t.jira.at < 180e3)) return;
  const cfg = jiraCfgOf(t), mode = cfg.mode || 'unassigned';
  const sig = `${mode}|${cfg.board?.id || ''}|${cfg.sprintOnly ? 1 : 0}|${(cfg.projects || []).join(',')}`;
  const prev = t.jira?.mode === sig ? t.jira.data : null;
  t.jira = { state: 'loading', at: Date.now(), data: prev, mode: sig };
  if (t === tab()) renderSidebar();
  try {
    const data = await window.api.jiraSearch(state.profileId, { mode, board: cfg.board?.id, sprintOnly: !!cfg.sprintOnly, projects: cfg.projects || [] });
    t.jira = { state: 'ok', at: Date.now(), data, mode: sig };
    // Proyectos vistos en este tablero, para ofrecerlos como filtro aunque luego se filtre.
    const seen = new Set([...(cfg.knownProjects || []), ...(data.issues || []).map(i => i.key.split('-')[0])]);
    const known = [...seen].sort();
    if (known.join() !== (cfg.knownProjects || []).join()) { cfg.knownProjects = known; persist(); }
  } catch (e) {
    t.jira = { state: 'error', at: Date.now(), error: cleanErr(e), data: prev, mode: sig };
  }
  if (t === tab()) renderSidebar();
}

// Rama local o remota que ya menciona la clave del ticket.
function branchForKey(d, key) {
  const re = new RegExp(`(^|[^A-Z0-9])${key}(?![0-9])`, 'i');
  return d.branches.local.find(b => re.test(b.name))?.name || d.branches.remote.find(r => re.test(r.branch))?.name || null;
}

function jiraSection() {
  const t = tab(), d = t.data, st = t.jira, cfg = jiraCfgOf(t);
  const mode = cfg.mode || 'unassigned';
  const all = st?.data?.issues || [];
  const list = all.filter(i => !searchText || `${i.key} ${i.summary} ${i.type || ''} ${i.status || ''}`.toLowerCase().includes(searchText));
  const btns = `<button class="sec-btn" data-jira-cfg title="Elegir el tablero de Jira de este repositorio">${icon('gear', 13)}</button>
    <button class="sec-btn" data-jira-reload title="Recargar tareas de Jira">${icon('refresh', 13)}</button>`;
  const sec = section('jira', 'Jira', 'ticket', st?.data?.connected ? list.length : st?.data ? '' : '…', box => {
    const msg = (html, onClick, cls = '') => {
      const el = h(`<div class="side-empty ${cls}" ${onClick ? 'style="cursor:pointer;font-style:normal"' : ''}>${html}</div>`);
      if (onClick) el.onclick = onClick;
      box.appendChild(el);
    };
    if (st?.data && !st.data.connected) {
      return msg(`${icon('plus', 12)} Conectar <b>Jira</b> en el perfil "${esc(profile()?.name || '')}" para ver las tareas`, () => integrationsDialog(state.profileId, 'jira-cloud'), 'pr-connect');
    }
    if (!cfg.board) {
      return msg(`${icon('ticket', 12)} <b>Elige el tablero de Jira</b> de este repositorio para ver sus tareas`, () => jiraBoardDlg(t), 'pr-connect');
    }
    const bar = h(`<div class="jr-bar"><button data-m="unassigned">Sin asignar</button><button data-m="mine">Mías</button><button data-m="all" title="Todas las tareas abiertas del tablero, de cualquier persona">Todas</button>
      <span class="jr-proj" title="Tablero: ${esc(cfg.board.name)}${cfg.sprintOnly ? ' (sprint activo)' : ''} — clic para cambiar">${esc(cfg.board.name)}${cfg.sprintOnly ? ' · sprint' : ''}</span></div>`);
    $$('[data-m]', bar).forEach(b => {
      b.classList.toggle('on', b.dataset.m === mode);
      b.onclick = e => { e.stopPropagation(); if (cfg.mode === b.dataset.m) return; cfg.mode = b.dataset.m; persist(); loadJira(t, true); };
    });
    $('.jr-proj', bar).onclick = () => jiraBoardDlg(t);
    box.appendChild(bar);
    // Filtro por proyecto (se guarda por repositorio).
    const known = [...new Set([...(cfg.knownProjects || []), ...(cfg.projects || [])])].sort();
    if (known.length > 1 || cfg.projects?.length) {
      const sel = new Set(cfg.projects || []);
      const pf = h(`<div class="jr-pf" title="Filtrar por proyecto (se guarda para este repositorio)"><button data-p="" class="${sel.size ? '' : 'on'}">Todos</button>
        ${known.map(p => `<button data-p="${esc(p)}" class="${sel.has(p) ? 'on' : ''}">${esc(p)}</button>`).join('')}</div>`);
      $$('button', pf).forEach(b => {
        b.onclick = e => {
          e.stopPropagation();
          const p = b.dataset.p;
          if (!p) sel.clear();
          else if (e.ctrlKey || e.metaKey) sel.has(p) ? sel.delete(p) : sel.add(p);
          else if (sel.size === 1 && sel.has(p)) sel.clear();
          else { sel.clear(); sel.add(p); }
          cfg.projects = [...sel]; persist(); loadJira(t, true);
        };
        if (b.dataset.p) b.title = `Ver solo ${b.dataset.p} · Ctrl+clic para elegir varios`;
      });
      box.appendChild(pf);
    }
    if (!st || (st.state === 'loading' && !st.data)) return msg('Cargando tareas…');
    if (st.state === 'error') msg(`${esc(st.error)}<br><u>Reintentar</u>`, () => loadJira(t, true), 'pr-err');
    if (st.data && !all.length && st.state !== 'error') msg(mode === 'mine' ? 'No tienes tareas abiertas en este tablero.' : mode === 'all' ? 'No hay tareas abiertas en este tablero.' : 'No hay tareas sin asignar en este tablero.');
    // Si el filtro es una clave de Jira que no está en la lista, se ofrece abrirla igual.
    const typed = (searchText || '').trim().toUpperCase();
    if (/^[A-Z][A-Z0-9_]*-\d+$/.test(typed) && !all.some(i => i.key === typed)) {
      msg(`${icon('ticket', 12)} Abrir <b>${esc(typed)}</b> (no está en esta lista)`, () => openJiraCard(typed), 'pr-connect');
    } else if (st.data && all.length && !list.length && searchText) msg(`Ninguna tarea coincide. ${mode !== 'all' ? 'Prueba en «Todas».' : ''}`);
    for (const i of list) {
      const br = branchForKey(d, i.key);
      const bug = JIRA_BUG.test(i.type || '');
      const el = sideItem({
        ico: `<span class="jr-type ${bug ? 'bug' : i.subtask ? 'sub' : ''}" title="${esc(i.type || '')}"></span>`,
        name: i.key, sub: mode === 'all' && i.assignee ? `${i.summary} · ${i.assignee}` : i.summary,
        meta: `${br ? `<span class="jr-br" title="Ya tiene rama: ${esc(br)}">${icon('branch', 12)}</span>` : ''}<span class="jr-st ${esc(i.statusColor || '')}" title="${esc(i.status || '')}"></span>`,
        title: `${i.key} · ${i.type || ''} · ${i.status || ''}${i.priority ? ' · prioridad ' + i.priority : ''}\nAsignada a: ${i.assignee || 'nadie'}\n${i.summary}${br ? '\nRama: ' + br : ''}\n\nClic: ver la tarjeta · Doble clic: crear rama`,
        acts: [br ? ['Ir a rama', () => goToBranch(br), `Cambiar a ${br}`] : ['Rama', () => branchFromIssue(i), 'Crear una rama para atender esta tarea']],
        onClick: () => openJiraCard(i.key),
        onDbl: () => (br ? goToBranch(br) : branchFromIssue(i)),
        onCtx: e => menu(e, [
          { head: i.key },
          [icon('eye', 14) + 'Ver la tarjeta', () => openJiraCard(i.key)],
          br ? [icon('check', 14) + `Cambiar a ${br}`, () => goToBranch(br)] : null,
          [icon('sparkle', 14) + 'Atender con IA…', () => attendIssueByKey(i.key)],
          [icon('branch', 14) + 'Crear rama para esta tarea…', () => branchFromIssue(i)],
          !i.assignee ? [icon('plus', 14) + 'Asignármela', () => assignMe(i.key)] : null,
          '-',
          [icon('file', 14) + 'Copiar clave', () => { navigator.clipboard.writeText(i.key); toast(`${i.key} copiado`, 'ok'); }],
          [icon('external', 14) + 'Abrir en Jira', () => window.api.openExternal(i.url)],
        ].filter(Boolean)),
      });
      box.appendChild(el);
    }
  }, btns);
  $('[data-jira-reload]', sec).onclick = e => { e.stopPropagation(); loadJira(t, true); };
  $('[data-jira-cfg]', sec).onclick = e => { e.stopPropagation(); jiraBoardDlg(t); };
  return sec;
}

async function goToBranch(name) {
  const d = tab().data;
  const local = d.branches.local.find(b => b.name === name);
  if (local) return checkout(name);
  const r = d.branches.remote.find(x => x.name === name);
  if (r) return checkoutRemote(r);
}

async function assignMe(key) {
  try {
    const who = await window.api.jiraAssignMe(state.profileId, key);
    toast(`${key} asignada a ${who}`, 'ok');
    loadJira(tab(), true);
  } catch (e) { toast(cleanErr(e), 'err'); }
}

async function openJiraCard(key) {
  try {
    const r = await window.api.jiraIssues(state.profileId, [key]);
    const i = r.issues?.[0];
    if (!i) throw new Error(`No se encontró ${key} en Jira.`);
    if (i.error) throw new Error(i.error);
    jiraCard(i);
  } catch (e) { toast(cleanErr(e), 'err'); }
}

// Elegir el tablero de Jira de este repositorio (solo se ven las tareas de ese tablero).
function jiraBoardDlg(t) {
  const cfg = jiraCfgOf(t);
  const guess = jiraGuessProjects(t.data);
  let boards = [], sel = cfg.board || null, timer = 0;
  const dlg = h(`<form class="dialog jbd-dlg"><h3>${icon('ticket', 18)} Tablero de Jira de este repositorio</h3>
    <div class="note">Solo se mostrarán las tareas del tablero que elijas para <b>${esc(t.path.split(/[\\/]/).pop())}</b>.</div>
    <div class="jbd-search">${icon('search', 14)}<input type="text" name="q" spellcheck="false" placeholder="Buscar tablero por nombre…"/></div>
    <div class="jbd-list"><div class="side-empty">Cargando tableros…</div></div>
    <label class="check"><input type="checkbox" name="sprint" ${cfg.sprintOnly ? 'checked' : ''}/> Solo el sprint activo (tableros Scrum)</label>
    <div class="actions">${cfg.board ? '<button type="button" class="secondary" data-clear>Quitar tablero</button>' : ''}<span class="grow"></span>
      <button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary">Usar este tablero</button></div></form>`);
  const close = openModal(dlg);
  const list = $('.jbd-list', dlg), q = dlg.elements.q, sprint = dlg.elements.sprint;
  $('[data-cancel]', dlg).onclick = () => close();
  const clr = $('[data-clear]', dlg);
  if (clr) clr.onclick = () => { delete cfg.board; persist(); close(); loadJira(t, true); };
  const draw = () => {
    list.innerHTML = '';
    if (!boards.length) { list.appendChild(h(`<div class="side-empty">${q.value.trim() ? 'Ningún tablero coincide.' : 'No hay tableros visibles con tu usuario.'}</div>`)); return; }
    for (const b of boards) {
      const el = h(`<div class="jbd-item ${sel?.id === b.id ? 'on' : ''}"><span class="jbd-type ${esc(b.type || '')}">${esc(b.type === 'scrum' ? 'Scrum' : b.type === 'kanban' ? 'Kanban' : b.type || '')}</span>
        <b>${esc(b.name)}</b><span class="jbd-proj">${esc([b.project, b.projectName].filter(Boolean).join(' · '))}</span></div>`);
      el.onclick = () => { sel = b; if (b.type !== 'scrum') sprint.checked = false; sprint.disabled = b.type !== 'scrum'; draw(); };
      el.ondblclick = () => dlg.requestSubmit();
      list.appendChild(el);
    }
  };
  const fetchBoards = async () => {
    const name = q.value.trim();
    try {
      const r = await window.api.jiraBoards(state.profileId, { name, projects: name ? [] : guess });
      if (q.value.trim() !== name) return;
      boards = r;
      if (sel && !boards.some(b => b.id === sel.id) && !name) boards.unshift(sel);
      draw();
    } catch (e) { list.innerHTML = `<div class="side-empty pr-err">${esc(cleanErr(e))}</div>`; }
  };
  q.oninput = () => { clearTimeout(timer); timer = setTimeout(fetchBoards, 350); };
  q.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); fetchBoards(); } };
  sprint.disabled = sel ? sel.type !== 'scrum' : false;
  fetchBoards();
  setTimeout(() => q.focus(), 30);
  dlg.onsubmit = e => {
    e.preventDefault();
    if (!sel) { list.prepend(h('<div class="side-empty pr-err">Elige un tablero de la lista.</div>')); return; }
    if (cfg.board?.id !== sel.id) { delete cfg.knownProjects; delete cfg.projects; }
    cfg.board = { id: sel.id, name: sel.name, type: sel.type, project: sel.project };
    cfg.sprintOnly = sprint.checked && sel.type === 'scrum';
    persist(); close(); loadJira(t, true);
  };
}

// ---------- Nueva rama a partir de un ticket ----------
const STOP = new Set('el la los las de del en y a al un una que se por para con sin lo su sus es o the of to in for and on with from is are an'.split(' '));
function slugify(text, max = 48) {
  const words = String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(w => w && !STOP.has(w));
  let out = '';
  for (const w of words) { if ((out + '-' + w).length > max) break; out += (out ? '-' : '') + w; }
  return out;
}
// Prefijo según el tipo de tarea y las ramas que ya existen (feature/, bugfix/, fix/…).
function branchPrefix(d, isBug) {
  const names = [...d.branches.local.map(b => b.name), ...d.branches.remote.map(r => r.branch)];
  const freq = p => names.filter(n => n.toLowerCase().startsWith(p + '/')).length;
  const pick = (cands, def) => cands.map(p => [p, freq(p)]).sort((a, b) => b[1] - a[1]).find(([, n]) => n > 0)?.[0] || def;
  return isBug ? pick(['bugfix', 'fix', 'bug', 'hotfix'], 'bugfix') : pick(['feature', 'feat', 'features'], 'feature');
}
// ¿Las ramas con clave de Jira del repo llevan descripción (feature/ABC-1-texto) o solo la clave (feature/ABC-1)?
function keyOnlyStyle(d) {
  const names = [...d.branches.local.map(b => b.name), ...d.branches.remote.map(r => r.branch)].filter(n => /[A-Z][A-Z0-9]+-\d+/.test(n));
  if (names.length < 3) return false;
  const bare = names.filter(n => /[A-Z][A-Z0-9]+-\d+$/.test(n)).length;
  return bare / names.length > 0.6;
}

function branchFromIssue(i) {
  const t = tab(), d = t.data;
  const existing = branchForKey(d, i.key);
  const isBug = JIRA_BUG.test(i.type || '');
  const prefix = branchPrefix(d, isBug);
  const slug = keyOnlyStyle(d) ? '' : slugify(i.summary);
  const name = `${prefix}/${i.key}${slug ? '-' + slug : ''}`;
  const baseName = guessBaseBranch('');
  const remote = d.remotes.find(r => r.name === 'origin')?.name || d.remotes[0]?.name;
  const remoteBase = remote && d.branches.remote.find(r => r.name === `${remote}/${baseName}`);
  const defBase = remoteBase ? remoteBase.name : baseName;
  const bases = [...new Set([...d.branches.remote.map(r => r.name), ...d.branches.local.map(b => b.name)])];
  const n = d.status.total, cur = d.branches.local.find(b => b.current)?.name || 'HEAD';
  const dlg = h(`<form class="dialog jb-dlg"><h3>${icon('branch', 18)} Nueva rama para ${esc(i.key)}</h3>
    <div class="jb-issue"><span class="jira ${esc(i.statusColor || '')}"><b>${esc(i.key)}</b><span class="js">${esc(i.status || '')}</span></span><span>${esc(i.summary || '')}</span></div>
    ${existing ? `<div class="note jb-warn">Ya existe una rama para esta tarea: <b>${esc(existing)}</b>. <a data-goto>Cambiar a ella</a></div>` : ''}
    <label>Nombre de la rama</label><input type="text" name="name" spellcheck="false" value="${esc(name)}"/>
    <div class="jb-err"></div>
    <label>Crear desde</label><input type="text" name="base" list="jb-bases" spellcheck="false" value="${esc(defBase)}"/><datalist id="jb-bases">${bases.map(b => `<option value="${esc(b)}">`).join('')}</datalist>
    <label class="check"><input type="checkbox" name="fetch" ${remoteBase ? 'checked' : ''}/> Traer antes la última versión de la base desde el remoto</label>
    ${i.assignee ? '' : '<label class="check"><input type="checkbox" name="assign" checked/> Asignarme la tarea en Jira</label>'}
    ${n ? `<div class="nb-opts"><div class="note" style="margin:10px 0 6px">Tienes <b>${n}</b> cambio(s) sin confirmar en <b>${esc(cur)}</b>. Se guardarán en un stash antes de cambiar:</div>
      <label class="check"><input type="radio" name="carry" value="stash" checked/> Dejarlos guardados en el stash</label>
      <label class="check"><input type="radio" name="carry" value="carry"/> Llevarlos a la nueva rama (stash y luego pop)</label></div>` : ''}
    <div class="actions"><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary">${icon('branch', 14)} Crear y cambiar</button></div></form>`);
  const close = openModal(dlg);
  $('[data-cancel]', dlg).onclick = () => close();
  const go = $('[data-goto]', dlg);
  if (go) go.onclick = () => { close(); goToBranch(existing); };
  const f = dlg.elements, err = $('.jb-err', dlg);
  const syncFetch = () => {
    const isRemote = d.branches.remote.some(r => r.name === f.base.value.trim());
    f.fetch.disabled = !isRemote; if (!isRemote) f.fetch.checked = false;
  };
  f.base.oninput = syncFetch; syncFetch();
  const valid = v => v && !/[\s~^:?*[\\]|\.\.|@\{|\/\/|^\/|\/$|\.lock$|\.$/.test(v);
  dlg.onsubmit = async e => {
    e.preventDefault();
    const nm = f.name.value.trim(), base = f.base.value.trim();
    if (!valid(nm)) { err.textContent = 'Nombre de rama no válido (sin espacios ni ~ ^ : ? * [ \\ ..).'; f.name.focus(); return; }
    if (d.branches.local.some(b => b.name === nm)) { err.textContent = `Ya existe la rama local ${nm}.`; f.name.focus(); return; }
    if (!bases.includes(base)) { err.textContent = `No existe la rama ${base}.`; f.base.focus(); return; }
    const remoteRef = d.branches.remote.find(r => r.name === base);
    const fetchFrom = f.fetch.checked && remoteRef ? { remote: base.slice(0, base.indexOf('/')), branch: remoteRef.branch } : null;
    const carry = n ? f.carry.value === 'carry' : false;
    const assign = f.assign?.checked;
    close();
    const ok = await run('branchWithStash', { name: nm, from: base, carry, fetchFrom, noTrack: true }, '');
    if (ok) {
      // Se guarda el vínculo rama -> tarea (si luego se renombra la rama, se sigue viendo su tarea).
      await window.api.action(t.path, 'setBranchJira', { name: nm, key: i.key }).catch(() => {});
      await refresh(t);
    }
    if (ok && assign) await assignMe(i.key);
  };
}

// ---------- Tarea de Jira de la rama actual (barra superior y panel de cambios) ----------
const jiraInfo = new Map();
function jiraBrief(key) {
  const hit = jiraInfo.get(key);
  if (hit && Date.now() - hit.at < 120e3) return hit.p;
  const p = window.api.jiraIssues(state.profileId, [key])
    .then(r => (r.connected ? r.issues.find(i => i.key === key && !i.error) || null : null)).catch(() => null);
  jiraInfo.set(key, { at: Date.now(), p });
  return p;
}
function jiraChip(key, cls = '') {
  const el = h(`<a class="jira ${cls}" title="Tarea de Jira de esta rama · clic para ver la tarjeta"><b>${esc(key)}</b><span class="js">…</span><span class="jt"></span></a>`);
  el.onclick = e => { e.preventDefault(); e.stopPropagation(); openJiraCard(key); };
  jiraBrief(key).then(i => {
    if (!i) { $('.js', el).textContent = ''; return; }
    if (i.statusColor) el.classList.add(i.statusColor);
    $('.js', el).textContent = i.status || '';
    $('.jt', el).textContent = i.summary || '';
    el.title = `${i.key} · ${i.status || ''}\n${i.summary || ''}\n\nClic: ver la tarjeta`;
  });
  return el;
}
function renderTbJira(cur) {
  const box = $('#tb-jira');
  if (!box) return;
  const key = cur?.jira || '';
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.innerHTML = '';
  box.classList.toggle('hidden', !key);
  if (key) box.appendChild(jiraChip(key, 'tb'));
}

// ---------- Atender una tarea con un agente de IA ----------
const AGENTS = {
  vscode: { name: 'VS Code · Copilot Chat', desc: 'Abre el proyecto en VS Code y un chat nuevo en modo agente con la tarea pegada' },
  copilot: { name: 'GitHub Copilot CLI', desc: 'Abre una terminal en el proyecto con una sesión interactiva de Copilot' },
  claude: { name: 'Claude Code', desc: 'Abre una terminal en el proyecto con una sesión interactiva de Claude Code' },
};
function proposeBranch(i) {
  const d = tab().data;
  const prefix = branchPrefix(d, JIRA_BUG.test(i.type || ''));
  const slug = keyOnlyStyle(d) ? '' : slugify(i.summary);
  const baseName = guessBaseBranch('');
  const remote = d.remotes.find(r => r.name === 'origin')?.name || d.remotes[0]?.name;
  const rb = remote && d.branches.remote.find(r => r.name === `${remote}/${baseName}`);
  return { name: `${prefix}/${i.key}${slug ? '-' + slug : ''}`, base: rb ? rb.name : baseName, fetchFrom: rb ? { remote, branch: rb.branch } : null };
}
function attendPrompt(i, branch) {
  return `Atiende la tarea de Jira ${i.key} en este repositorio${branch ? ` (rama actual: ${branch})` : ''}.

1. Lee la tarea completa (abajo) y las imágenes adjuntas si las hay.
2. Busca y revisa el código relacionado en el proyecto.
3. Propón un plan breve y después implementa los cambios siguiendo las convenciones del proyecto.
4. Si algo de la tarea no está claro, pregúntame antes de suponer.
No hagas commit ni push sin que te lo pida.

---
${jiraPlain(i)}`;
}

async function attendIssue(i) {
  const t = tab();
  if (!t?.data) return toast('Abre primero el repositorio donde quieres atender la tarea.', 'err');
  const d = t.data, cur = d.branches.local.find(b => b.current);
  const onIt = cur?.jira === i.key;
  const existing = branchForKey(d, i.key);
  const dirty = d.status.total;
  const dlg = h(`<form class="dialog at-dlg"><h3>${icon('sparkle', 18)} Atender ${esc(i.key)} con IA</h3>
    <div class="jb-issue"><span class="jira ${esc(i.statusColor || '')}"><b>${esc(i.key)}</b><span class="js">${esc(i.status || '')}</span></span><span>${esc(i.summary || '')}</span></div>
    <label>Agente</label><div class="at-agents"><div class="side-empty">Buscando agentes instalados…</div></div>
    ${t.ospec?.enabled ? `<label class="check at-os"><input type="checkbox" name="os" ${settings.attendOpenspec === false ? '' : 'checked'}/> <span><b>Usar OpenSpec</b>: crear primero la propuesta (proposal, design, tasks) sin programar; después la implementas con «Implementar con IA» desde la sección OpenSpec.</span></label>` : ''}
    <label>Rama</label><div class="at-branch"></div>
    <label>Prompt <small>(puedes editarlo)</small></label><textarea name="prompt" spellcheck="false"></textarea>
    <div class="note at-osnote hidden">El comando va en la primera línea y debajo el contenido de la historia; además se adjunta como archivo <b>${esc(i.key)}.md</b> (con sus imágenes).</div>
    <div class="at-imgs note"></div>
    <div class="actions"><span class="at-msg"></span><span class="grow"></span><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary" disabled>${icon('sparkle', 14)} Atender</button></div></form>`);
  const close = openModal(dlg);
  $('[data-cancel]', dlg).onclick = () => close();
  const f = dlg.elements, msg = $('.at-msg', dlg), go = $('button[type=submit]', dlg);
  // Rama
  const br = $('.at-branch', dlg);
  const prop = proposeBranch(i);
  let branchMode = 'current';
  if (onIt) br.innerHTML = `<div class="note">Ya estás en <b>${esc(cur.name)}</b>, la rama de esta tarea.</div>`;
  else {
    const opts = [];
    if (existing) opts.push(['switch', `Cambiar a <b>${esc(existing)}</b> (ya existe)`]);
    else opts.push(['create', `Crear <b>${esc(prop.name)}</b> desde <b>${esc(prop.base)}</b>`]);
    opts.push(['current', `Quedarme en <b>${esc(cur?.name || 'HEAD')}</b>`]);
    br.innerHTML = opts.map(([v, l], k) => `<label class="check"><input type="radio" name="br" value="${v}" ${k === 0 && !dirty ? 'checked' : k === opts.length - 1 && dirty ? 'checked' : ''} ${dirty && v !== 'current' ? 'disabled' : ''}/> ${l}</label>`).join('')
      + (dirty ? `<div class="note">Tienes ${dirty} cambio(s) sin confirmar: guárdalos o haz commit para cambiar de rama.</div>` : '');
  }
  const branchName = () => (onIt ? cur.name : branchMode === 'create' ? prop.name : branchMode === 'switch' ? existing : cur?.name);
  const useOs = () => !!f.os?.checked;
  const setPrompt = () => {
    if (f.prompt.dataset.edited) return;
    // OpenSpec: una sola línea "/opsx-propose <qué se necesita>"; la tarea completa va como archivo adjunto.
    f.prompt.value = useOs()
      ? `${ospecLead('propose', f.agent?.value || settings.attendAgent, `${String(i.summary || '').replace(/^\s*(\[[^\]]*\]\s*)+/, '').trim()} (tarea de Jira ${i.key})`)}\n\nCrea solo los artefactos de planificación (proposal, design, specs y tasks), sin implementar.${branchName() ? ` Rama actual: ${branchName()}.` : ''} Contenido de la historia de usuario:\n\n${jiraPlain(i)}`
      : attendPrompt(i, branchName());
    const note = $('.at-osnote', dlg);
    if (note) note.classList.toggle('hidden', !useOs());
  };
  if (f.os) f.os.onchange = () => { settings.attendOpenspec = f.os.checked; persist(); setPrompt(); };
  $$('input[name=br]', dlg).forEach(r => { r.onchange = () => { branchMode = r.value; setPrompt(); }; if (r.checked) branchMode = r.value; });
  f.prompt.oninput = () => { f.prompt.dataset.edited = '1'; };
  setPrompt();
  setTimeout(() => { f.prompt.scrollTop = 0; f.prompt.setSelectionRange(0, 0); go.focus(); }, 40);
  // Imágenes adjuntas: se descargan para pasárselas al agente.
  const imgsAtt = (i.attachments || []).filter(a => /^image\//.test(a.mime || '') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(a.name)).slice(0, 8);
  const images = [];
  const imgNote = $('.at-imgs', dlg);
  if (imgsAtt.length) {
    imgNote.textContent = `Descargando ${imgsAtt.length} imagen(es) adjunta(s)…`;
    Promise.all(imgsAtt.map(a => window.api.jiraAttachment(state.profileId, a.id).then(data => images.push({ name: a.name, data })).catch(() => {})))
      .then(() => { imgNote.textContent = images.length ? `Se adjuntarán ${images.length} imagen(es) de la tarea.` : 'No se pudieron descargar las imágenes adjuntas.'; });
  } else imgNote.remove();
  // Agentes instalados
  const box = $('.at-agents', dlg);
  const found = await window.api.aiAgents().catch(() => ({}));
  const avail = Object.keys(AGENTS).filter(k => found[k]);
  if (!avail.length) { box.innerHTML = '<div class="side-empty pr-err">No se encontró VS Code, la CLI de Copilot ni Claude Code.</div>'; return; }
  const pref = avail.includes(settings.attendAgent) ? settings.attendAgent : avail[0];
  box.innerHTML = Object.entries(AGENTS).map(([k, a]) => `<label class="at-agent ${found[k] ? '' : 'off'}"><input type="radio" name="agent" value="${k}" ${k === pref ? 'checked' : ''} ${found[k] ? '' : 'disabled'}/>
    <span><b>${esc(a.name)}</b><small>${found[k] ? esc(a.desc) : 'No instalado'}</small></span></label>`).join('');
  $$('input[name=agent]', dlg).forEach(r => { r.onchange = setPrompt; });
  setPrompt();
  go.disabled = false;
  dlg.onsubmit = async e => {
    e.preventDefault();
    const agent = f.agent.value;
    settings.attendAgent = agent; persist();
    go.disabled = true; msg.textContent = 'Preparando…';
    try {
      if (!onIt && branchMode === 'create') {
        msg.textContent = `Creando ${prop.name}…`;
        await window.api.action(t.path, 'branchWithStash', { name: prop.name, from: prop.base, carry: false, fetchFrom: prop.fetchFrom, noTrack: true });
        await window.api.action(t.path, 'setBranchJira', { name: prop.name, key: i.key }).catch(() => {});
      } else if (!onIt && branchMode === 'switch') {
        msg.textContent = `Cambiando a ${existing}…`;
        const r = d.branches.remote.find(x => x.name === existing);
        if (r && !d.branches.local.some(b => b.name === r.branch)) await window.api.action(t.path, 'checkoutRemote', { remoteBranch: r.name, localName: r.branch });
        else await window.api.action(t.path, 'checkout', { branch: r ? r.branch : existing });
      }
      msg.textContent = `Abriendo ${AGENTS[agent].name}…`;
      const ctx = useOs() ? `Tarea de Jira que hay que planificar con OpenSpec${branchName() ? ` (rama actual: ${branchName()})` : ''}. Úsala como requisito; crea solo los artefactos de planificación, sin implementar.\n\n${jiraPlain(i)}` : '';
      const r = await window.api.action(t.path, 'attendIssue', { agent, key: i.key, prompt: f.prompt.value, context: ctx, images });
      close();
      toast(`${i.key} enviada a ${AGENTS[agent].name}\nTarea guardada en ${r.file}`, 'ok');
      refresh(t);
      if (useOs()) setTimeout(() => loadOpenspec(t, true), 30000);
    } catch (err) { msg.textContent = cleanErr(err); go.disabled = false; refresh(t); }
  };
}
async function attendIssueByKey(key) {
  try {
    const r = await window.api.jiraIssues(state.profileId, [key]);
    const i = r.issues?.find(x => x.key === key && !x.error);
    if (!i) throw new Error(`No se pudo leer ${key} de Jira.`);
    attendIssue(i);
  } catch (e) { toast(cleanErr(e), 'err'); }
}
