/* global persist, renderGraph, renderSidebar, icon, $, $$, h, esc, tab, toast, cleanErr, openModal, menu, run, confirmDialog, formDialog, openDiff, selectCommit,
   avatarEl, fmtDate, relDate, short, colorFor, renderDetail */
// Menú contextual de archivos, historial, blame y editor.

const silent = async (name, args) => {
  try { return await window.api.action(tab().path, name, args); } catch (e) { toast(cleanErr(e), 'err'); return undefined; }
};
const absPath = p => `${tab().data.path.replace(/[\\/]+$/, '')}\\${p.replace(/\//g, '\\')}`;

// mode: 'unstaged' | 'staged' | 'untracked' | 'commit' | 'range'
function fileMenu(e, f, { mode, hash, base, head }) {
  const t = tab();
  const wip = ['unstaged', 'staged', 'untracked'].includes(mode) || f.untracked;
  const m = f.untracked ? 'untracked' : mode;
  const name = f.path.split('/').pop();
  const dot = name.lastIndexOf('.');
  const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : '';
  const deleted = f.status === 'D';
  const items = [{ head: name }];

  if (wip) {
    if (mode === 'staged') items.push([icon('minus', 14) + 'Quitar de preparados', () => run('unstage', { paths: [f.path] }, `${f.path} quitado de preparados`)]);
    else items.push([icon('plus', 14) + 'Preparar', () => run('stage', { paths: [f.path] }, `${f.path} preparado`)]);
    items.push([icon('close', 14) + 'Descartar cambios', async () => {
      const txt = f.untracked ? 'El archivo es nuevo: se enviará a la papelera de reciclaje.'
        : mode === 'staged' ? 'Se perderán los cambios preparados y sin preparar de este archivo (vuelve a como está en HEAD).'
          : 'Se perderán los cambios sin preparar de este archivo. Lo preparado se mantiene.';
      if (await confirmDialog(`¿Descartar cambios en ${name}?`, txt, 'Descartar')) {
        run('discardFile', { path: f.path, untracked: !!f.untracked, staged: mode === 'staged' }, 'Cambios descartados');
      }
    }, 'danger']);
    const ign = [[icon('file', 14) + `Este archivo (${f.path})`, () => run('ignore', { pattern: f.path }, '')]];
    if (dot > 0) ign.push([icon('file', 14) + `Todos los *${name.slice(dot)}`, () => run('ignore', { pattern: '*' + name.slice(dot) }, '')]);
    if (dir) ign.push([icon('folder', 14) + `La carpeta ${dir}`, () => run('ignore', { pattern: dir }, '')]);
    items.push([icon('eye', 14) + 'Ignorar', null, '', ign]);
    items.push([icon('stash', 14) + 'Guardar archivo en stash', () => run('stashFile', { path: f.path }, '')]);
    items.push('-');
  }
  items.push([icon('list', 14) + 'Historial del archivo', () => fileHistory(f.path)]);
  if (!f.untracked && !(wip && f.status === 'A')) items.push([icon('pencil', 14) + 'Blame (autor por línea)', () => fileBlame(f.path, mode === 'commit' ? hash : null)]);
  items.push('-');
  items.push([icon('split', 14) + 'Abrir en herramienta de diff externa', async () => {
    const r = await silent('externalDiff', { path: f.path, mode: m, hash: mode === 'range' ? null : hash }); if (r) toast(r, 'ok');
  }]);
  if (!deleted) {
    items.push([icon('terminal', 14) + 'Abrir en VS Code', () => silent('openInEditor', { path: f.path })]);
    items.push([icon('file', 14) + 'Abrir con el programa predeterminado', () => silent('openWorkFile', { path: f.path })]);
  }
  items.push([icon('folder', 14) + 'Mostrar en la carpeta', () => silent('showInFolder', { path: f.path })]);
  items.push('-');
  items.push([icon('file', 14) + 'Copiar ruta relativa', () => { navigator.clipboard.writeText(f.path); toast('Ruta copiada'); }]);
  items.push([icon('file', 14) + 'Copiar ruta completa', () => { navigator.clipboard.writeText(absPath(f.path)); toast('Ruta copiada'); }]);
  if (mode !== 'range') {
    items.push([icon('pop', 14) + 'Crear parche con estos cambios…', async () => { const r = await silent('createPatch', { path: f.path, mode: m, hash }); if (r) toast(r, 'ok'); }]);
  }
  if (!deleted) {
    items.push('-');
    items.push([icon('pencil', 14) + 'Editar archivo', () => editFile(f.path)]);
    items.push([icon('close', 14) + 'Eliminar archivo', async () => {
      if (await confirmDialog(`¿Eliminar ${name}?`, `${f.path}\n\nSe enviará a la papelera de reciclaje.`, 'Eliminar')) run('deleteFile', { path: f.path }, '');
    }, 'danger']);
  }
  void t; void base; void head;
  menu(e, items);
}

// ---------- Historial ----------
async function fileHistory(file) {
  const t = tab();
  const dlg = h(`<div class="dialog fh-dlg"><div class="fh-top"><h3>${icon('list', 18)}Historial de <span class="mono">${esc(file)}</span></h3>
    <button class="dt-x" data-x>${icon('close', 16)}</button></div><div class="fh-list"><div class="side-empty">Cargando…</div></div>
    <div class="note">Clic en un commit para ver el cambio de este archivo en ese commit.</div></div>`);
  const close = openModal(dlg);
  $('[data-x]', dlg).onclick = () => close();
  const list = await silent('fileHistory', { path: file });
  const box = $('.fh-list', dlg);
  if (!list) { box.innerHTML = '<div class="side-empty">No se pudo leer el historial.</div>'; return; }
  box.innerHTML = list.length ? '' : '<div class="side-empty">Este archivo no tiene historial.</div>';
  for (const c of list) {
    const row = h(`<div class="fh-row"><span class="av"></span><span class="fs ${esc(c.status)}">${esc(c.status)}</span>
      <div class="fh-main"><div class="s">${esc(c.subject)}</div><div class="m">${esc(c.author)} · ${esc(relDate(c.date))} · ${esc(fmtDate(c.date))}${c.path !== file ? ` · <span class="mono">${esc(c.path)}</span>` : ''}</div></div>
      <span class="mono h">${short(c.hash)}</span></div>`);
    $('.av', row).appendChild(avatarEl(c));
    row.onclick = () => {
      close();
      if (t.data.commits.some(x => x.hash === c.hash)) selectCommit(c.hash, true);
      openDiff({ mode: 'commit', hash: c.hash, file: c.path, from: c.from, status: c.status });
    };
    box.appendChild(row);
  }
}

