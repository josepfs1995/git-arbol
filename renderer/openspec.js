// ======================================================================
// OpenSpec (spec-driven development) y reglas de IA del repositorio
// ======================================================================

// ---------- Reglas de IA (commits y pull requests) ----------
const aiRulesOf = t => settings.aiRules?.[t?.path] || {};

async function aiRulesInfo(t, force) {
  if (!t?.path) return null;
  if (!force && t.aiRulesInfo && Date.now() - t.aiRulesInfo.at < 30000) return t.aiRulesInfo.data;
  try {
    const data = await window.api.action(t.path, 'aiRulesInfo', { rules: aiRulesOf(t) });
    t.aiRulesInfo = { at: Date.now(), data };
    return data;
  } catch { return null; }
}
const rulesLabel = r => [...(r?.rules || []).map(x => x.source.split('/').pop()), ...(r?.regex ? ['hook commit-msg'] : []), ...(r?.commitlint ? ['commitlint'] : [])];

// Línea bajo el botón de commit: qué reglas se siguen. Clic: ver o añadir reglas.
async function fillRulesHint(el, t) {
  const info = await aiRulesInfo(t);
  const names = rulesLabel(info?.commit);
  el.innerHTML = names.length
    ? `${icon('check', 11)}<span>Reglas: <b>${names.map(esc).join(' · ')}</b></span>`
    : `${icon('plus', 11)} Sin reglas de commit en el repositorio · <u>añadir</u>`;
  el.classList.remove('hidden');
  el.onclick = () => aiRulesDlg();
}

async function aiRulesDlg() {
  const t = tab();
  if (!t?.data) return;
  const info = await aiRulesInfo(t, true) || { commit: { rules: [] }, pr: { rules: [] } };
  const mine = aiRulesOf(t);
  const block = (kind, title) => {
    const r = info[kind] || { rules: [] };
    const repo = r.rules.filter(x => x.why !== 'Git Árbol');
    return `<div class="ar-sec"><div class="ar-h">${esc(title)}</div>
      ${repo.length ? repo.map(x => `<details class="ar-src"><summary>${icon('file', 12)} <b>${esc(x.source)}</b> <span class="muted">(${esc(x.why === 'VS Code' ? 'enlazado en .vscode/settings.json' : 'del repositorio')})</span></summary><pre>${esc(x.text)}</pre></details>`).join('')
        : `<div class="muted ar-none">El repositorio no tiene reglas${kind === 'pr' ? ' de pull request: el título del PR seguirá las reglas de commit' : ''}.</div>`}
      ${kind === 'commit' && r.regex ? `<div class="ar-src ar-re">${icon('check', 12)} Hook commit-msg: <code>${esc(r.regex)}</code><div class="muted">Si el título generado no la cumple, Git Árbol pide a la IA que lo corrija.</div></div>` : ''}
      ${kind === 'commit' && r.commitlint ? `<div class="ar-src">${icon('check', 12)} commitlint (Conventional Commits)</div>` : ''}
      <label>Archivo de reglas adicional <small>(ruta dentro del repositorio)</small></label>
      <input name="${kind}File" spellcheck="false" placeholder="p. ej. docs/convenciones-commit.md" value="${esc(mine[kind]?.file || '')}">
      <label>Reglas propias <small>(solo en tu equipo)</small></label>
      <textarea name="${kind}Text" spellcheck="false" placeholder="${kind === 'commit' ? 'p. ej. Incluye la clave de Jira de la rama después del ámbito: fix(piezas): PEGA-123 …' : 'p. ej. Título: tipo(ámbito): PEGA-123 resumen. Descripción con ## Resumen, ## Cambios y ## Cómo probar.'}">${esc(mine[kind]?.text || '')}</textarea></div>`;
  };
  const dlg = h(`<form class="dialog ar-dlg"><h3>${icon('sparkle', 16)} Reglas de IA de este repositorio</h3>
    <p class="muted">La IA de Git Árbol sigue estas reglas al generar mensajes de commit y pull requests, igual que Copilot en VS Code.
    Para compartirlas con el equipo, guárdalas en el repositorio (por ejemplo <code>.github/copilot-commit-message.md</code>) y enlázalas en <code>.vscode/settings.json</code>.</p>
    ${block('commit', 'Mensajes de commit')}${block('pr', 'Pull requests')}
    <div class="actions"><button type="button" class="secondary" data-no>Cancelar</button><button class="primary">Guardar</button></div></form>`);
  const close = openModal(dlg);
  $('[data-no]', dlg).onclick = () => close();
  dlg.onsubmit = e => {
    e.preventDefault();
    const E = dlg.elements, v = k => ({ file: E[k + 'File'].value.trim(), text: E[k + 'Text'].value.trim() });
    settings.aiRules ||= {};
    settings.aiRules[t.path] = { commit: v('commit'), pr: v('pr') };
    persist();
    t.aiRulesInfo = null;
    close();
    toast('Reglas de IA guardadas para este repositorio', 'ok');
    if (t.selected === WIP) renderDetail();
  };
}

