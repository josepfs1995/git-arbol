/* global ensureAi, refresh, icon, markdown, $, $$, h, esc, tab, state, toast, cleanErr, openModal, renderSidebar, renderGraph, renderDetail,
   closeDiff, fileList, selectCommit, checkout, checkoutRemote, avatarEl, fmtDate, relDate, searchText, highlight, sideItem, section, profile */
// Integraciones por perfil, pull requests abiertos y Jira.
// Se carga antes que app.js; solo define funciones que usan sus utilidades cuando se las llama.

const PROVIDERS = [
  { id: 'github', label: 'GitHub', fields: ['token'], gh: true, tokenUrl: 'https://github.com/settings/tokens/new?scopes=repo,read:org&description=Git%20%C3%81rbol',
    help: 'Token clásico con permisos repo y read:org, o uno fine-grained con acceso a Pull requests (y a Models si quieres usar la IA de GitHub / Copilot). También puedes reutilizar la sesión de GitHub CLI.' },
  { id: 'github-enterprise', label: 'GitHub Enterprise Server', fields: ['host', 'token'], gh: true, help: 'URL de tu servidor y un token con permiso repo.' },
  { id: 'gitlab', label: 'GitLab', fields: ['token'], tokenUrl: 'https://gitlab.com/-/user_settings/personal_access_tokens', help: 'Token personal con permiso api (o read_api si solo quieres consultar).' },
  { id: 'gitlab-self', label: 'GitLab Self-Managed', fields: ['host', 'token'], help: 'URL de tu GitLab y un token personal con permiso api.' },
  { id: 'bitbucket', label: 'Bitbucket', fields: ['username', 'token'], tokenUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
    help: 'Correo de tu cuenta de Atlassian y un API token con permisos de repositorio y pull requests.' },
  { id: 'azure', label: 'Azure DevOps', fields: ['org', 'token'], help: 'Personal Access Token con permiso Code (Read & Write). La organización solo se usa para validar la conexión.' },
  { id: 'jira-cloud', label: 'Jira Cloud', fields: ['host', 'email', 'token'], tokenUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
    help: 'Muestra las incidencias (p. ej. ABC-123) que aparecen en ramas, commits y pull requests.' },
  { id: 'jira-dc', label: 'Jira Data Center', fields: ['host', 'token'], help: 'URL de tu Jira y un Personal Access Token de tu perfil.' },
];
const PROVIDER_LABEL = Object.fromEntries(PROVIDERS.map(p => [p.id, p.label]));
const FIELD = {
  host: { label: 'URL del servidor', ph: 'https://servidor.miempresa.com' },
  token: { label: 'Token', type: 'password' },
  username: { label: 'Correo de Atlassian (o usuario)' },
  email: { label: 'Correo de tu cuenta de Atlassian' },
  org: { label: 'Organización (opcional)', ph: 'https://dev.azure.com/miorg' },
};
const JIRA_RE = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;
const NOT_JIRA = /^(UTF|SHA|ISO|RFC|HTTP|TLS|SSL|AES|CVE|MD|ES|PR|WIP|X)-/;

// Enlaces externos de markdown, Jira, etc.
document.addEventListener('click', e => {
  const a = e.target.closest('[data-href]');
  if (!a) return;
  e.preventDefault();
  window.api.openExternal(a.getAttribute('data-href').replace(/&amp;/g, '&'));
});

// ======================================================================
// Carga de pull requests
// ======================================================================
async function loadPrs(t = tab(), force = false) {
  if (!t?.data) return;
  if (!force && t.prs && (t.prs.state === 'loading' || Date.now() - t.prs.at < 90e3)) return;
  const prev = t.prs?.data;
  t.prs = { state: 'loading', at: Date.now(), data: prev };
  if (t === tab()) renderSidebar();
  try {
    t.prs = { state: 'ok', data: await window.api.prList(state.profileId, t.path), at: Date.now() };
  } catch (e) {
    t.prs = { state: 'error', error: cleanErr(e), data: prev, at: Date.now() };
  }
  if (t === tab()) {
    renderSidebar();
    renderGraph();
    if (String(t.selected).startsWith('PR:')) renderDetail();
  }
}

function prsByBranch(t = tab()) {
  const m = new Map();
  for (const pr of t?.prs?.data?.prs || []) if (!pr.fork && !m.has(pr.source)) m.set(pr.source, pr);
  return m;
}

function prBadge(branch) {
  const pr = prsByBranch().get(branch);
  return pr ? `<span class="prb" title="Pull request #${pr.number} abierto → ${esc(pr.target)}">${icon('pr', 11)}${pr.number}</span>` : '';
}

const STATE_ICON = {
  APPROVED: ['check', 'ok', 'Aprobado'], CHANGES_REQUESTED: ['close', 'err', 'Cambios solicitados'],
  COMMENTED: ['list', 'muted', 'Comentó'], PENDING: ['refresh', 'warn', 'Pendiente'],
};