// ---------- Blame ----------
async function fileBlame(file, hash) {
  const t = tab();
  const dlg = h(`<div class="dialog bl-dlg"><div class="fh-top"><h3>${icon('pencil', 18)}Blame de <span class="mono">${esc(file)}</span>${hash ? ` <span class="muted">en ${short(hash)}</span>` : ''}</h3>
    <button class="dt-x" data-x>${icon('close', 16)}</button></div><div class="bl-body"><div class="side-empty">Cargando…</div></div></div>`);
  const close = openModal(dlg);
  $('[data-x]', dlg).onclick = () => close();
  const r = await silent('blame', { path: file, hash });
  const body = $('.bl-body', dlg);
  if (!r) { body.innerHTML = '<div class="side-empty">No se pudo calcular el blame.</div>'; return; }
  const ZERO = /^0+$/;
  const table = h('<table class="bl"><tbody></tbody></table>');
  const tb = $('tbody', table);
  let prev = null, html = '';
  for (const l of r.lines) {
    const c = r.commits[l.hash] || {};
    const first = l.hash !== prev;
    prev = l.hash;
    const uncommitted = ZERO.test(l.hash);
    const who = uncommitted ? 'Sin confirmar' : c.author || '';
    html += `<tr class="${first ? 'first' : ''}" data-h="${uncommitted ? '' : l.hash}" style="--bc:${colorFor(c.email || l.hash)}">
      <td class="bm">${first ? `<span class="mono">${uncommitted ? '·······' : short(l.hash)}</span> <b>${esc(who)}</b> <span class="d">${c.date ? esc(relDate(c.date)) : ''}</span>` : ''}</td>
      <td class="bs" title="${first ? esc(c.subject || '') : ''}">${first ? esc(c.subject || '') : ''}</td>
      <td class="ln">${l.n}</td><td class="cd">${esc(l.text)}</td></tr>`;
  }
  tb.innerHTML = html;
  body.innerHTML = '';
  body.appendChild(table);
  table.onclick = e => {
    const tr = e.target.closest('tr[data-h]');
    if (!tr?.dataset.h || !e.target.closest('.bm, .bs')) return;
    close();
    if (t.data.commits.some(x => x.hash === tr.dataset.h)) selectCommit(tr.dataset.h, true);
    openDiff({ mode: 'commit', hash: tr.dataset.h, file, status: 'M' });
  };
}

// ---------- Editor ----------
async function editFile(file) {
  const r = await silent('readWorkFile', { path: file });
  if (!r) return;
  const dlg = h(`<div class="dialog ed-dlg"><div class="fh-top"><h3>${icon('pencil', 18)}<span class="mono">${esc(file)}</span></h3><span class="ed-st muted"></span>
    <button class="dt-x" data-x>${icon('close', 16)}</button></div>
    <textarea class="ed-area" spellcheck="false" wrap="off"></textarea>
    <div class="actions"><span class="muted" style="margin-right:auto">Ctrl+S para guardar · ${r.eol === '\r\n' ? 'CRLF' : 'LF'}</span>
      <button class="secondary" data-cancel>Cerrar</button><button class="primary" data-save>Guardar</button></div></div>`);
  const area = $('.ed-area', dlg), st = $('.ed-st', dlg);
  area.value = r.text.replace(/\r\n/g, '\n');
  let dirty = false;
  const close = openModal(dlg);
  const tryClose = async () => { if (!dirty || await confirmDialog('¿Cerrar sin guardar?', 'Perderás los cambios hechos en el editor.', 'Cerrar')) close(); else editFileReopen(); };
  // confirmDialog reutiliza el modal; si el usuario cancela se vuelve a mostrar el editor
  const editFileReopen = () => { openModal(dlg); area.focus(); };
  $('[data-x]', dlg).onclick = tryClose;
  $('[data-cancel]', dlg).onclick = tryClose;
  area.oninput = () => { dirty = true; st.textContent = '● sin guardar'; };
  area.onkeydown = e => {
    if (e.key === 's' && e.ctrlKey) { e.preventDefault(); save(); }
    if (e.key === 'Tab') { e.preventDefault(); const a = area.selectionStart; area.setRangeText('    ', a, area.selectionEnd, 'end'); area.oninput(); }
  };
  const save = async () => {
    const text = r.eol === '\r\n' ? area.value.replace(/\n/g, '\r\n') : area.value;
    const ok = await silent('writeWorkFile', { path: file, text });
    if (ok !== undefined) { dirty = false; st.textContent = 'guardado'; toast(`${file} guardado`, 'ok'); }
  };
  $('[data-save]', dlg).onclick = save;
  setTimeout(() => area.focus(), 0);
}