// ---------- OpenSpec ----------
async function loadOpenspec(t, force) {
  if (!t?.path) return;
  if (!force && t.ospec && Date.now() - t.ospec.at < 20000) return;
  const before = JSON.stringify(t.ospec?.changes || null);
  try { t.ospec = { at: Date.now(), ...(await window.api.action(t.path, 'openspecInfo', {})) }; }
  catch { t.ospec = { at: Date.now(), enabled: false }; }
  if (tab() === t && (force || before !== JSON.stringify(t.ospec.changes || null))) renderSidebar();
}

const OS_VERB = { propose: 'crear una propuesta de cambio', apply: 'implementar las tareas del cambio', archive: 'archivar el cambio', explore: 'explorar una idea', update: 'actualizar los artefactos del cambio (propuesta, diseño, specs y tareas) manteniéndolos coherentes', sync: 'sincronizar los specs del cambio con los specs principales' };
// Primera línea del prompt: el comando del agente si el repositorio lo define (VS Code: /opsx-*, Claude: /opsx:*),
// o una instrucción que apunta al archivo del flujo (para la CLI de Copilot y otros agentes).
function ospecLead(kind, agent, arg) {
  const c = tab()?.ospec?.commands?.[kind];
  if (agent === 'vscode' && c?.vscode) return `${c.vscode} ${arg || ''}`.trim();
  if (agent === 'claude' && c?.claude) return `${c.claude} ${arg || ''}`.trim();
  if (c?.file) return `Sigue el flujo de OpenSpec de \`${c.file}\` para ${OS_VERB[kind]}${arg ? `: ${arg}` : ''}.`;
  return `Usa OpenSpec (CLI openspec y la carpeta openspec/) para ${OS_VERB[kind]}${arg ? `: ${arg}` : ''}.`;
}

function ospecSection() {
  const t = tab(), o = t?.ospec;
  if (!o?.enabled) return null;
  const list = (o.changes || []).filter(c => !searchText || `${c.name} ${c.why}`.toLowerCase().includes(searchText));
  const btns = `<button class="sec-btn" data-os-new title="Nueva propuesta de cambio con IA">${icon('plus', 13)}</button>
    <button class="sec-btn" data-os-reload title="Recargar cambios de OpenSpec">${icon('refresh', 13)}</button>`;
  const sec = section('openspec', 'OpenSpec', 'list', list.length, box => {
    if (!list.length) {
      const el = h(`<div class="side-empty" style="cursor:pointer;font-style:normal">${searchText ? 'Ningún cambio coincide' : `Sin cambios abiertos · ${o.specs} specs · ${o.archived} archivados`}<br><u>${icon('plus', 11)} Nueva propuesta con IA</u></div>`);
      el.onclick = () => ospecRun('propose');
      box.appendChild(el);
    }
    for (const c of list) {
      const full = c.total > 0 && c.done === c.total;
      box.appendChild(sideItem({
        ico: `<span class="os-ico">${icon('list', 13)}</span>`,
        name: c.name,
        meta: `<span class="os-prog ${full ? 'ok' : c.done ? 'mid' : ''}" title="Tareas completadas">${c.done}/${c.total}</span>`,
        title: `${c.name}\n${c.why}\n\nCreado: ${c.created} · Tareas: ${c.done}/${c.total}${c.specs.length ? ' · Specs: ' + c.specs.join(', ') : ''}\n\nClic: ver propuesta, diseño y tareas`,
        acts: [full ? ['Archivar', () => ospecRun('archive', c.name), 'Archivar el cambio con IA'] : ['Aplicar', () => ospecRun('apply', c.name), 'Implementar las tareas con IA']],
        onClick: () => ospecDlg(c.name),
        onCtx: e => menu(e, [
          { head: c.name },
          [icon('eye', 14) + 'Ver el cambio', () => ospecDlg(c.name)],
          [icon('sparkle', 14) + 'Implementar con IA (apply)…', () => ospecRun('apply', c.name)],
          [icon('pencil', 14) + 'Actualizar la planificación con IA (update)…', () => ospecRun('update', c.name)],
          o.commands?.sync ? [icon('refresh', 14) + 'Sincronizar specs con IA (sync)…', () => ospecRun('sync', c.name)] : null,
          [icon('sparkle', 14) + 'Archivar con IA (archive)…', () => ospecRun('archive', c.name)],
          '-',
          [icon('file', 14) + 'Copiar nombre', () => { navigator.clipboard.writeText(c.name); toast(`${c.name} copiado`, 'ok'); }],
        ].filter(Boolean)),
      }));
    }
  }, btns);
  $('[data-os-reload]', sec).onclick = e => { e.stopPropagation(); loadOpenspec(t, true); };
  $('[data-os-new]', sec).onclick = e => { e.stopPropagation(); ospecRun('propose'); };
  return sec;
}