function prItem(pr, depth) {
  const t = tab();
  const approved = pr.reviewers.filter(r => r.state === 'APPROVED').length;
  const changes = pr.reviewers.some(r => r.state === 'CHANGES_REQUESTED');
  const meta = `${pr.draft ? '<span class="ab">borrador</span>' : ''}${changes ? `<span class="gone">${icon('close', 12)}</span>` : ''}${approved ? `<span class="on">${icon('check', 12)}${approved}</span>` : ''}`;
  const el = sideItem({
    ico: `<span class="pr-ico ${pr.draft ? 'draft' : ''}">${icon('pr', 14)}</span>`, name: `#${pr.number} ${pr.title}`, depth, meta,
    current: t.selected === `PR:${pr.number}`,
    title: `#${pr.number} ${pr.title}\n${pr.source} → ${pr.target}\n${pr.author?.name || pr.author?.login || ''}`,
    onClick: () => openPr(pr.number),
  });
  return el;
}

function prSection() {
  const t = tab(), st = t.prs, d = st?.data;
  const all = d?.prs || [];
  const prs = all.filter(pr => !searchText || `#${pr.number} ${pr.title} ${pr.source} ${pr.target} ${pr.author?.login || ''}`.toLowerCase().includes(searchText));
  const btn = `<button class="sec-btn" data-pr-reload title="Recargar pull requests">${icon('refresh', 13)}</button>`;
  const sec = section('prs', 'Pull requests', 'pr', d?.prs ? prs.length : '…', box => {
    const msg = (text, onClick, cls = '') => {
      const el = h(`<div class="side-empty ${cls}" ${onClick ? 'style="cursor:pointer;font-style:normal"' : ''}>${text}</div>`);
      if (onClick) el.onclick = onClick;
      box.appendChild(el);
    };
    if (!st || (st.state === 'loading' && !d)) return msg('Cargando pull requests…');
    if (st.state === 'error' && !d) return msg(`${esc(st.error)}<br><u>Reintentar</u>`, () => loadPrs(t, true));
    if (d.unsupported) return msg(d.noRemote ? 'El repositorio no tiene remoto.' : `El remoto ${esc(d.host || d.url || '')} no es GitHub, GitLab, Bitbucket ni Azure DevOps.`);
    if (d.needs) {
      return msg(`${icon('plus', 12)} Conectar <b>${esc(PROVIDER_LABEL[d.needs] || d.needs)}</b> en el perfil "${esc(profile()?.name || '')}" para ver los pull requests`,
        () => integrationsDialog(state.profileId, d.needs), 'pr-connect');
    }
    if (d.noAccess) {
      msg(`${icon('close', 12)} ${esc(d.error)}`, null, 'pr-err');
      const acts = h(`<div class="pr-fix"><button class="secondary" data-gh>${icon('terminal', 12)} Reconectar con la sesión de gh</button>
        <button class="secondary" data-int>${icon('plug', 12)} Integraciones…</button></div>`);
      if (!d.provider.startsWith('github')) $('[data-gh]', acts).remove();
      else $('[data-gh]', acts).onclick = async e => {
        e.currentTarget.disabled = true;
        try {
          await window.api.integConnect(state.profileId, d.provider, { useGh: true });
          toast(`GitHub reconectado con la sesión de gh en el perfil "${profile()?.name || ''}"`, 'ok');
          for (const tb of state.tabs) { tb.prs = null; tb.prDetails = null; }
          loadPrs(t, true);
        } catch (err) { toast(cleanErr(err), 'err'); e.currentTarget.disabled = false; }
      };
      $('[data-int]', acts).onclick = () => integrationsDialog(state.profileId, d.provider);
      box.appendChild(acts);
      return;
    }
    if (d.anonymous) {
      msg(`Modo público. ${icon('plus', 12)} <u>Conecta ${esc(PROVIDER_LABEL[d.provider])}</u> para ver tus revisiones y repos privados.`,
        () => integrationsDialog(state.profileId, d.provider), 'pr-connect');
    }
    const groups = d.me && !d.anonymous ? [
      ['mine', 'Míos', prs.filter(p => p.mine)],
      ['assigned', 'Asignados a mí', prs.filter(p => p.assigned)],
      ['review', 'Esperando mi revisión', prs.filter(p => p.reviewRequested)],
      ['all', 'Todos', prs],
    ] : [['all', 'Todos', prs]];
    for (const [key, label, list] of groups) {
      const k = `PR/${key}`;
      const open = !!searchText || t.folders[k] !== false;
      const head = h(`<div class="item folder ${open ? 'open' : ''}" style="padding-left:8px">
        <span class="tw">${icon('chevron', 11)}</span><span class="i-name">${esc(label)}</span><span class="i-meta">${list.length}</span></div>`);
      head.onclick = () => { t.folders[k] = !open; renderSidebar(); };
      box.appendChild(head);
      if (open) {
        if (!list.length) box.appendChild(h('<div class="side-empty" style="padding-left:34px">Ninguno</div>'));
        list.forEach(pr => box.appendChild(prItem(pr, 1)));
      }
    }
    if (st.state === 'error') msg(`No se pudo actualizar: ${esc(st.error)}`);
  }, btn);
  $('[data-pr-reload]', sec).onclick = e => { e.stopPropagation(); loadPrs(t, true); };
  if (st?.state === 'loading') $('[data-pr-reload]', sec).classList.add('spin');
  return sec;
}

