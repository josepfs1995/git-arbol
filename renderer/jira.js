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
const jiraProjects = t => { const c = jiraCfgOf(t); return c.projects || (c.projects = jiraGuessProjects(t.data)); };

async function loadJira(t = tab(), force = false) {
  if (!t?.data) return;
  if (!force && t.jira && (t.jira.state === 'loading' || Date.now() - t.jira.at < 180e3)) return;
  const mode = jiraCfgOf(t).mode || 'unassigned';
  const prev = t.jira?.mode === mode ? t.jira.data : null;
  t.jira = { state: 'loading', at: Date.now(), data: prev, mode };
  if (t === tab()) renderSidebar();
  try {
    const data = await window.api.jiraSearch(state.profileId, { mode, projects: jiraProjects(t) });
    t.jira = { state: 'ok', at: Date.now(), data, mode };
  } catch (e) {
    t.jira = { state: 'error', at: Date.now(), error: cleanErr(e), data: prev, mode };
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
  const btns = `<button class="sec-btn" data-jira-cfg title="Proyectos de Jira de este repositorio">${icon('gear', 13)}</button>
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
    const bar = h(`<div class="jr-bar"><button data-m="unassigned">Sin asignar</button><button data-m="mine">Mías</button>
      <span class="jr-proj" title="Proyectos de Jira (clic para cambiar)">${esc(jiraProjects(t).join(', ') || 'todos los proyectos')}</span></div>`);
    $$('[data-m]', bar).forEach(b => {
      b.classList.toggle('on', b.dataset.m === mode);
      b.onclick = e => { e.stopPropagation(); if (cfg.mode === b.dataset.m) return; cfg.mode = b.dataset.m; persist(); loadJira(t, true); };
    });
    $('.jr-proj', bar).onclick = () => jiraProjectsDlg(t);
    box.appendChild(bar);
    if (!st || (st.state === 'loading' && !st.data)) return msg('Cargando tareas…');
    if (st.state === 'error') msg(`${esc(st.error)}<br><u>Reintentar</u>`, () => loadJira(t, true), 'pr-err');
    if (st.data && !all.length && st.state !== 'error') msg(mode === 'mine' ? 'No tienes tareas abiertas.' : 'No hay tareas sin asignar.');
    for (const i of list) {
      const br = branchForKey(d, i.key);
      const bug = JIRA_BUG.test(i.type || '');
      const el = sideItem({
        ico: `<span class="jr-type ${bug ? 'bug' : i.subtask ? 'sub' : ''}" title="${esc(i.type || '')}"></span>`,
        name: i.key, sub: i.summary,
        meta: `${br ? `<span class="jr-br" title="Ya tiene rama: ${esc(br)}">${icon('branch', 12)}</span>` : ''}<span class="jr-st ${esc(i.statusColor || '')}" title="${esc(i.status || '')}"></span>`,
        title: `${i.key} · ${i.type || ''} · ${i.status || ''}${i.priority ? ' · prioridad ' + i.priority : ''}\n${i.summary}${br ? '\nRama: ' + br : ''}\n\nClic: ver la tarjeta · Doble clic: crear rama`,
        acts: [br ? ['Ir a rama', () => goToBranch(br), `Cambiar a ${br}`] : ['Rama', () => branchFromIssue(i), 'Crear una rama para atender esta tarea']],
        onClick: () => openJiraCard(i.key),
        onDbl: () => (br ? goToBranch(br) : branchFromIssue(i)),
        onCtx: e => menu(e, [
          { head: i.key },
          [icon('eye', 14) + 'Ver la tarjeta', () => openJiraCard(i.key)],
          br ? [icon('check', 14) + `Cambiar a ${br}`, () => goToBranch(br)] : null,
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
  $('[data-jira-cfg]', sec).onclick = e => { e.stopPropagation(); jiraProjectsDlg(t); };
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

function jiraProjectsDlg(t) {
  const cfg = jiraCfgOf(t);
  const guess = jiraGuessProjects(t.data);
  const dlg = h(`<form class="dialog"><h3>${icon('ticket', 18)} Proyectos de Jira de este repositorio</h3>
    <label>Claves de proyecto, separadas por comas</label><input type="text" name="p" spellcheck="false" value="${esc((cfg.projects || []).join(', '))}" placeholder="Ej.: PEGA, PEGGAP"/>
    <div class="note" style="margin-top:8px">Detectados en las ramas y commits: <b>${esc(guess.join(', ') || 'ninguno')}</b>. Déjalo vacío para buscar en todos los proyectos.</div>
    <div class="actions"><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary">Guardar</button></div></form>`);
  const close = openModal(dlg);
  $('[data-cancel]', dlg).onclick = () => close();
  dlg.onsubmit = e => {
    e.preventDefault();
    cfg.projects = dlg.elements.p.value.split(/[\s,;]+/).map(x => x.trim().toUpperCase()).filter(Boolean);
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
    if (ok && assign) await assignMe(i.key);
  };
}