const checkboxes = md => String(md || '').replace(/^(\s*[-*]) \[[xX]\]/gm, '$1 ☑').replace(/^(\s*[-*]) \[ \]/gm, '$1 ☐');

async function ospecDlg(name) {
  const t = tab();
  let c;
  try { c = await window.api.action(t.path, 'openspecChange', { name }); } catch (e) { return toast(cleanErr(e), 'err'); }
  const info = t.ospec?.changes?.find(x => x.name === name) || { done: 0, total: 0 };
  const full = info.total > 0 && info.done === info.total;
  const tabs = [
    ['proposal', 'Propuesta', c.proposal],
    ['design', 'Diseño', c.design],
    ['tasks', `Tareas ${info.done}/${info.total}`, checkboxes(c.tasks)],
    ...c.specs.map((s, k) => [`spec${k}`, `Spec: ${s.path.replace(/\/spec\.md$/, '')}`, s.text]),
  ].filter(x => x[2]?.trim());
  const dlg = h(`<div class="dialog os-dlg"><h3>${icon('list', 16)} ${esc(name)} <span class="os-prog ${full ? 'ok' : info.done ? 'mid' : ''}">${info.done}/${info.total}</span></h3>
    <div class="os-path muted">${esc(c.path)}</div>
    <div class="seg os-tabs">${tabs.map(([k, l], i) => `<button data-k="${k}" class="${i ? '' : 'on'}">${esc(l)}</button>`).join('')}</div>
    <div class="md os-body"></div>
    <div class="actions"><button class="secondary" data-copy>${icon('file', 13)} Copiar nombre</button><span class="grow"></span>
      <button class="secondary" data-close>Cerrar</button>
      <button class="secondary" data-update title="Revisar la propuesta, el diseño, los specs o las tareas (/opsx-update)">${icon('pencil', 13)} Actualizar con IA</button>
      <button class="${full ? 'secondary' : 'primary'}" data-apply>${icon('sparkle', 13)} Implementar con IA</button>
      <button class="${full ? 'primary' : 'secondary'}" data-archive>${icon('sparkle', 13)} Archivar con IA</button></div></div>`);
  const close = openModal(dlg);
  const body = $('.os-body', dlg);
  const show = k => { const tb = tabs.find(x => x[0] === k); body.innerHTML = markdown(tb?.[2] || ''); body.scrollTop = 0; setTimeout(() => { body.scrollTop = 0; }, 30); $$('.os-tabs button', dlg).forEach(b => b.classList.toggle('on', b.dataset.k === k)); };
  $$('.os-tabs button', dlg).forEach(b => { b.onclick = () => show(b.dataset.k); });
  show(tabs[0]?.[0]);
  $('[data-close]', dlg).onclick = () => close();
  $('[data-copy]', dlg).onclick = () => { navigator.clipboard.writeText(name); toast(`${name} copiado`, 'ok'); };
  $('[data-apply]', dlg).onclick = () => { close(); ospecRun('apply', name); };
  $('[data-update]', dlg).onclick = () => { close(); ospecRun('update', name); };
  $('[data-archive]', dlg).onclick = () => { close(); ospecRun('archive', name); };
}