function openPr(n) {
  const t = tab();
  t.selected = `PR:${n}`;
  closeDiff();
  $$('.commit-row.selected').forEach(r => r.classList.remove('selected'));
  renderSidebar();
  renderDetail();
}

// ======================================================================
// Detalle del pull request
// ======================================================================
async function renderPrDetail(n) {
  const t = tab(), panel = $('#detail');
  const base = t.prs?.data?.prs?.find(p => p.number === n);
  t.prDetails = t.prDetails || new Map();
  const cached = t.prDetails.get(n);
  if (!cached || Date.now() - cached.at > 60e3) {
    if (!cached && !base) panel.innerHTML = '<div class="dt-top"><span class="sha">Cargando pull request…</span></div>';
    if (!cached?.loading) {
      t.prDetails.set(n, { ...(cached || {}), loading: true, at: cached?.at || 0 });
      window.api.prDetail(state.profileId, t.path, n)
        .then(data => { t.prDetails.set(n, { data, at: Date.now() }); })
        .catch(e => { t.prDetails.set(n, { ...(t.prDetails.get(n) || {}), loading: false, error: cleanErr(e), at: Date.now() }); })
        .finally(() => { if (tab() === t && t.selected === `PR:${n}`) renderPrDetail(n); });
    }
  }
  const info = t.prDetails.get(n);
  const pr = info?.data || base;
  if (!pr) { if (info?.error) panel.innerHTML = `<div class="dt-top"><span class="sha">${esc(info.error)}</span></div>`; return; }
  const provider = pr.provider || t.prs?.data?.provider;
  const scroll = $('.dt-scroll', panel)?.scrollTop || 0;
  panel.dataset.hash = `PR:${n}`;
  panel.innerHTML = '';

  const top = h(`<div class="dt-top"><span class="sha" style="display:flex;align-items:center;gap:6px">${icon('pr', 14)} Pull request de ${esc(PROVIDER_LABEL[provider] || provider || '')}</span><span class="grow"></span>
    <button class="dt-x" data-open title="Abrir en el navegador">${icon('external', 16)}</button><button class="dt-x" data-close title="Cerrar">${icon('close', 16)}</button></div>`);
  $('[data-open]', top).onclick = () => window.api.openExternal(pr.url);
  $('[data-close]', top).onclick = () => { t.selected = null; closeDiff(); renderSidebar(); renderDetail(); };
  panel.appendChild(top);

  const sc = h('<div class="dt-scroll pr-detail"></div>');
  const author = pr.author || {};
  const head = h(`<div class="pr-head"><div class="pr-num">#${pr.number}</div><div class="pr-title">${esc(pr.title)}</div>
    <div class="pr-line"><span class="pr-badge ${pr.draft ? 'draft' : 'open'}">${pr.draft ? 'Borrador' : 'Abierto'}</span>
    <span class="pr-who"></span><b>${esc(author.name || author.login || '')}</b> quiere fusionar <code>${esc(pr.fork && pr.sourceRepo ? pr.sourceRepo + ':' : '')}${esc(pr.source)}</code> en <code>${esc(pr.target)}</code></div>
    <div class="pr-when">${pr.created ? `creado ${relDate(new Date(pr.created).getTime())} · ${fmtDate(new Date(pr.created).getTime())}` : ''}
      <span class="pr-last"></span></div></div>`);
  $('.pr-who', head).appendChild(avatarEl({ author: author.name || author.login, email: author.login, avatar: author.avatar }));
  sc.appendChild(head);

  const jira = h('<div class="jira-row"></div>');
  sc.appendChild(jira);
  fillJira(jira, [pr.title, pr.source, pr.body?.slice(0, 2000)]);

  const remoteHead = pr.fork ? null : t.data.branches.remote.find(r => r.branch === pr.source && r.remote === 'origin') || t.data.branches.remote.find(r => r.branch === pr.source);
  const acts = h(`<div class="pr-acts"><button class="secondary" data-co>${icon('check', 13)} Checkout</button>
    <button class="secondary" data-tree title="Ubicar el último commit del PR en el árbol (trae la rama si no está)">${icon('branch', 13)} Ver en el árbol</button>
    <button class="secondary" data-web>${icon('external', 13)} Abrir</button></div>`);
  $('[data-co]', acts).onclick = async () => {
    if (pr.fork) {
      try { toast(await window.api.action(t.path, 'fetchPr', { number: pr.number, provider, checkout: true }), 'ok'); } catch (e) { toast(cleanErr(e), 'err'); }
      return refresh(t);
    }
    const local = t.data.branches.local.find(b => b.name === pr.source);
    if (local) { if (!local.current) checkout(pr.source); else toast(`Ya estás en ${pr.source}`); } else checkoutRemote({ name: `origin/${pr.source}`, branch: pr.source });
  };
  // Ubica en el árbol el último commit del PR: trae la rama (o el head del fork) si hace falta y salta a él.
  const locate = async btn => {
    if (btn) { btn.disabled = true; btn.classList.add('busy'); }
    try {
      const r = await window.api.action(t.path, 'locatePr', { number: pr.number, provider, source: pr.source, fork: pr.fork, sha: pr.headSha || remoteHead?.hash });
      if (!t.data.commits.some(c => c.hash === r.hash) || (remoteHead && remoteHead.hash !== r.hash) || !remoteHead) await refresh(t, true);
      await goToCommit(r.hash);
      if (r.ref) toast(`#${pr.number}: último commit ${r.hash.slice(0, 7)} en ${r.ref}`, 'ok');
    } catch (e) { toast(cleanErr(e), 'err'); }
    if (btn) { btn.disabled = false; btn.classList.remove('busy'); }
  };
  $('[data-tree]', acts).onclick = e => locate(e.currentTarget);
  const sha = pr.headSha || remoteHead?.hash;
  if (sha) {
    const last = h(`<span> · último commit <a class="pr-sha mono" title="Ubicar en el árbol">${esc(sha.slice(0, 7))}</a>
      <button class="pr-copy" title="Copiar SHA completo">${icon('file', 11)}</button></span>`);
    $('.pr-sha', last).onclick = () => locate($('[data-tree]', acts));
    $('.pr-copy', last).onclick = () => { navigator.clipboard.writeText(sha); toast('SHA copiado', 'ok'); };
    $('.pr-last', head).appendChild(last);
  }
  $('[data-web]', acts).onclick = () => window.api.openExternal(pr.url);
  sc.appendChild(acts);
  sc.appendChild(reviewBox(t, pr, provider));

  const stats = [];
  if (pr.changedFiles != null) stats.push(`${pr.changedFiles} archivo${pr.changedFiles === 1 ? '' : 's'}`);
  if (pr.additions != null) stats.push(`<span class="a">+${pr.additions}</span> <span class="d">−${pr.deletions}</span>`);
  if (pr.commits != null) stats.push(`${pr.commits} commit${pr.commits === 1 ? '' : 's'}`);
  if (pr.comments != null) stats.push(`${pr.comments} comentario${pr.comments === 1 ? '' : 's'}`);
  if (stats.length) sc.appendChild(h(`<div class="pr-stats">${stats.join(' · ')}</div>`));

  const people = (title, list, withState) => {
    if (!list?.length) return;
    const box = h(`<div class="pr-sec"><div class="pr-sec-h">${esc(title)}</div></div>`);
    for (const u of list) {
      const st = withState ? STATE_ICON[u.state] || STATE_ICON.PENDING : null;
      const row = h(`<div class="pr-person"><span class="av"></span><span class="nm">${esc(u.name || u.login)}</span>${st ? `<span class="st ${st[1]}" title="${st[2]}">${icon(st[0], 13)}</span>` : ''}</div>`);
      $('.av', row).appendChild(avatarEl({ author: u.name || u.login, email: u.login, avatar: u.avatar }));
      box.appendChild(row);
    }
    sc.appendChild(box);
  };
  people('Revisores', pr.reviewers, true);
  people('Asignados', pr.assignees, false);
  if (pr.labels?.length) {
    sc.appendChild(h(`<div class="pr-sec"><div class="pr-sec-h">Etiquetas</div><div class="pr-labels">${pr.labels
      .map(l => `<span class="pr-label" style="--lc:${esc(l.color)}">${esc(l.name)}</span>`).join('')}</div></div>`));
  }

  sc.appendChild(h(`<div class="pr-sec"><div class="pr-sec-h">Descripción</div><div class="md">${pr.body?.trim() ? markdown(pr.body) : '<i style="color:var(--text-3)">Sin descripción</i>'}</div></div>`));

  const baseRef = `origin/${pr.target}`, headRef = pr.fork ? `refs/pull/${pr.number}/head` : `origin/${pr.source}`;
  sc.appendChild(commentsSection(t, pr, baseRef, headRef));
  const filesBox = h(`<div class="pr-sec"><div class="pr-sec-h">Archivos ${info?.loading && !info?.data ? '· cargando…' : ''}</div></div>`);
  sc.appendChild(filesBox);
  let files = info?.data?.files;
  if (info?.data && files == null) {
    // Proveedores sin lista de archivos por API (Azure DevOps): se calcula con git local.
    try { files = await window.api.action(t.path, 'rangeFiles', { base: baseRef, head: headRef }); } catch (e) { filesBox.appendChild(h(`<div class="side-empty">${esc(cleanErr(e))}</div>`)); }
  }
  if (files?.length && pr.fork && !info.fetched) {
    // La rama del fork no está en origin: se trae refs/pull/N/head una vez para poder ver los diffs.
    info.fetched = true;
    window.api.action(t.path, 'fetchPr', { number: pr.number, provider }).catch(() => {});
  }
  if (files?.length) {
    filesBox.appendChild(h(`<div class="pr-hint">Clic en un archivo para ver el diff entre <code>${esc(baseRef)}</code> y <code>${esc(headRef)}</code>.</div>`));
    filesBox.appendChild(fileList(files, { mode: 'range', base: baseRef, head: headRef }));
  } else if (info?.data && files) filesBox.appendChild(h('<div class="side-empty">Sin archivos</div>'));
  if (info?.error) sc.appendChild(h(`<div class="side-empty">No se pudo cargar el detalle: ${esc(info.error)}</div>`));

  panel.appendChild(sc);
  sc.scrollTop = scroll;
}