// ---------- Crear rama desde otra, guardando los cambios en un stash ----------
async function newBranchFrom(from) {
  const t = tab(), d = t.data;
  const cur = d.branches.local.find(b => b.current)?.name || 'HEAD';
  const n = d.status.total;
  const shortFrom = from.replace(/^[^/]+\//, m => (d.remotes.some(r => r.name + '/' === m) ? '' : m));
  const dlg = h(`<form class="dialog"><h3>${icon('branch', 18)}Nueva rama desde ${esc(from)}</h3>
    <label>Nombre de la rama</label><input type="text" name="name" spellcheck="false" placeholder="feature/${esc(shortFrom.split('/').pop())}-..."/>
    ${n ? `<div class="nb-opts"><div class="note" style="margin:10px 0 6px">Tienes <b>${n}</b> cambio(s) sin confirmar en <b>${esc(cur)}</b>. Se guardarán en un stash antes de cambiar:</div>
      <label class="check"><input type="radio" name="carry" value="stash" checked/> Dejarlos guardados en el stash</label>
      <label class="check"><input type="radio" name="carry" value="carry"/> Llevarlos a la nueva rama (stash y luego pop)</label></div>` : ''}
    <div class="actions"><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary">Crear y cambiar</button></div></form>`);
  const close = openModal(dlg);
  $('[data-cancel]', dlg).onclick = () => close();
  dlg.onsubmit = e => {
    e.preventDefault();
    const name = dlg.elements.name.value.trim();
    if (!name) return;
    const carry = n ? dlg.elements.carry.value === 'carry' : false;
    close();
    run('branchWithStash', { name, from, carry }, '');
  };
}

// ---------- Menú de un stash ----------
function stashMenu(e, s) {
  const t = tab();
  const hidden = t.hiddenStashes.has(s.hash);
  const label = s.message.replace(/^(WIP on|On) [^:]+: /, '');
  menu(e, [
    { head: s.ref },
    [icon('pop', 14) + 'Aplicar stash (se conserva)', () => run('stashApply', { ref: s.ref }, `${s.ref} aplicado`)],
    [icon('pop', 14) + 'Pop stash (aplicar y eliminar)', () => run('stashPop', { ref: s.ref }, `${s.ref} aplicado y eliminado`)],
    [icon('close', 14) + 'Eliminar stash', () => confirmDialog(`¿Eliminar ${s.ref}?`, `${s.message}\n\nNo se puede deshacer desde la app.`, 'Eliminar')
      .then(ok => ok && run('stashDrop', { ref: s.ref }, `${s.ref} eliminado`)), 'danger'],
    '-',
    [icon('pencil', 14) + 'Editar mensaje del stash', async () => {
      const v = await formDialog({ title: `Mensaje de ${s.ref}`, fields: [{ name: 'message', label: 'Mensaje', value: label }], ok: 'Guardar' });
      if (v?.message?.trim()) run('stashRename', { ref: s.ref, hash: s.hash, message: v.message.trim() }, 'Mensaje del stash actualizado');
    }],
    [icon('file', 14) + 'Exportar como parche…', async () => { const r = await silent('stashPatch', { ref: s.ref }); if (r) toast(r, 'ok'); }],
    [icon('file', 14) + 'Copiar como parche', async () => {
      const r = await silent('stashPatch', { ref: s.ref, clipboard: true });
      if (r) { navigator.clipboard.writeText(r); toast('Parche copiado al portapapeles', 'ok'); }
    }],
    '-',
    [icon('eye', 14) + (hidden ? 'Mostrar en el árbol' : 'Ocultar en el árbol'), () => {
      if (hidden) t.hiddenStashes.delete(s.hash); else t.hiddenStashes.add(s.hash);
      persist(); renderGraph(); renderSidebar();
    }],
  ]);
}

// ---------- Buscar archivos eliminados en todo el historial ----------
async function searchDeletedFiles(initial = '') {
  const t = tab();
  if (!t?.data) return;
  const dlg = h(`<div class="dialog sf-dlg">
    <div class="fh-top"><h3>${icon('search', 18)}Buscar archivos eliminados</h3><button class="dt-x" data-x>${icon('close', 16)}</button></div>
    <div class="sf-bar"><input type="text" placeholder="Nombre o parte de la ruta (p. ej. Handler.cs o queries service)" spellcheck="false"/>
      <label class="check"><input type="checkbox" data-all/> Incluir también archivos no eliminados</label></div>
    <div class="sf-body"><div class="sf-res"><div class="side-empty">Escribe para buscar en todas las ramas…</div></div>
      <div class="sf-hist"><div class="side-empty">Elige un archivo para ver todos sus cambios.</div></div></div>
    <div class="note">Busca en todo el historial de todas las ramas. Clic en un cambio para ver el diff de ese commit.</div></div>`);
  const close = openModal(dlg);
  $('[data-x]', dlg).onclick = () => close();
  const input = $('input[type=text]', dlg), all = $('[data-all]', dlg), res = $('.sf-res', dlg), hist = $('.sf-hist', dlg);
  let seq = 0, timer;

  const showHistory = async (item, row) => {
    $$('.sf-item.on', res).forEach(x => x.classList.remove('on'));
    row.classList.add('on');
    hist.innerHTML = '<div class="side-empty">Cargando historial…</div>';
    const list = await silent('fileHistory', { path: item.path, all: true });
    if (!dlg.isConnected) return;
    const d = item.deleted;
    hist.innerHTML = `<div class="sf-head"><div class="mono sf-path" title="${esc(item.path)}">${esc(item.path)}</div>
      <div class="m">${d ? `Eliminado en <b class="mono">${short(d.hash)}</b> por ${esc(d.author)} · ${esc(relDate(d.date))}${item.times > 1 ? ` · eliminado ${item.times} veces` : ''}` : 'No se ha eliminado nunca'}${item.exists ? ' · <span class="sf-tag ok">existe ahora</span>' : ''}</div>
      <div class="sf-acts">${d ? `<button class="secondary" data-last>${icon('eye', 14)}<span>Ver contenido eliminado</span></button>` : ''}
        ${d && !item.exists ? `<button class="secondary" data-restore>${icon('pop', 14)}<span>Restaurar archivo</span></button>` : ''}
        ${d ? `<button class="secondary" data-goto>${icon('tree', 14)}<span>Ir al commit</span></button>` : ''}</div></div><div class="fh-list"></div>`;
    const box = $('.fh-list', hist);
    if (!list?.length) box.innerHTML = '<div class="side-empty">No se encontró historial para este archivo.</div>';
    for (const c of list || []) {
      const row2 = h(`<div class="fh-row"><span class="av"></span><span class="fs ${esc(c.status)}">${esc(c.status)}</span>
        <div class="fh-main"><div class="s">${esc(c.subject)}</div><div class="m">${esc(c.author)} · ${esc(relDate(c.date))} · ${esc(fmtDate(c.date))}${c.path !== item.path ? ` · <span class="mono">${esc(c.path)}</span>` : ''}</div></div>
        <span class="mono h">${short(c.hash)}</span></div>`);
      $('.av', row2).appendChild(avatarEl(c));
      row2.onclick = () => {
        close();
        if (t.data.commits.some(x => x.hash === c.hash)) selectCommit(c.hash, true);
        openDiff({ mode: 'commit', hash: c.hash, file: c.path, from: c.from, status: c.status });
      };
      box.appendChild(row2);
    }
    if (!d) return;
    $('[data-last]', hist).onclick = () => { close(); openDiff({ mode: 'commit', hash: d.hash, file: item.path, status: 'D' }); };
    $('[data-goto]', hist).onclick = () => {
      if (!t.data.commits.some(x => x.hash === d.hash)) { toast('Ese commit no está entre los cargados en el árbol.', 'err'); return; }
      close(); selectCommit(d.hash, true);
    };
    const rb = $('[data-restore]', hist);
    if (rb) rb.onclick = async () => {
      if (!rb.dataset.sure) { rb.dataset.sure = '1'; rb.lastChild.textContent = '¿Restaurar? Clic otra vez'; rb.classList.add('warn'); return; }
      rb.disabled = true;
      try {
        toast(await window.api.action(t.path, 'restoreDeleted', { hash: d.hash, path: item.path }), 'ok');
        close(); refresh(t, true);
      } catch (e) { toast(cleanErr(e), 'err'); rb.disabled = false; }
    };
  };

  const search = async () => {
    const q = input.value.trim(), my = ++seq;
    res.innerHTML = '<div class="side-empty">Buscando…</div>';
    let r;
    try { r = await window.api.action(t.path, 'searchFiles', { query: q, deletedOnly: !all.checked }); } catch (e) { r = { error: cleanErr(e) }; }
    if (my !== seq || !dlg.isConnected) return;
    if (r.error) { res.innerHTML = `<div class="side-empty">${esc(r.error)}</div>`; return; }
    res.innerHTML = r.items.length ? `<div class="sf-count">${r.total} archivo(s)${r.total > r.items.length ? `, se muestran ${r.items.length}` : ''}</div>`
      : `<div class="side-empty">No hay ${all.checked ? 'archivos' : 'archivos eliminados'} que coincidan${q ? ` con "${esc(q)}"` : ''}.</div>`;
    for (const it of r.items) {
      const slash = it.path.lastIndexOf('/');
      const row = h(`<div class="sf-item"><span class="fs ${it.deleted ? 'D' : 'M'}">${it.deleted ? 'D' : '·'}</span>
        <div class="fh-main"><div class="s"><b>${esc(it.path.slice(slash + 1))}</b>${it.exists && it.deleted ? ' <span class="sf-tag ok">existe ahora</span>' : ''}</div>
        <div class="m mono">${esc(it.path.slice(0, slash + 1) || './')}</div>
        ${it.deleted ? `<div class="m">${short(it.deleted.hash)} · ${esc(it.deleted.subject)} · ${esc(relDate(it.deleted.date))}</div>` : ''}</div></div>`);
      row.onclick = () => showHistory(it, row);
      res.appendChild(row);
    }
    const first = $('.sf-item', res);
    if (first && r.items.length === 1) first.click();
  };
  input.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 250); };
  input.onkeydown = e => { if (e.key === 'Enter') { clearTimeout(timer); search(); } };
  all.onchange = search;
  input.value = initial;
  input.focus();
  search();
}