// Abre un agente (VS Code, Copilot CLI o Claude Code) con el comando de OpenSpec.
function ospecRun(kind, name = '') {
  const arg = kind === 'propose' ? '' : name;
  agentLaunchDlg({
    title: { propose: 'Nueva propuesta de OpenSpec', apply: `Implementar ${name}`, archive: `Archivar ${name}`, explore: 'Explorar con OpenSpec', update: `Actualizar ${name}`, sync: `Sincronizar specs de ${name}` }[kind],
    info: kind === 'propose' ? '<p class="muted">Describe el cambio después del comando. El agente creará la propuesta, el diseño y las tareas en <code>openspec/changes/</code> sin tocar el código.</p>'
      : kind === 'apply' ? '<p class="muted">El agente implementará las tareas pendientes de <code>tasks.md</code> y las irá marcando.</p>'
      : kind === 'update' ? '<p class="muted">Indica qué hay que revisar. El agente actualizará la propuesta, el diseño, los specs y las tareas del cambio manteniéndolos coherentes, sin implementar.</p>'
      : kind === 'sync' ? '<p class="muted">El agente pasará los specs delta del cambio a <code>openspec/specs/</code> sin archivar el cambio.</p>'
      : '<p class="muted">El agente fusionará los specs del cambio con <code>openspec/specs/</code> y lo moverá a <code>changes/archive/</code>.</p>',
    id: name || 'openspec-propuesta',
    build: agent => ospecLead(kind, agent, arg) + (kind === 'propose' ? ' DESCRIBE AQUÍ EL CAMBIO' : kind === 'update' ? ': DESCRIBE AQUÍ QUÉ HAY QUE REVISAR' : ''),
    select: kind === 'propose' ? 'DESCRIBE AQUÍ EL CAMBIO' : kind === 'update' ? 'DESCRIBE AQUÍ QUÉ HAY QUE REVISAR' : '',
    after: t => setTimeout(() => loadOpenspec(t, true), 20000),
  });
}

async function agentLaunchDlg({ title, info = '', id, build, select = '', after }) {
  const t = tab();
  if (!t?.data) return;
  const dlg = h(`<form class="dialog at-dlg"><h3>${icon('sparkle', 18)} ${esc(title)}</h3>${info}
    <label>Agente</label><div class="at-agents"><div class="side-empty">Buscando agentes instalados…</div></div>
    <label>Prompt <small>(puedes editarlo; un comando /opsx-… se envía en una sola línea)</small></label><textarea name="prompt" spellcheck="false" style="min-height:70px"></textarea>
    <div class="actions"><span class="at-msg"></span><span class="grow"></span><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary" disabled>${icon('sparkle', 14)} Abrir agente</button></div></form>`);
  const close = openModal(dlg);
  $('[data-cancel]', dlg).onclick = () => close();
  const f = dlg.elements, msg = $('.at-msg', dlg), go = $('button[type=submit]', dlg);
  f.prompt.oninput = () => { f.prompt.dataset.edited = '1'; };
  const box = $('.at-agents', dlg);
  const found = await window.api.aiAgents().catch(() => ({}));
  const avail = Object.keys(AGENTS).filter(k => found[k]);
  if (!avail.length) { box.innerHTML = '<div class="side-empty pr-err">No se encontró VS Code, la CLI de Copilot ni Claude Code.</div>'; return; }
  const pref = avail.includes(settings.attendAgent) ? settings.attendAgent : avail[0];
  box.innerHTML = Object.entries(AGENTS).map(([k, a]) => `<label class="at-agent ${found[k] ? '' : 'off'}"><input type="radio" name="agent" value="${k}" ${k === pref ? 'checked' : ''} ${found[k] ? '' : 'disabled'}/>
    <span><b>${esc(a.name)}</b><small>${found[k] ? esc(a.desc) : 'No instalado'}</small></span></label>`).join('');
  const setPrompt = () => {
    if (f.prompt.dataset.edited) return;
    f.prompt.value = build(f.agent.value);
    const at = select ? f.prompt.value.indexOf(select) : -1;
    setTimeout(() => { f.prompt.focus(); if (at >= 0) f.prompt.setSelectionRange(at, at + select.length); }, 30);
  };
  $$('input[name=agent]', dlg).forEach(r => { r.onchange = setPrompt; });
  setPrompt();
  go.disabled = false;
  dlg.onsubmit = async e => {
    e.preventDefault();
    const agent = f.agent.value;
    if (select && f.prompt.value.includes(select)) { msg.textContent = 'Completa el texto en mayúsculas del prompt.'; return; }
    settings.attendAgent = agent; persist();
    go.disabled = true; msg.textContent = `Abriendo ${AGENTS[agent].name}…`;
    try {
      const r = await window.api.action(t.path, 'attendIssue', { agent, key: id, prompt: f.prompt.value, images: [] });
      close();
      toast(`Enviado a ${AGENTS[agent].name}\nPrompt guardado en ${r.file}`, 'ok');
      after?.(t);
    } catch (err) { msg.textContent = cleanErr(err); go.disabled = false; }
  };
}