// ======================================================================
// Jira
// ======================================================================
async function fillJira(el, texts) {
  const keys = [...new Set(texts.filter(Boolean).join(' ').match(JIRA_RE) || [])].filter(k => !NOT_JIRA.test(k));
  if (!keys.length) return;
  const pid = state.profileId;
  try {
    const r = await window.api.jiraIssues(pid, keys);
    if (!r.connected || !el.isConnected) return;
    for (const i of r.issues) {
      if (i.error) { el.appendChild(h(`<span class="jira err" title="${esc(i.error)}">${esc(i.key)} · error</span>`)); continue; }
      const chip = h(`<a class="jira ${esc(i.statusColor || '')}" title="${esc(`${i.type || ''} ${i.key}\n${i.summary}\nEstado: ${i.status}${i.assignee ? '\nAsignado: ' + i.assignee : ''}\n\nClic: ver la tarjeta`)}">
        <b>${esc(i.key)}</b><span class="js">${esc(i.status || '')}</span><span class="jt">${esc(i.summary || '')}</span></a>`);
      chip.onclick = e => { e.preventDefault(); e.stopPropagation(); jiraCard(i); };
      el.appendChild(chip);
    }
  } catch { /* Jira es opcional */ }
}

// ======================================================================
// Diálogo de integraciones del perfil
// ======================================================================
async function integrationsDialog(profileId = state.profileId, providerId = 'github') {
  let pid = profileId, sel = providerId;
  let list = await window.api.integList(pid);
  const dlg = h(`<div class="dialog integ"><div class="ig-side">
      <div class="ig-prof"><label>Perfil</label><select></select></div>
      <div class="ig-h">Integraciones</div><div class="ig-list"></div></div>
    <div class="ig-main"></div><button class="dt-x ig-close" title="Cerrar">${icon('close', 16)}</button></div>`);
  const close = openModal(dlg);
  $('.ig-close', dlg).onclick = () => close();
  const profSel = $('.ig-prof select', dlg);
  profSel.innerHTML = state.profiles.map(p => `<option value="${esc(p.id)}" ${p.id === pid ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  profSel.onchange = async () => { pid = profSel.value; list = await window.api.integList(pid); draw(); };

  const afterChange = () => {
    if (pid !== state.profileId) return;
    for (const tb of state.tabs) { tb.prs = null; tb.prDetails = null; }
    loadPrs(tab(), true);
    renderDetail();
  };

  function draw() {
    const side = $('.ig-list', dlg);
    side.innerHTML = '';
    for (const p of PROVIDERS) {
      const c = list[p.id]?.connected;
      const it = h(`<div class="ig-item ${p.id === sel ? 'on' : ''}"><span class="dot ${c ? 'c' : ''}"></span>${esc(p.label)}</div>`);
      it.onclick = () => { sel = p.id; draw(); };
      side.appendChild(it);
    }
    const p = PROVIDERS.find(x => x.id === sel), cur = list[sel];
    const main = $('.ig-main', dlg);
    const profName = state.profiles.find(x => x.id === pid)?.name || '';
    if (cur?.connected) {
      const u = cur.user || {};
      main.innerHTML = `<h2>${esc(p.label)}</h2>
        <div class="ig-card"><span class="av"></span><div class="who"><div class="nm">${esc(u.name || u.login || '')}</div><div class="lg">${esc(u.login || '')}</div></div>
          <span class="ok">${icon('check', 16)} Conectado</span><button class="secondary danger-btn" data-disc>Desconectar</button></div>
        <div class="ig-meta">${cur.host ? `Servidor: <b>${esc(cur.host)}</b><br>` : ''}${cur.username ? `Usuario: <b>${esc(cur.username)}</b><br>` : ''}${cur.email ? `Correo: <b>${esc(cur.email)}</b><br>` : ''}
          ${cur.org ? `Organización: <b>${esc(cur.org)}</b><br>` : ''}Conectado ${cur.via === 'gh' ? 'con la sesión de GitHub CLI' : 'con token'} el ${esc(fmtDate(new Date(cur.connectedAt).getTime()))} · perfil "${esc(profName)}"<br>
          El token se guarda cifrado en este equipo.</div>`;
      $('.av', main).appendChild(avatarEl({ author: u.name || u.login || p.label, email: u.login, avatar: u.avatar }));
      $('[data-disc]', main).onclick = async () => {
        await window.api.integDisconnect(pid, sel);
        list = await window.api.integList(pid);
        draw(); afterChange();
        toast(`${p.label} desconectado del perfil "${profName}"`, 'ok');
      };
      return;
    }
    main.innerHTML = `<h2>${esc(p.label)}</h2><div class="ig-help">${esc(p.help || '')}</div>
      <form class="ig-form">${p.fields.map(f => `<label>${esc(FIELD[f].label)}</label>
        <input type="${FIELD[f].type || 'text'}" name="${f}" placeholder="${esc(f === 'host' && p.id.startsWith('jira') ? 'https://miempresa.atlassian.net' : FIELD[f].ph || '')}"
          value="${esc(f === 'username' || f === 'email' ? (profile()?.authorEmail || '') : '')}" spellcheck="false" autocomplete="off"/>`).join('')}
        <div class="ig-btns"><button type="submit" class="primary">Conectar</button>
          ${p.gh ? `<button type="button" class="secondary" data-gh>${icon('terminal', 13)} Usar sesión de GitHub CLI (gh)</button>` : ''}
          ${p.tokenUrl ? `<button type="button" class="secondary" data-tok>${icon('external', 13)} Crear token</button>` : ''}</div>
        <div class="ig-err"></div></form>
      <div class="ig-meta">Se conectará al perfil <b>${esc(profName)}</b>. Otro perfil puede usar otra cuenta. El token se guarda cifrado en este equipo y no se muestra de nuevo.</div>`;
    const form = $('form', main), err = $('.ig-err', main);
    const go = async (useGh) => {
      const btns = $$('button', form);
      btns.forEach(b => { b.disabled = true; });
      err.textContent = 'Conectando…';
      try {
        const data = Object.fromEntries(p.fields.map(f => [f, form.elements[f].value]));
        await window.api.integConnect(pid, sel, { ...data, useGh });
        list = await window.api.integList(pid);
        draw(); afterChange();
        toast(`${p.label} conectado al perfil "${profName}"`, 'ok');
      } catch (e) {
        err.textContent = cleanErr(e);
        btns.forEach(b => { b.disabled = false; });
      }
    };
    form.onsubmit = e => { e.preventDefault(); go(false); };
    $('[data-gh]', form)?.addEventListener('click', () => go(true));
    $('[data-tok]', form)?.addEventListener('click', () => window.api.openExternal(p.tokenUrl));
  }
  draw();
}

// ======================================================================
// Revisión: aprobar, comentar, solicitar cambios, Copilot e IA
// ======================================================================
function reviewBox(t, pr, provider) {
  t.prReview = t.prReview || {};
  const draft = t.prReview[pr.number] || (t.prReview[pr.number] = { text: '' });
  const gh = String(provider || '').startsWith('github');
  const anon = t.prs?.data?.anonymous;
  const copilot = (pr.reviewers || []).find(r => /copilot/i.test(r.login || r.name || ''));
  const box = h(`<div class="pr-sec pr-review"><div class="pr-sec-h">Tu revisión</div>
    <textarea placeholder="Comentario (obligatorio para comentar o solicitar cambios). Admite markdown." spellcheck="false"></textarea>
    <div class="rv-btns">
      <button class="rv ok" data-ev="APPROVE">${icon('check', 14)} Aprobar</button>
      <button class="rv" data-ev="COMMENT">${icon('list', 14)} Comentar</button>
      <button class="rv bad" data-ev="REQUEST_CHANGES">${icon('close', 14)} Solicitar cambios</button>
    </div>
    <div class="rv-tools">
      <button class="ai-btn" data-ai title="Genera un borrador de revisión con la IA configurada (Ollama o GitHub Models) a partir del diff">${icon('sparkle', 14)}Borrador con IA</button>
      ${gh ? `<button class="secondary" data-copilot ${copilot ? 'disabled' : ''} title="Añade a Copilot como revisor del pull request en GitHub">${icon('eye', 14)}${copilot ? 'Copilot ya es revisor' : 'Pedir revisión a Copilot'}</button>` : ''}
    </div>
    <div class="rv-msg"></div></div>`);
  const ta = $('textarea', box), msg = $('.rv-msg', box);
  ta.value = draft.text;
  ta.oninput = () => { draft.text = ta.value; };
  if (anon) {
    $$('button', box).forEach(b => { if (!b.hasAttribute('data-ai')) b.disabled = true; });
    msg.innerHTML = `Conecta ${esc(PROVIDER_LABEL[provider] || provider)} en el perfil para poder revisar.`;
  }
  if (pr.mine) {
    $$('[data-ev="APPROVE"], [data-ev="REQUEST_CHANGES"]', box).forEach(b => { b.disabled = true; b.title = 'No puedes aprobar ni pedir cambios en tu propio pull request'; });
  }
  const reload = () => {
    t.prDetails?.delete(pr.number);
    loadPrs(t, true);
    if (tab() === t && t.selected === `PR:${pr.number}`) renderDetail();
  };
  $$('[data-ev]', box).forEach(b => {
    b.onclick = async () => {
      const event = b.dataset.ev, body = ta.value.trim();
      if (event !== 'APPROVE' && !body) { msg.textContent = 'Escribe un comentario.'; ta.focus(); return; }
      $$('button', box).forEach(x => { x.disabled = true; });
      msg.textContent = 'Enviando…';
      try {
        await window.api.prReview(state.profileId, t.path, pr.number, { event, body });
        draft.text = '';
        t.prComments?.delete(pr.number);
        toast({ APPROVE: `Pull request #${pr.number} aprobado`, COMMENT: `Comentario enviado en #${pr.number}`, REQUEST_CHANGES: `Cambios solicitados en #${pr.number}` }[event], 'ok', pr.url);
        reload();
      } catch (e) {
        msg.textContent = cleanErr(e);
        $$('button', box).forEach(x => { x.disabled = false; });
      }
    };
  });
  $('[data-ai]', box).onclick = async e => {
    const b = e.currentTarget;
    b.disabled = true; b.classList.add('busy'); b.lastChild.textContent = 'Revisando…';
    try {
      const head = pr.fork ? `refs/pull/${pr.number}/head` : `origin/${pr.source}`;
      const r = await window.api.action(t.path, 'aiReviewPr', { ai: await ensureAi(), base: `origin/${pr.target}`, head, title: pr.title, body: pr.body });
      draft.text = r.text;
      if (box.isConnected) {
        ta.value = r.text;
        const label = { APPROVE: 'Aprobar', COMMENT: 'Comentar', REQUEST_CHANGES: 'Solicitar cambios' }[r.verdict];
        msg.textContent = `La IA sugiere: ${label}. Revisa y edita el texto antes de enviarlo.`;
        $$('[data-ev]', box).forEach(x => x.classList.toggle('suggested', x.dataset.ev === r.verdict));
      }
    } catch (err) { toast(cleanErr(err), 'err'); }
    b.disabled = false; b.classList.remove('busy'); b.lastChild.textContent = 'Borrador con IA';
  };
  $('[data-copilot]', box)?.addEventListener('click', async e => {
    const b = e.currentTarget;
    b.disabled = true; msg.textContent = 'Pidiendo revisión a Copilot…';
    try {
      const r = await window.api.prCopilot(state.profileId, t.path, pr.number);
      msg.textContent = r;
      toast(r, 'ok', pr.url);
      reload();
    } catch (err) { msg.textContent = cleanErr(err); b.disabled = false; }
  });
  return box;
}