// ---------- Eliminar todas las ramas de una carpeta ----------
function branchFolderMenu(e, kind, folder, list, depth = 1) {
  const items = [];
  if (kind === 'local') {
    const n = list.filter(b => !b.current).length;
    items.push([icon('close', 14) + `Eliminar las ${n} ramas locales de ${folder}/…`, () => deleteBranchFolder('local', folder, list), 'danger']);
  } else if (depth > 0) {
    const remote = list[0]?.remote || 'origin';
    items.push([icon('cloudOff', 14) + `Eliminar las ${list.length} ramas de ${folder}/ en ${remote}…`, () => deleteBranchFolder('remote', folder, list), 'danger']);
  } else {
    items.push([icon('close', 14) + 'Para borrar ramas remotas, usa una subcarpeta', () => {}, 'disabled']);
  }
  items.push([icon('file', 14) + 'Copiar nombres de las ramas', () => navigator.clipboard.writeText(list.map(b => b.name).join('\n'))]);
  menu(e, items);
}

function deleteBranchFolder(kind, folder, list) {
  const t = tab();
  const local = kind === 'local';
  const branches = local ? list.filter(b => !b.current) : list;
  const remote = local ? '' : (branches[0]?.remote || 'origin');
  const wtBranches = new Set((t.data.worktrees || []).map(w => w.branch).filter(Boolean));
  const info = b => {
    if (!local) return b.hasLocal ? '<span class="bf-i">también hay rama local (no se toca)</span>' : '';
    if (wtBranches.has(b.name)) return '<span class="bf-i warn">abierta en un worktree</span>';
    if (b.upstreamGone) return '<span class="bf-i">ya se borró del origen</span>';
    if (b.onRemote) return `<span class="bf-i">sigue en el origen${b.ahead ? `, ${b.ahead} commit(s) sin subir` : ''}</span>`;
    return '<span class="bf-i warn">solo local: nunca se subió</span>';
  };
  const dlg = h(`<form class="dialog bf-dlg"><h3>${icon('close', 18)}${local ? `Eliminar ramas locales de <span class="mono">${esc(folder)}/</span>`
      : `Eliminar ramas de <span class="mono">${esc(folder)}/</span> en el remoto`}</h3>
    <div class="note">${local
      ? 'Se borran solo las ramas locales; las del origen se mantienen. Por defecto Git no borra ramas con commits sin fusionar: esas se te indican al final.'
      : `<b>Se borrarán del servidor (${esc(remote)}) para todo el equipo.</b> Las ramas locales no se tocan.`}</div>
    <div class="bf-head"><label class="check"><input type="checkbox" data-allchk checked/> Seleccionar todas</label><span class="bf-n"></span></div>
    <div class="bf-list">${branches.map((b, i) => `<label class="bf-row"><input type="checkbox" data-i="${i}" checked/>
      <span class="mono">${esc(local ? b.name : b.branch)}</span><span class="grow"></span><span class="bf-c" data-c="${i}">${info(b)}</span></label>`).join('')}</div>
    ${local ? '<div class="note bf-sum"></div><label class="check bf-force"><input type="checkbox" name="force"/> <span>Forzar también las que tienen commits sin fusionar (se pueden perder commits)</span></label>'
      : `<label class="check"><input type="checkbox" name="sure"/> Entiendo que se borrarán de ${esc(remote)}</label>`}
    <div class="actions"><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary danger-btn" data-ok>Eliminar</button></div></form>`);
  const close = openModal(dlg);
  const checks = $$('[data-i]', dlg), all = $('[data-allchk]', dlg), ok = $('[data-ok]', dlg);
  const sel = () => checks.filter(c => c.checked).map(c => branches[Number(c.dataset.i)]);
  const upd = () => {
    const n = sel().length;
    $('.bf-n', dlg).textContent = `${n} de ${branches.length} seleccionadas`;
    ok.textContent = n ? `Eliminar ${n} rama(s)` : 'Eliminar';
    ok.disabled = !n || (!local && !dlg.elements.sure.checked);
    all.checked = n === branches.length;
  };
  checks.forEach(c => { c.onchange = upd; });
  all.onchange = () => { checks.forEach(c => { c.checked = all.checked; }); upd(); };
  if (!local) dlg.elements.sure.onchange = upd;
  $('[data-cancel]', dlg).onclick = () => close();
  upd();
  // Comprueba qué ramas tienen sus cambios a salvo (fusionadas, en remoto, squash…) y cuáles perderían commits.
  if (local) {
    $('.bf-sum', dlg).textContent = 'Comprobando si los cambios de cada rama ya están en el remoto…';
    window.api.action(t.path, 'classifyBranches', { names: branches.map(b => b.name) }).then(cls => {
      if (!dlg.isConnected) return;
      let risky = 0;
      branches.forEach((b, i) => {
        const c = cls[b.name]; if (!c) return;
        if (!c.safe) risky++;
        const el = $(`[data-c="${i}"]`, dlg);
        el.innerHTML = `<span class="bf-i ${c.safe ? 'ok' : 'warn'}" title="${esc(c.why)}">${c.safe ? '✓ ' : '⚠ '}${esc(c.why)}</span>`;
      });
      $('.bf-sum', dlg).textContent = risky
        ? `${branches.length - risky} se pueden borrar sin perder nada. ${risky} tienen commits que solo existen en tu equipo: solo se borran si marcas "Forzar".`
        : 'Los cambios de todas las ramas ya están en el remoto: se pueden borrar sin perder nada.';
      $('.bf-force', dlg).classList.toggle('hidden', !risky);
      $('.bf-force span', dlg).textContent = `Forzar también las ${risky} con commits sin fusionar (esos commits se perderán)`;
    }).catch(() => { $('.bf-sum', dlg).textContent = ''; });
  }
  dlg.onsubmit = async ev => {
    ev.preventDefault();
    const chosen = sel();
    ok.disabled = true; ok.textContent = 'Eliminando…';
    try {
      const r = local
        ? await window.api.action(t.path, 'deleteBranches', { names: chosen.map(b => b.name), force: dlg.elements.force.checked })
        : await window.api.action(t.path, 'deleteRemoteBranches', { remote, branches: chosen.map(b => b.branch) });
      close();
      const msg = `${r.deleted.length} rama(s) eliminada(s)${local ? '' : ` de ${remote}`}`
        + (r.failed.length ? `\nNo se eliminaron ${r.failed.length}:\n` + r.failed.map(f => `· ${f.name}: ${f.error}`).join('\n')
          + (local && r.failed.some(f => f.unmerged) ? '\nSus commits no están en ningún remoto. Marca "Forzar" si quieres borrarlas igualmente.' : '') : '');
      toast(msg, r.failed.length ? 'err' : 'ok');
      refresh(t, true);
    } catch (err) { toast(cleanErr(err), 'err'); upd(); }
  };
}

