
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