// ======================================================================
// Comentarios del pull request (generales, revisiones y en el código)
// ======================================================================
const REVIEW_LBL = { APPROVED: ['Aprobó', 'ok'], CHANGES_REQUESTED: ['Solicitó cambios', 'bad'], COMMENTED: ['Revisó', ''], DISMISSED: ['Revisión descartada', ''], PENDING: ['Revisión pendiente', ''] };

function commentsSection(t, pr, baseRef, headRef) {
  t.prComments = t.prComments || new Map();
  t.prCommentsFilter = t.prCommentsFilter || 'all';
  const st = t.prComments.get(pr.number);
  const box = h(`<div class="pr-sec pr-comments"><div class="pr-sec-h">Conversación <span class="pc-n"></span>
    <span class="grow"></span><button class="pc-reload" title="Volver a cargar los comentarios">${icon('refresh', 12)}</button></div></div>`);
  $('.pc-reload', box).onclick = () => { t.prComments.delete(pr.number); renderDetail(); };
  if (!st || (!st.loading && Date.now() - st.at > 120e3)) {
    t.prComments.set(pr.number, { loading: true, at: Date.now(), data: st?.data });
    window.api.prComments(state.profileId, t.path, pr.number)
      .then(data => t.prComments.set(pr.number, { data, at: Date.now() }))
      .catch(e => t.prComments.set(pr.number, { error: cleanErr(e), at: Date.now(), data: st?.data }))
      .finally(() => { if (tab() === t && t.selected === `PR:${pr.number}`) renderDetail(); });
  }
  const cur = t.prComments.get(pr.number);
  const threads = cur?.data;
  if (!threads) {
    box.appendChild(h(`<div class="side-empty">${cur?.error ? esc(cur.error) : 'Cargando comentarios…'}</div>`));
    return box;
  }
  const count = threads.reduce((a, th) => a + th.comments.length, 0);
  $('.pc-n', box).textContent = `· ${count} comentario(s)`;
  if (!threads.length) { box.appendChild(h('<div class="side-empty">Este pull request no tiene comentarios.</div>')); return box; }
  const nInline = threads.filter(th => th.kind === 'inline').length;
  const tabs = h(`<div class="pc-tabs">
    <button data-f="all">Todo (${threads.length})</button>
    <button data-f="general">Generales (${threads.length - nInline})</button>
    <button data-f="inline">En el código (${nInline})</button></div>`);
  $$('button', tabs).forEach(b => {
    b.classList.toggle('on', b.dataset.f === t.prCommentsFilter);
    b.onclick = () => { t.prCommentsFilter = b.dataset.f; renderDetail(); };
  });
  box.appendChild(tabs);
  const shown = threads.filter(th => t.prCommentsFilter === 'all' || (t.prCommentsFilter === 'inline') === (th.kind === 'inline'));
  for (const th of shown) {
    const el = h(`<div class="pc-thread ${th.kind}${th.resolved ? ' resolved' : ''}"></div>`);
    if (th.kind === 'inline') {
      const hd = h(`<div class="pc-file"><span class="i-ico">${icon('file', 13)}</span><a class="mono" title="Ver el diff de este archivo">${esc(th.path || '')}</a>${th.line ? `<span class="pc-line">línea ${th.line}</span>` : ''}
        ${th.outdated ? '<span class="pc-tag">desactualizado</span>' : ''}${th.resolved === true ? '<span class="pc-tag ok">resuelto</span>' : th.resolved === false ? '<span class="pc-tag warn">sin resolver</span>' : ''}</div>`);
      $('a', hd).onclick = () => openDiff({ mode: 'range', base: baseRef, head: headRef, file: th.path, status: 'M' });
      el.appendChild(hd);
      if (th.hunk) el.appendChild(h(`<pre class="pc-hunk">${th.hunk.split('\n').map(l => `<span class="${l[0] === '+' ? 'a' : l[0] === '-' ? 'd' : l.startsWith('@@') ? 'h' : ''}">${esc(l)}</span>`).join('\n')}</pre>`));
    }
    th.comments.forEach((c, i) => {
      const who = c.author?.name || c.author?.login || 'desconocido';
      const rv = i === 0 && th.kind === 'review' ? REVIEW_LBL[th.state] : null;
      const d = c.date ? new Date(c.date).getTime() : 0;
      const cm = h(`<div class="pc-c ${i ? 'reply' : ''}"><div class="pc-h"><span class="pc-av"></span><b>${esc(who)}</b>
        ${rv ? `<span class="pc-rv ${rv[1]}">${rv[0]}</span>` : ''}<span class="pc-when" title="${d ? esc(fmtDate(d)) : ''}">${d ? esc(relDate(d)) : ''}</span>
        ${i === 0 && th.url ? `<a class="pc-open" title="Abrir en el navegador">${icon('external', 12)}</a>` : ''}</div>
        ${c.body.trim() ? `<div class="md">${markdown(c.body)}</div>` : ''}</div>`);
      $('.pc-av', cm).appendChild(avatarEl({ author: who, email: c.author?.login, avatar: c.author?.avatar }));
      const op = $('.pc-open', cm);
      if (op) op.onclick = () => window.api.openExternal(th.url);
      el.appendChild(cm);
    });
    box.appendChild(el);
  }
  return box;
}