// ---------- Diálogos pequeños de ramas: texto, upstream, renombrar, etiqueta, eliminar ----------
function textPrompt(title, fields, okText = 'Aceptar') {
  return new Promise(resolve => {
    const dlg = h(`<form class="dialog"><h3>${esc(title)}</h3>${fields.map(f => `<label>${esc(f.label)}</label>
      ${f.options ? `<input type="text" name="${f.name}" value="${esc(f.value || '')}" list="dl-${f.name}" spellcheck="false" autocomplete="off"/><datalist id="dl-${f.name}">${f.options.map(o => `<option value="${esc(o)}">`).join('')}</datalist>`
        : `<input type="text" name="${f.name}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" spellcheck="false"/>`}
      ${f.hint ? `<div class="note">${esc(f.hint)}</div>` : ''}`).join('')}
      <div class="actions"><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary">${esc(okText)}</button></div></form>`);
    const close = openModal(dlg, () => resolve(null));
    $('[data-cancel]', dlg).onclick = () => { close(); resolve(null); };
    dlg.onsubmit = ev => {
      ev.preventDefault();
      const v = Object.fromEntries(fields.map(f => [f.name, dlg.elements[f.name].value.trim()]));
      if (fields.some(f => f.required && !v[f.name])) return;
      resolve(v); close();
    };
    const first = dlg.elements[fields[0].name];
    first.focus(); first.select();
  });
}

async function setUpstreamDlg(name, current) {
  const d = tab().data;
  const remotes = d.branches.remote.filter(x => x.branch !== 'HEAD').map(x => x.name);
  const def = current || remotes.find(x => x.endsWith('/' + name)) || `${d.remotes[0]?.name || 'origin'}/${name}`;
  const v = await textPrompt(`Upstream de ${name}`, [{ name: 'up', label: 'Rama remota a seguir', value: def, options: remotes, required: true,
    hint: 'La rama tiene que existir en el remoto. Si aún no existe, usa Push: la crea y la deja como upstream.' }], 'Establecer');
  if (v) run('setUpstream', { name, upstream: v.up }, `${name} sigue ahora a ${v.up}`);
}