// ======================================================================
// Tarjeta de Jira (descripción, datos y últimos comentarios)
// ======================================================================
function jiraCard(i) {
  const when = d => (d ? `${relDate(new Date(d).getTime())} · ${fmtDate(new Date(d).getTime())}` : '');
  const meta = [
    ['Tipo', i.type], ['Estado', i.status], ['Prioridad', i.priority], ['Asignado', i.assignee || 'Sin asignar'], ['Informador', i.reporter],
    ['Padre', i.parent ? `${i.parent.key} · ${i.parent.summary || ''}` : ''], ['Componentes', i.components?.join(', ')],
    ['Versiones', i.fixVersions?.join(', ')], ['Etiquetas', i.labels?.join(', ')], ['Actualizada', when(i.updated)],
  ].filter(([, v]) => v);
  const dlg = h(`<div class="dialog jc-dlg">
    <div class="fh-top"><h3><span class="jira ${esc(i.statusColor || '')}"><b>${esc(i.key)}</b><span class="js">${esc(i.status || '')}</span></span>${esc(i.summary || '')}</h3>
      <button class="dt-x" data-x>${icon('close', 16)}</button></div>
    <div class="jc-body"><div class="jc-meta">${meta.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>
      <div class="pr-sec-h">Descripción</div><div class="md jc-desc">${i.description ? markdown(i.description) : '<i style="color:var(--text-3)">Sin descripción</i>'}</div>
      ${i.comments?.length ? `<div class="pr-sec-h">Últimos comentarios (${i.comments.length} de ${i.commentCount})</div>
        ${i.comments.map(c => `<div class="pc-thread"><div class="pc-c"><div class="pc-h"><b>${esc(c.author || '')}</b><span class="pc-when">${esc(when(c.date))}</span></div>
          <div class="md">${markdown(c.body)}</div></div></div>`).join('')}` : ''}</div>
    <div class="actions"><button class="secondary" data-copy>${icon('file', 14)} Copiar clave</button><button class="primary" data-open>${icon('external', 14)} Abrir en Jira</button></div></div>`);
  const close = openModal(dlg);
  $('[data-x]', dlg).onclick = () => close();
  $('[data-copy]', dlg).onclick = () => { navigator.clipboard.writeText(i.key); toast(`${i.key} copiado`, 'ok'); };
  $('[data-open]', dlg).onclick = () => window.api.openExternal(i.url);
}

// Claves de Jira en unos textos → datos de las incidencias (para la IA). Vacío si el perfil no tiene Jira.
async function jiraContext(texts) {
  const keys = [...new Set(texts.filter(Boolean).join(' ').match(JIRA_RE) || [])].filter(k => !NOT_JIRA.test(k)).slice(0, 5);
  if (!keys.length) return [];
  try {
    const r = await window.api.jiraIssues(state.profileId, keys);
    return r.connected ? r.issues.filter(i => !i.error) : [];
  } catch { return []; }
}