async function renameBranchDlg(name) {
  const v = await textPrompt(`Renombrar ${name}`, [{ name: 'to', label: 'Nuevo nombre', value: name, required: true,
    hint: 'Solo se renombra la rama local. Si estaba en el origen, la remota mantiene el nombre antiguo.' }], 'Renombrar');
  if (v && v.to !== name) run('renameBranch', { name, to: v.to }, `${name} → ${v.to}`);
}

async function createTagDlg(hash, from) {
  const v = await textPrompt(`Crear etiqueta en ${short(hash)}${from ? ` (${from})` : ''}`, [
    { name: 'name', label: 'Nombre', placeholder: 'v1.2.0', required: true },
    { name: 'message', label: 'Mensaje (opcional: crea una etiqueta anotada)', placeholder: '' },
  ], 'Crear etiqueta');
  if (v) run('createTag', { name: v.name, hash, message: v.message }, `Etiqueta ${v.name} creada (se sube con "git push --tags")`);
}

// ---------- Eliminar una rama: solo la local, solo la del remoto o las dos ----------
const MAIN_BRANCH = /^(main|master|develop|development|dev|trunk)$/i;

// Entradas "Eliminar…" del menú de una rama. La del remoto es siempre la que se llama igual, no el upstream
// (una rama creada desde develop puede seguir a origin/develop).
function deleteBranchItems(r) {
  const d = tab().data, items = [], name = r.branch;
  const sameName = d.branches.remote.filter(x => x.branch === name);
  const rem = r.kind === 'R' ? r.remote : sameName.find(x => x.name === r.local?.upstream) || sameName.find(x => x.remote === 'origin') || sameName[0];
  const remote = rem && !MAIN_BRANCH.test(name) ? rem.remote : '';
  if (r.kind === 'L') items.push([icon('close', 14) + 'Eliminar rama local…', () => deleteBranchDlg(name, { local: true }), 'danger']);
  else if (remote) items.push([icon('cloudOff', 14) + `Eliminar rama de ${esc(remote)}…`, () => deleteBranchDlg(name, { remote }), 'danger']);
  if (remote && r.local) items.push([icon('cloudOff', 14) + `Eliminar rama local y de ${esc(remote)}…`, () => deleteBranchDlg(name, { local: true, remote }), 'danger']);
  return items;
}

async function deleteBranchDlg(name, { local = false, remote = '' }) {
  const t = tab(), d = t.data;
  const where = local && remote ? `local y de ${remote}` : local ? 'local' : `de ${remote}`;
  const dlg = h(`<form class="dialog bd-dlg"><h3>${icon(remote ? 'cloudOff' : 'close', 18)} Eliminar rama ${esc(where)}</h3>
    <div class="mono bd-name">${esc(name)}</div><div class="bd-body"><div class="note">Comprobando si se perdería algún commit…</div></div>
    <div class="actions"><span class="at-msg"></span><span class="grow"></span><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary danger-btn" disabled>Eliminar</button></div></form>`);
  const close = openModal(dlg);
  const ok = $('button[type=submit]', dlg), body = $('.bd-body', dlg);
  dlg.onsubmit = e => e.preventDefault();
  $('[data-cancel]', dlg).onclick = () => close();
  let i;
  try { i = await window.api.action(t.path, 'deleteBranchInfo', { name, local, remote }); } catch (e) {
    body.innerHTML = `<div class="note bd-warn">${esc(cleanErr(e))}</div>`; return;
  }
  if (!dlg.isConnected) return;
  if (i.worktree) { body.innerHTML = `<div class="note bd-warn">La rama está abierta en otro worktree (${esc(i.worktree)}). Elimina primero ese worktree o cambia su rama.</div>`; return; }

  const html = [];
  // Si es la rama actual hay que cambiar a otra antes de borrarla.
  if (local && i.current) {
    const used = new Set((d.worktrees || []).map(w => w.branch).filter(Boolean));
    const locals = d.branches.local.filter(b => !b.current && !used.has(b.name)).map(b => b.name);
    const mains = d.branches.remote.map(r => r.branch).filter(b => MAIN_BRANCH.test(b) && b !== name && !used.has(b));
    const opts = [...new Set([...locals, ...mains])].sort();
    if (!opts.length) { body.innerHTML = '<div class="note bd-warn">Estás en esta rama y no hay otra a la que cambiar. Crea otra rama antes de eliminarla.</div>'; return; }
    const def = ['develop', 'main', 'master', 'dev'].find(x => opts.includes(x)) || opts[0];
    html.push(`<label>Estás en esta rama. Cambiar antes a</label><select name="to">${opts.map(o => `<option ${o === def ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`);
    if (i.changes) html.push(`<div class="note">Tus ${i.changes} cambio(s) sin confirmar se guardarán en un stash.</div>`);
  }
  if (i.remoteGone) html.push(`<div class="note">Ya no existe en ${esc(remote)}${local ? ': solo se eliminará la local' : ''}.</div>`);
  const pr = remote && i.remoteSha ? prsByBranch().get(name) : null;
  if (pr) html.push(`<div class="note bd-warn">Tiene un pull request abierto (#${esc(pr.number)} → ${esc(pr.target)}): al borrar la rama del servidor, se cerrará.</div>`);
  const n = i.lost.length;
  if (n) {
    html.push(`<div class="note bd-warn"><b>Se perderá${n === 1 ? ' 1 commit que no está' : `n ${n} commits que no están`} en ninguna otra rama:</b></div>
      <div class="pr-list">${i.lost.slice(0, 30).map(c => `<div class="pr-row"><code>${esc(short(c.hash))}</code><span class="pr-s" title="${esc(c.subject)}">${esc(c.subject)}</span><span class="pr-a">${esc(c.author)} · ${esc(relDate(c.date))}</span></div>`).join('')}${n > 30 ? `<div class="pr-row">… y ${n - 30} más</div>` : ''}</div>`);
  } else html.push(`<div class="note bd-ok">✓ No se pierde ningún cambio: ${esc(i.why || 'sus commits están en otras ramas o etiquetas')}.</div>`);
  if (local && !remote) html.push('<div class="note">Solo se elimina de tu equipo; si está en el origen, allí se mantiene.</div>');
  const needs = !!(n || i.remoteSha);
  if (needs) html.push(`<label class="check"><input type="checkbox" name="sure"/> <span>Entiendo que ${[i.remoteSha ? `se borrará de ${esc(remote)} para todo el equipo` : '', n ? (n === 1 ? 'se perderá ese commit' : 'se perderán esos commits') : ''].filter(Boolean).join(' y ')}</span></label>`);
  body.innerHTML = html.join('');
  const E = dlg.elements;
  ok.textContent = local && i.remoteSha ? `Eliminar local y de ${remote}` : 'Eliminar';
  ok.disabled = needs;
  if (needs) E.sure.onchange = () => { ok.disabled = !E.sure.checked; };

  dlg.onsubmit = async e => {
    e.preventDefault();
    if (ok.disabled) return;
    ok.disabled = true; $('.at-msg', dlg).textContent = 'Eliminando…';
    try {
      const note = await window.api.action(t.path, 'deleteBranchFull', { name, local, remote, localSha: i.localSha, remoteSha: i.remoteSha, switchTo: E.to?.value });
      close();
      toast(`${name} eliminada${local && i.remoteSha ? ` en local y de ${remote}` : local ? ' en local' : ` de ${remote}`}${note ? '\n' + note : ''}${n ? i.recover.map((x, k) => `\nPara recuperarla: git branch ${name}${k ? '-' + (k + 1) : ''} ${short(x)}`).join('') : ''}`, 'ok');
    } catch (err) { close(); toast(cleanErr(err), 'err'); }
    refresh(t, true);
  };
}

// ---------- Inicializar una carpeta como repositorio git ----------
async function initRepoDialog(dir) {
  const info = await window.api.initInfo(dir);
  const kinds = { node: 'Node.js', dotnet: '.NET', python: 'Python', java: 'Java', generic: 'genérico' };
  const dlg = h(`<form class="dialog init-dlg"><h3>${icon('folder', 18)}Inicializar repositorio</h3>
    <div class="note"><span class="mono">${esc(dir)}</span> no es un repositorio git (${info.files} elemento(s)). ¿Quieres convertirla en uno?</div>
    <label>Rama principal</label><input type="text" name="branch" value="main" spellcheck="false"/>
    <label class="check"><input type="checkbox" name="gi" ${info.hasGitignore ? 'disabled' : 'checked'}/> ${info.hasGitignore ? 'Ya tiene .gitignore (se conserva)' : `Crear .gitignore (proyecto ${kinds[info.kind]})`}</label>
    <textarea name="gitignore" rows="6" spellcheck="false" class="${info.hasGitignore ? 'hidden' : ''}">${esc(info.gitignore)}</textarea>
    <label class="check"><input type="checkbox" name="rd" ${info.hasReadme ? 'disabled' : 'checked'}/> ${info.hasReadme ? 'Ya tiene README (se conserva)' : 'Crear README.md'}</label>
    <label class="check"><input type="checkbox" name="commit" checked/> Hacer el commit inicial con todos los archivos</label>
    <input type="text" name="message" value="Commit inicial" spellcheck="false"/>
    <label class="check"><input type="checkbox" name="publish"/> Publicar después en GitHub</label>
    <div class="actions"><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary">Inicializar</button></div></form>`);
  const close = openModal(dlg);
  const E = dlg.elements;
  E.gi.onchange = () => E.gitignore.classList.toggle('hidden', !E.gi.checked);
  E.commit.onchange = () => { E.message.classList.toggle('hidden', !E.commit.checked); E.publish.disabled = !E.commit.checked; if (!E.commit.checked) E.publish.checked = false; };
  $('[data-cancel]', dlg).onclick = () => close();
  dlg.onsubmit = async ev => {
    ev.preventDefault();
    const sb = $('button.primary', dlg);
    sb.disabled = true; sb.textContent = 'Inicializando…';
    try {
      const root = await window.api.initRepo(dir, {
        branch: E.branch.value.trim() || 'main',
        gitignore: E.gi.checked ? E.gitignore.value : '',
        readme: E.rd.checked ? `# ${info.name}\n\nDescribe aquí tu proyecto.\n` : '',
        commit: E.commit.checked, message: E.message.value.trim(),
      });
      const publish = E.publish.checked;
      close();
      await openRepo(root);
      toast(`Repositorio inicializado en ${root}`, 'ok');
      if (publish) publishRepoDialog(root, info.name);
    } catch (e) { toast(cleanErr(e), 'err'); sb.disabled = false; sb.textContent = 'Inicializar'; }
  };
}

// ---------- Publicar un repositorio local en GitHub ----------
async function publishRepoDialog(dir, defName) {
  const dlg = h(`<form class="dialog init-dlg"><h3>${icon('cloud', 18)}Publicar en GitHub</h3>
    <label>Cuenta de GitHub</label><select name="account"><option value="">Cargando cuentas de GitHub CLI…</option></select>
    <label>Nombre del repositorio</label><input type="text" name="name" value="${esc(defName || '')}" spellcheck="false"/>
    <label>Descripción</label><input type="text" name="description" placeholder="Opcional" spellcheck="false"/>
    <label>Visibilidad</label><div class="seg-row">
      <label class="check"><input type="radio" name="visibility" value="private" checked/> Privado</label>
      <label class="check"><input type="radio" name="visibility" value="public"/> Público</label></div>
    <div class="note" data-st>Se crea el repositorio en la cuenta elegida, se añade como remoto "origin" y se sube la rama actual.</div>
    <div class="actions"><button type="button" class="secondary" data-cancel>Cancelar</button><button type="submit" class="primary">Crear y subir</button></div></form>`);
  const close = openModal(dlg);
  const E = dlg.elements;
  $('[data-cancel]', dlg).onclick = () => close();
  const accounts = await window.api.ghAccounts().catch(() => []);
  if (!dlg.isConnected) return;
  E.account.innerHTML = accounts.length
    ? accounts.map(a => `<option value="${esc(a.login)}" ${a.active ? 'selected' : ''}>${esc(a.login)}${a.active ? ' (activa en gh)' : ''}</option>`).join('')
    : '<option value="">No hay sesión en GitHub CLI</option>';
  if (!accounts.length) {
    $('[data-st]', dlg).textContent = 'Inicia sesión con "gh auth login" en una terminal y vuelve a abrir este diálogo.';
    $('button.primary', dlg).disabled = true;
  }
  dlg.onsubmit = async ev => {
    ev.preventDefault();
    const sb = $('button.primary', dlg);
    const vis = [...dlg.querySelectorAll('[name=visibility]')].find(x => x.checked).value;
    sb.disabled = true; sb.textContent = 'Publicando…';
    try {
      const r = await window.api.publishRepo(dir, { account: E.account.value, name: E.name.value.trim(), description: E.description.value.trim(), visibility: vis });
      close();
      toast(`Publicado en GitHub (${vis === 'public' ? 'público' : 'privado'}): ${r.url}`, 'ok', r.url);
      refresh(tab(), true);
    } catch (e) { toast(cleanErr(e), 'err'); sb.disabled = false; sb.textContent = 'Crear y subir'; }
  };
}

// ---------- Buscar un commit y saltar a él en el árbol ----------
// Si el commit no está entre los cargados, carga los commits necesarios hasta llegar a él.
async function goToCommit(hash) {
  const t = tab();
  if (!t?.data) return;
  if (!t.data.commits.some(c => c.hash === hash)) {
    let idx = -1;
    try { idx = await window.api.action(t.path, 'commitIndex', { hash }); } catch { /* sin índice */ }
    if (idx < 0) { toast('Ese commit no está en ninguna rama ni etiqueta visible del árbol.', 'err'); return; }
    t.limit = Math.max(t.limit, Math.ceil((idx + 200) / 500) * 500);
    toast(`Cargando ${t.limit} commits para llegar a ${short(hash)}…`);
    await refresh(t, true);
    if (tab() !== t) return;
  }
  if (searchText && !t._list?.some(c => c.hash === hash)) { $('#search').value = ''; applySearch(); }
  selectCommit(hash, true);
  renderDetail();
}

async function searchCommits(initial = '') {
  const t = tab();
  if (!t?.data) return;
  const dlg = h(`<div class="dialog sc-dlg">
    <div class="fh-top"><h3>${icon('search', 18)}Buscar commit</h3><button class="dt-x" data-x>${icon('close', 16)}</button></div>
    <input type="text" placeholder="SHA (mín. 4 caracteres), texto del mensaje o autor…" spellcheck="false"/>
    <div class="sc-res"><div class="side-empty">Busca en todas las ramas. Enter abre el primero; ↑/↓ para moverte.</div></div></div>`);
  const close = openModal(dlg);
  $('[data-x]', dlg).onclick = () => close();
  const input = $('input', dlg), res = $('.sc-res', dlg);
  let seq = 0, timer, items = [], cur = 0;
  const loaded = new Set(t.data.commits.map(c => c.hash));
  const mark = () => $$('.sc-row', res).forEach((r, i) => r.classList.toggle('on', i === cur));
  const pick = c => { close(); goToCommit(c.hash); };
  const search = async () => {
    const q = input.value.trim(), my = ++seq;
    if (!q) { res.innerHTML = '<div class="side-empty">Busca en todas las ramas. Enter abre el primero; ↑/↓ para moverte.</div>'; items = []; return; }
    res.innerHTML = '<div class="side-empty">Buscando…</div>';
    let r;
    try { r = await window.api.action(t.path, 'findCommits', { query: q }); } catch (e) { r = { error: cleanErr(e) }; }
    if (my !== seq || !dlg.isConnected) return;
    if (r.error) { res.innerHTML = `<div class="side-empty">${esc(r.error)}</div>`; return; }
    items = r; cur = 0;
    res.innerHTML = r.length ? '' : `<div class="side-empty">No hay commits que coincidan con "${esc(q)}".</div>`;
    const ql = q.toLowerCase();
    const hl = s => { const i = s.toLowerCase().indexOf(ql); return i < 0 ? esc(s) : esc(s.slice(0, i)) + `<mark>${esc(s.slice(i, i + q.length))}</mark>` + esc(s.slice(i + q.length)); };
    r.forEach((c, i) => {
      const refs = c.refs ? c.refs.split(',').map(x => x.trim().replace(/^HEAD -> /, '')).filter(x => x && x !== 'HEAD').slice(0, 3) : [];
      const row = h(`<div class="sc-row"><span class="av"></span>
        <div class="fh-main"><div class="s">${hl(c.subject)}</div>
        <div class="m">${c.why === 'autor' ? hl(c.author) : esc(c.author)} · ${esc(relDate(c.date))} · ${esc(fmtDate(c.date))}
          ${refs.map(x => `<span class="sc-ref">${esc(x)}</span>`).join('')}
          ${loaded.has(c.hash) ? '' : '<span class="sc-ref far" title="Se cargarán más commits para llegar a él">más antiguo</span>'}</div></div>
        <span class="mono h">${c.why === 'sha' ? `<mark>${short(c.hash)}</mark>` : short(c.hash)}</span></div>`);
      $('.av', row).appendChild(avatarEl(c));
      row.onclick = () => pick(c);
      row.onmouseenter = () => { cur = i; mark(); };
      res.appendChild(row);
    });
    mark();
  };
  input.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 250); };
  input.onkeydown = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      cur = (cur + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; mark();
      $$('.sc-row', res)[cur]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      clearTimeout(timer);
      if (items.length && input.value.trim()) pick(items[cur]); else search();
    }
  };
  input.value = initial;
  input.focus();
  if (initial) search();
}
