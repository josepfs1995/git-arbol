// Proceso principal: ventana, persistencia, todas las llamadas a git, pull requests y Ollama.
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { execFile, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const integ = require('./integrations');

const US = '\x1f'; // separador de campos
const RS = '\x1e'; // separador de registros
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

function run(cmd, cwd, args, extraEnv = {}, timeout = 0) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, {
      cwd,
      timeout,
      maxBuffer: 256 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', LC_ALL: 'C', ...extraEnv },
    }, (err, stdout, stderr) => {
      if (err) {
        const msg = [stdout, stderr].map(s => (s || '').toString().trim()).filter(Boolean).join('\n');
        reject(new Error(msg || err.message));
      } else resolve(stdout.toString());
    });
  });
}
// Identidad del perfil activo: si tiene nombre/correo, se aplica a todo lo que haga git (commits, merges, stashes…).
// Cada acción llega con la identidad de su perfil y se guarda en un contexto propio de esa llamada.
const { AsyncLocalStorage } = require('async_hooks');
const callIdentity = new AsyncLocalStorage();
let identity = null;
const normId = id => (id && (id.name || id.email || id.profileId) ? { name: id.name || '', email: id.email || '', profileId: id.profileId || null } : null);
const identityArgs = () => {
  const id = callIdentity.getStore() !== undefined ? callIdentity.getStore() : identity;
  return [
    ...(id?.name ? ['-c', `user.name=${id.name}`] : []),
    ...(id?.email ? ['-c', `user.email=${id.email}`] : []),
  ];
};
// fetch / pull / push con la cuenta de GitHub del perfil activo (su integración de GitHub), en lugar de la única
// cuenta que guarda el gestor de credenciales del sistema para github.com. Solo afecta a URL https de github.com;
// el token va en una variable de entorno del proceso de git, nunca en los argumentos.
const NET_CMDS = new Set(['fetch', 'pull', 'push', 'ls-remote']);
function netAuth(args) {
  if (!NET_CMDS.has(args[0])) return null;
  const id = callIdentity.getStore() !== undefined ? callIdentity.getStore() : identity;
  let token = '';
  try { token = id?.profileId ? integ.githubToken(id.profileId) : ''; } catch { token = ''; }
  if (!token) return null;
  return {
    args: ['-c', 'credential.https://github.com.helper=',
      '-c', 'credential.https://github.com.helper=!f() { test "$1" = get && echo username=x-access-token && echo "password=$GIT_ARBOL_GH_TOKEN"; }; f'],
    env: { GIT_ARBOL_GH_TOKEN: token },
  };
}
const GH_NOT_FOUND = /Repository not found|repository '[^']*github\.com[^']*' not found|Authentication failed for 'https:\/\/github\.com|could not read Username for 'https:\/\/github\.com/i;
const git = async (cwd, args, env, timeout) => {
  const na = netAuth(args);
  try {
    return await run('git', cwd, ['-c', 'core.quotepath=false', '-c', 'color.ui=false', ...identityArgs(), ...(na?.args || []), ...args], { ...(env || {}), ...(na?.env || {}) }, timeout);
  } catch (e) {
    if (NET_CMDS.has(args[0]) && GH_NOT_FOUND.test(e.message)) {
      e.message += na
        ? '\n\nGit Árbol usó la cuenta de GitHub conectada en el perfil activo y GitHub no le da acceso a este repositorio (o ya no existe). Si es de otra cuenta, cambia al perfil que la tenga o reconecta GitHub en las integraciones del perfil con esa cuenta.'
        : '\n\nSi el repositorio es privado, git está usando una cuenta de GitHub sin acceso (la que guarda el gestor de credenciales de Windows). Conecta GitHub en las integraciones del perfil activo con la cuenta dueña del repositorio: Git Árbol la usará para fetch, pull y push.';
    }
    throw e;
  }
};

// ---------- Persistencia ----------
const statePath = () => path.join(app.getPath('userData'), 'estado.json');
function loadState() {
  try { return JSON.parse(fs.readFileSync(statePath(), 'utf8')); } catch { return { tabs: [], active: 0 }; }
}
function saveState(s) {
  try { fs.writeFileSync(statePath(), JSON.stringify(s, null, 2)); } catch { /* ignorar */ }
}

// ---------- Lecturas ----------
// Refs que se muestran en el árbol: ramas, remotas, etiquetas y HEAD. Se dejan fuera refs internas de otras
// herramientas (p. ej. refs/agents/*/checkpoints de los agentes de IA, refs/gitkraken/*) y el stash (va aparte).
const VISIBLE_REFS = ['--branches', '--remotes', '--tags', 'HEAD'];

function inRepo(cwd, file) {
  const root = path.resolve(cwd), full = path.resolve(root, file);
  if (full !== root && !full.toLowerCase().startsWith(root.toLowerCase() + path.sep)) throw new Error('Ruta fuera del repositorio.');
  return full;
}

// Cambia de rama guardando antes los cambios sin confirmar en un stash (como pide el flujo de trabajo:
// los cambios se quedan en el stash y se recuperan con Pop cuando se vuelva).
async function switchWithStash(cwd, switchArgs, target) {
  const st = await readStatus(cwd);
  if (st.merging || st.rebasing) throw new Error('Hay un merge o rebase en curso: termínalo o abórtalo antes de cambiar de rama.');
  let msg = '';
  if (st.total) {
    const from = await currentBranch(cwd) || 'HEAD';
    msg = `Auto stash de ${from} antes de cambiar a ${target}`;
    await git(cwd, ['stash', 'push', '--include-untracked', '-m', msg]);
  }
  try {
    await git(cwd, switchArgs);
  } catch (e) {
    if (msg) await git(cwd, ['stash', 'pop', '--index']).catch(() => git(cwd, ['stash', 'pop']).catch(() => {}));
    throw e;
  }
  return msg ? `Tus ${st.total} cambio(s) quedaron en el stash "${msg}".` : '';
}

async function repoRoot(dir) {
  return (await git(dir, ['rev-parse', '--show-toplevel'])).trim().replace(/\//g, path.sep);
}

function avatarUrl(email) {
  const e = (email || '').trim().toLowerCase();
  const gh = e.match(/^(?:(\d+)\+)?([^@]+)@users\.noreply\.github\.com$/);
  if (gh) return gh[1] ? `https://avatars.githubusercontent.com/u/${gh[1]}?s=64` : `https://github.com/${gh[2]}.png?size=64`;
  const md5 = crypto.createHash('md5').update(e).digest('hex');
  return `https://www.gravatar.com/avatar/${md5}?s=64&d=404`;
}

async function readCommits(cwd, limit) {
  const fmt = ['%H', '%P', '%an', '%ae', '%at', '%ct', '%s', '%D'].join('%x1f') + '%x1e';
  let out;
  try {
    out = await git(cwd, ['log', ...VISIBLE_REFS, '--date-order', `-n${limit}`, `--pretty=format:${fmt}`]);
  } catch (e) {
    if (/does not have any commits|bad default revision|unknown revision/i.test(e.message)) return [];
    throw e;
  }
  return out.split(RS).map(r => r.replace(/^\n/, '')).filter(Boolean).map(r => {
    const [hash, parents, author, email, at, ct, subject, refs] = r.split(US);
    return {
      hash, author, email, subject,
      parents: parents ? parents.split(' ') : [],
      date: Number(at) * 1000,
      cdate: Number(ct) * 1000,
      refs: refs ? refs.split(', ').filter(Boolean) : [],
      avatar: avatarUrl(email),
    };
  });
}

function jiraKeyIn(name) {
  const k = (name.match(/(?:^|[^A-Za-z0-9])([A-Z][A-Z0-9]{1,9}-\d{1,6})(?![0-9])/) || [])[1];
  return k && !/^(UTF|SHA|ISO|RFC|HTTP|TLS|SSL|AES|CVE|MD|ES|PR|WIP|X)-/.test(k) ? k : null;
}

async function readBranches(cwd) {
  const out = await git(cwd, ['for-each-ref', 'refs/heads', 'refs/remotes',
    '--format=%(refname)%1f%(refname:short)%1f%(objectname)%1f%(upstream:short)%1f%(upstream:track)%1f%(HEAD)%1f%(committerdate:unix)']);
  const local = [], remote = [];
  for (const line of out.split('\n').filter(Boolean)) {
    const [ref, short, hash, upstream, track, head, cdate] = line.split(US);
    if (ref.startsWith('refs/heads/')) {
      local.push({ name: short, hash, upstream, track, current: head === '*', date: Number(cdate) * 1000 });
    } else if (!ref.endsWith('/HEAD')) {
      const slash = short.indexOf('/');
      remote.push({ name: short, remote: short.slice(0, slash), branch: short.slice(slash + 1), hash, date: Number(cdate) * 1000 });
    }
  }
  const remoteByName = new Map(remote.map(r => [r.name, r]));
  for (const b of local) {
    const rem = (b.upstream && remoteByName.get(b.upstream)) || remoteByName.get(`origin/${b.name}`);
    b.onRemote = !!rem;
    b.remoteRef = rem ? rem.name : null;
    b.remoteHash = rem ? rem.hash : null;
    b.upstreamGone = /gone/.test(b.track || '');
    const a = (b.track || '').match(/ahead (\d+)/), be = (b.track || '').match(/behind (\d+)/);
    b.ahead = a ? Number(a[1]) : 0;
    b.behind = be ? Number(be[1]) : 0;
  }
  const localNames = new Set(local.map(b => b.name));
  for (const r of remote) r.hasLocal = localNames.has(r.branch);
  // Tarea de Jira de cada rama: la guardada al crearla desde un ticket o, si no, la clave que aparece en el nombre.
  const linked = new Map();
  const cfgOut = await git(cwd, ['config', '--get-regexp', '^branch\\..*\\.jiraissue$']).catch(() => '');
  for (const l of cfgOut.split('\n').filter(Boolean)) {
    const m = l.match(/^branch\.(.+)\.jiraissue\s+(\S+)$/i);
    if (m) linked.set(m[1], m[2]);
  }
  for (const b of local) b.jira = linked.get(b.name) || jiraKeyIn(b.name);
  return { local, remote };
}

async function readTags(cwd) {
  const out = await git(cwd, ['for-each-ref', 'refs/tags', '--sort=-creatordate', '--format=%(refname:short)%1f%(objectname)%1f%(*objectname)']);
  return out.split('\n').filter(Boolean).map(l => { const [name, h, peeled] = l.split(US); return { name, hash: peeled || h }; });
}

async function readWorktrees(cwd) {
  const out = await git(cwd, ['worktree', 'list', '--porcelain']);
  const list = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9).replace(/\//g, path.sep) }; list.push(cur); }
    else if (!cur) continue;
    else if (line.startsWith('HEAD ')) cur.hash = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace('refs/heads/', '');
    else if (line === 'detached') cur.detached = true;
    else if (line === 'bare') cur.bare = true;
    else if (line.startsWith('locked')) cur.locked = true;
    else if (line.startsWith('prunable')) cur.prunable = true;
  }
  return list;
}

async function readStashes(cwd) {
  const out = await git(cwd, ['stash', 'list', '--format=%gd%x1f%H%x1f%P%x1f%gs%x1f%ct%x1f%an%x1f%ae']);
  return out.split('\n').filter(Boolean).map(l => {
    const [ref, hash, parents, msg, ct, an, ae] = l.split(US);
    return { ref, hash, parent: (parents || '').split(' ')[0], message: msg, date: Number(ct) * 1000, author: an, email: ae };
  });
}

async function readStatus(cwd) {
  const out = await git(cwd, ['status', '--porcelain=v1', '-z', '-b', '--untracked-files=all']);
  const parts = out.split('\0');
  const head = parts[0].startsWith('## ') ? parts.shift().slice(3) : '';
  const staged = [], unstaged = [], conflicts = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e || e.length < 4) continue;
    const X = e[0], Y = e[1], p = e.slice(3);
    let from = null;
    if ('RC'.includes(X) || 'RC'.includes(Y)) from = parts[++i];
    if (X === '?' && Y === '?') { unstaged.push({ status: 'A', path: p, untracked: true }); continue; }
    if (X === 'U' || Y === 'U' || (X === 'A' && Y === 'A') || (X === 'D' && Y === 'D')) { conflicts.push({ status: 'U', path: p }); continue; }
    if (X !== ' ') staged.push({ status: X, path: p, from });
    if (Y !== ' ') unstaged.push({ status: Y, path: p });
  }
  const gp = async n => path.resolve(cwd, (await git(cwd, ['rev-parse', '--git-path', n])).trim());
  const merging = fs.existsSync(await gp('MERGE_HEAD'));
  const rebasing = fs.existsSync(await gp('rebase-merge')) || fs.existsSync(await gp('rebase-apply'));
  const picking = fs.existsSync(await gp('CHERRY_PICK_HEAD'));
  const total = new Set([...staged, ...unstaged, ...conflicts].map(f => f.path)).size;
  return { head, staged, unstaged, conflicts, total, merging, rebasing, picking };
}

function parseRemoteUrl(url) {
  if (!url) return null;
  let u = url.trim().replace(/\.git$/, '');
  let m;
  if ((m = u.match(/^git@ssh\.dev\.azure\.com:v3\/([^/]+)\/([^/]+)\/(.+)$/))) return { provider: 'azure', web: `https://dev.azure.com/${m[1]}/${m[2]}/_git/${m[3]}` };
  if ((m = u.match(/^git@([^:]+):(.+)$/))) u = `https://${m[1]}/${m[2]}`;
  else if ((m = u.match(/^ssh:\/\/(?:[^@]+@)?([^/:]+)(?::\d+)?\/(.+)$/))) u = `https://${m[1]}/${m[2]}`;
  u = u.replace(/^https?:\/\/[^@/]+@/, 'https://');
  if (!/^https?:\/\//.test(u)) return null;
  const host = new URL(u).host;
  const provider = /github/.test(host) ? 'github' : /gitlab/.test(host) ? 'gitlab' : /dev\.azure\.com|visualstudio\.com/.test(host) ? 'azure' : /bitbucket/.test(host) ? 'bitbucket' : 'other';
  return { provider, web: u };
}

async function readRemotes(cwd) {
  const out = await git(cwd, ['remote', '-v']).catch(() => '');
  const map = new Map();
  for (const l of out.split('\n')) {
    const m = l.match(/^(\S+)\s+(\S+)\s+\(fetch\)/);
    if (m) map.set(m[1], { name: m[1], url: m[2], ...(parseRemoteUrl(m[2]) || {}) });
  }
  return [...map.values()];
}

async function snapshot(dir, limit = 1500) {
  const cwd = await repoRoot(dir);
  const [commits, branches, tags, worktrees, stashes, status, head, remotes] = await Promise.all([
    readCommits(cwd, limit), readBranches(cwd), readTags(cwd), readWorktrees(cwd),
    readStashes(cwd), readStatus(cwd),
    git(cwd, ['rev-parse', 'HEAD']).then(s => s.trim()).catch(() => null),
    readRemotes(cwd),
  ]);
  return { path: cwd, name: path.basename(cwd), commits, branches, tags, worktrees, stashes, status, head, remotes, limit };
}

// ---------- Diff de un archivo ----------
async function diffFile(cwd, { hash, file, from, mode, base, head }) {
  const ctx = '-U100000';
  let out;
  if (mode === 'untracked') {
    const full = path.join(cwd, file);
    const buf = fs.readFileSync(full);
    if (buf.subarray(0, 8000).includes(0)) return { binary: true, text: '' };
    const lines = buf.toString('utf8').replace(/\r?\n$/, '').split(/\r?\n/);
    return { binary: false, text: `@@ -0,0 +1,${lines.length} @@\n` + lines.map(l => '+' + l).join('\n') };
  }
  const paths = from && from !== file ? ['--', from, file] : ['--', file];
  if (mode === 'unstaged') out = await git(cwd, ['diff', '--no-ext-diff', '-M', ctx, ...paths]);
  else if (mode === 'staged') out = await git(cwd, ['diff', '--cached', '--no-ext-diff', '-M', ctx, ...paths]);
  else if (mode === 'range') {
    // Archivos de un pull request: lo que cambia en head desde su punto en común con base.
    for (const ref of [base, head]) {
      try { await git(cwd, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]); } catch {
        throw new Error(`No tengo "${ref}" en local. Pulsa Fetch para traer las ramas del pull request.`);
      }
    }
    out = await git(cwd, ['diff', '--no-ext-diff', '-M', ctx, `${base}...${head}`, ...paths]);
  } else {
    const parents = (await git(cwd, ['rev-list', '--parents', '-n1', hash])).trim().split(' ').slice(1);
    out = await git(cwd, ['diff', '--no-ext-diff', '-M', ctx, parents[0] || EMPTY_TREE, hash, ...paths]);
  }
  if (/^Binary files .* differ$/m.test(out)) return { binary: true, text: '' };
  const at = out.indexOf('\n@@');
  return { binary: false, text: at >= 0 ? out.slice(at + 1) : '' };
}

// ---------- IA: Ollama (local) o GitHub Models (Copilot) ----------
async function ollamaChat(cfg, system, user, json) {
  const url = (cfg?.url || 'http://localhost:11434').replace(/\/+$/, '');
  if (!cfg?.model) throw new Error('Elige un modelo de Ollama en la configuración de IA.');
  const body = {
    model: cfg.model, stream: false, think: false,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    options: { temperature: 0.1, num_ctx: 16384 },
  };
  if (json) body.format = 'json';
  const call = async b => {
    const res = await fetch(`${url}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b),
      signal: AbortSignal.timeout(300000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Ollama (${res.status}): ${text.slice(0, 300)}`);
    return JSON.parse(text).message?.content || '';
  };
  try {
    return await call(body);
  } catch (e) {
    if (/think/i.test(e.message)) { delete body.think; return call(body); }
    if (/fetch failed|ECONNREFUSED/i.test(e.message + (e.cause?.message || ''))) throw new Error(`No se pudo conectar con Ollama en ${url}. ¿Está arrancado?`);
    throw e;
  }
}

const GH_MODELS = 'https://models.github.ai';
function ghModelsHeaders(cfg) {
  const token = integ.githubToken(cfg?.profileId);
  if (!token) throw new Error('Conecta GitHub en las integraciones de este perfil para usar GitHub Models / Copilot.');
  return { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' };
}
async function githubChat(cfg, system, user, json) {
  if (!cfg?.ghModel) throw new Error('Elige un modelo de GitHub en la configuración de IA.');
  const body = { model: cfg.ghModel, temperature: 0.1, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
  if (json) body.response_format = { type: 'json_object' };
  const call = async b => {
    const res = await fetch(`${GH_MODELS}/inference/chat/completions`, { method: 'POST', headers: ghModelsHeaders(cfg), body: JSON.stringify(b), signal: AbortSignal.timeout(180000) });
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 300);
      try { const j = JSON.parse(text); msg = j.error?.message || j.message || msg; } catch { /* texto */ }
      const e = new Error(`GitHub Models (${res.status}): ${msg}`);
      e.status = res.status;
      throw e;
    }
    return JSON.parse(text).choices?.[0]?.message?.content || '';
  };
  try {
    return await call(body);
  } catch (e) {
    if (json && e.status === 400 && /response_format|json/i.test(e.message)) { delete body.response_format; return call(body); }
    if (e.status === 401 || e.status === 403) throw new Error(`${e.message}\nEl token de GitHub del perfil necesita el permiso "Models" (o usa la sesión de gh).`);
    throw e;
  }
}
// ---------- GitHub Copilot (tu licencia) mediante la CLI oficial: gh copilot -- -p "<prompt>" ----------
// Se ejecuta en una carpeta temporal vacía y sin permitir herramientas: solo responde texto, no toca archivos ni ejecuta comandos.
// ---------- Atender una tarea con un agente de IA (VS Code + Copilot, Copilot CLI, Claude Code) ----------
function whereExe(name) {
  return new Promise(res => execFile('where.exe', [name], { windowsHide: true }, (e, out) => res(e ? null : String(out).split(/\r?\n/).find(Boolean) || null)));
}
async function aiAgents() {
  const vsc = [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'), 'C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd']
    .find(p => fs.existsSync(p)) || await whereExe('code.cmd');
  const copilotExe = path.join(process.env.LOCALAPPDATA || '', 'GitHub CLI', 'copilot', 'copilot.exe');
  const gh = ghPath();
  const claude = await whereExe('claude.exe') || await whereExe('claude.cmd') || await whereExe('claude');
  return {
    vscode: vsc ? { path: vsc } : null,
    copilot: fs.existsSync(copilotExe) && (gh !== 'gh' || await whereExe('gh.exe')) ? { path: gh } : null,
    claude: claude ? { path: claude } : null,
  };
}

// Escribe la tarea (y sus imágenes) dentro de .git, para que el agente la lea sin que acabe en un commit.
async function writeTaskFiles(cwd, key, prompt, images) {
  const rel = (await git(cwd, ['rev-parse', '--git-path', 'git-arbol/jira'])).trim();
  const dir = path.resolve(cwd, rel);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${key}.md`);
  fs.writeFileSync(file, prompt, 'utf8');
  const imgs = [];
  for (const im of (images || []).slice(0, 8)) {
    const m = String(im.data || '').match(/^data:image\/(png|jpe?g|gif|webp|bmp);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) continue;
    const safe = String(im.name || 'imagen').replace(/[^\w.\-]+/g, '_').slice(0, 80);
    const p = path.join(dir, `${key}-${safe}`);
    fs.writeFileSync(p, Buffer.from(m[2], 'base64'));
    imgs.push(p);
  }
  return { file, imgs };
}



// Lee los workflows del repositorio para saber cuáles se pueden lanzar a mano (workflow_dispatch) y con qué inputs.
function workflowDispatchMeta(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const onLine = lines.findIndex(l => /^(on|"on"|'on'|true):/.test(l));
  if (onLine < 0 || !/workflow_dispatch/.test(lines.slice(onLine, onLine + 80).join('\n'))) {
    return { dispatch: /^on:\s*\[?[^\n]*workflow_dispatch/m.test(text), inputs: [] };
  }
  const ind = l => l.match(/^ */)[0].length;
  const unq = v => String(v ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
  const wd = lines.findIndex((l, i) => i > onLine && /^\s+workflow_dispatch\s*:/.test(l));
  if (wd < 0) return { dispatch: true, inputs: [] };
  const base = ind(lines[wd]);
  let i = wd + 1;
  while (i < lines.length && (!lines[i].trim() || lines[i].trim().startsWith('#'))) i++;
  if (i >= lines.length || ind(lines[i]) <= base || !/^\s+inputs\s*:/.test(lines[i])) return { dispatch: true, inputs: [] };
  const inBase = ind(lines[i]);
  const inputs = [];
  let cur = null, listKey = null, keyInd = -1;
  for (i++; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || l.trim().startsWith('#')) continue;
    const d = ind(l);
    if (d <= inBase) break;
    const m = l.match(/^\s*([\w-]+)\s*:\s*(.*)$/);
    if (keyInd < 0 || d === keyInd) {
      if (m) { keyInd = d; cur = { name: m[1], description: '', required: false, default: '', type: 'string', options: [] }; inputs.push(cur); listKey = null; }
      continue;
    }
    if (!cur) continue;
    const li = l.match(/^\s*-\s*(.*)$/);
    if (li && listKey === 'options') { cur.options.push(unq(li[1])); continue; }
    if (m) {
      const [, k, v] = m;
      listKey = null;
      if (k === 'options') {
        listKey = 'options';
        const inline = v.trim().match(/^\[(.*)\]$/);
        if (inline) cur.options = inline[1].split(',').map(unq).filter(Boolean);
      } else if (k === 'required') cur.required = /^true$/i.test(unq(v));
      else if (['description', 'default', 'type'].includes(k)) cur[k] = unq(v);
    }
  }
  return { dispatch: true, inputs: inputs.slice(0, 25) };
}
async function workflowsMeta(cwd, paths) {
  const root = path.resolve((await git(cwd, ['rev-parse', '--show-toplevel'])).trim());
  const out = {};
  for (const p of (paths || []).slice(0, 100)) {
    if (!/^\.github\/workflows\/[\w./-]+\.ya?ml$/.test(p)) continue;
    try { out[p] = workflowDispatchMeta(fs.readFileSync(inRepo(root, p), 'utf8')); } catch { out[p] = null; }
  }
  return out;
}

// ---------- OpenSpec (spec-driven development): cambios abiertos, tareas y comandos del agente ----------
async function openspecInfo(cwd) {
  const root = path.resolve((await git(cwd, ['rev-parse', '--show-toplevel'])).trim());
  const dir = path.join(root, 'openspec');
  if (!fs.existsSync(path.join(dir, 'config.yaml')) && !fs.existsSync(path.join(dir, 'config.yml')) && !fs.existsSync(path.join(dir, 'project.md')) && !fs.existsSync(path.join(dir, 'changes'))) return { enabled: false };
  const dirs = p => { try { return fs.readdirSync(p, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { return []; } };
  const changes = [];
  for (const name of dirs(path.join(dir, 'changes')).filter(n => n !== 'archive')) {
    const p = path.join(dir, 'changes', name);
    const rd = f => { try { return fs.readFileSync(path.join(p, f), 'utf8'); } catch { return ''; } };
    const tasks = rd('tasks.md'), prop = rd('proposal.md'), meta = rd('.openspec.yaml');
    const done = (tasks.match(/^\s*[-*] \[[xX]\]/gm) || []).length, total = done + (tasks.match(/^\s*[-*] \[ \]/gm) || []).length;
    const why = ((prop.match(/^##\s*(?:Motivo|Why|Por qu[eé]|Contexto)\s*\n+([\s\S]*?)(?=\n##|$)/im) || [])[1] || prop.replace(/^#.*$/gm, '')).trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ');
    let created = (meta.match(/created:\s*([0-9-]+)/) || [])[1];
    if (!created) { try { created = fs.statSync(p).mtime.toISOString().slice(0, 10); } catch { created = ''; } }
    changes.push({ name, done, total, why: cut(why, 400), created, specs: dirs(path.join(p, 'specs')) });
  }
  changes.sort((a, b) => String(b.created).localeCompare(String(a.created)) || a.name.localeCompare(b.name));
  // Comandos del agente: prompt files de VS Code (.github/prompts/opsx-*.prompt.md) o comandos de Claude (.claude/commands/opsx/*.md).
  const commands = {};
  try {
    for (const f of fs.readdirSync(path.join(root, '.github', 'prompts'))) {
      const m = f.match(/^((?:opsx|openspec)[-_]([a-z]+))\.prompt\.md$/i);
      if (m) commands[m[2].toLowerCase() === 'proposal' ? 'propose' : m[2].toLowerCase()] = { vscode: '/' + m[1], file: `.github/prompts/${f}` };
    }
  } catch { /* sin prompts */ }
  for (const k of ['propose', 'apply', 'archive', 'explore', 'update', 'sync']) {
    const f = path.join(root, '.claude', 'commands', 'opsx', `${k}.md`);
    if (fs.existsSync(f)) (commands[k] ||= {}).claude = `/opsx:${k}`;
  }
  const archived = dirs(path.join(dir, 'changes', 'archive')).length;
  return { enabled: true, changes, specs: dirs(path.join(dir, 'specs')).length, archived, commands };
}
async function openspecChange(cwd, name) {
  if (!/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(name || '')) throw new Error('Nombre de cambio no válido.');
  const root = path.resolve((await git(cwd, ['rev-parse', '--show-toplevel'])).trim());
  const p = path.join(root, 'openspec', 'changes', name);
  if (!fs.existsSync(p)) throw new Error(`No existe el cambio ${name}.`);
  const rd = f => { try { return fs.readFileSync(path.join(p, f), 'utf8'); } catch { return ''; } };
  const specs = [];
  const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(d, e.name), rel + e.name + '/'); else if (/\.md$/.test(e.name) && specs.length < 20) specs.push({ path: rel + e.name, text: cut(fs.readFileSync(path.join(d, e.name), 'utf8'), 20000) }); } };
  try { walk(path.join(p, 'specs'), ''); } catch { /* sin specs */ }
  return { name, path: path.relative(root, p).replace(/\\/g, '/'), proposal: rd('proposal.md'), design: rd('design.md'), tasks: rd('tasks.md'), specs };
}

// prompt: lo que se envía al agente (un comando como "/opsx-propose …" va en una sola línea).
// context: detalle de la tarea; se guarda en <clave>.md y se adjunta (VS Code) o se cita por ruta (agentes de terminal).
async function attendIssue(cwd, { agent, key, prompt, context, images, dryRun }) {
  // key: clave de Jira (PEGA-123) o nombre de un cambio de OpenSpec (kebab-case).
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key || '') && !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(key || '')) throw new Error('Identificador de tarea no válido.');
  if (!String(prompt || '').trim()) throw new Error('El prompt está vacío.');
  const agents = await aiAgents();
  const a = agents[agent];
  if (!a) throw new Error({ vscode: 'No se encontró VS Code (comando code).', copilot: 'No se encontró la CLI de GitHub Copilot.', claude: 'No se encontró Claude Code (comando claude).' }[agent] || 'Agente desconocido.');
  let first = String(prompt).trim();
  const { file, imgs } = await writeTaskFiles(cwd, key, context ? String(context) : String(prompt), images);
  const relFile = path.relative(cwd, file).replace(/\\/g, '/');
  // VS Code recibe el prompt completo (comando + contenido de la tarea); el archivo de la tarea va además adjunto.
  const vsInput = context && !first.includes('\n') ? `${first} (el detalle completo está en el archivo adjunto ${path.basename(file)}${imgs.length ? ', con sus imágenes' : ''})` : first;
  // Comando de prompt del repo (/opsx-propose …): se adjunta también su archivo .prompt.md, por si el chat no reconoce la barra.
  const cmd = first.match(/^\/([\w.-]+)/);
  const promptFile = cmd ? path.join(cwd, '.github', 'prompts', `${cmd[1]}.prompt.md`) : '';
  const attach = [...(promptFile && fs.existsSync(promptFile) ? [promptFile] : []), ...(context ? [file] : []), ...imgs];

  if (agent === 'vscode') {
    // 1) Abre (o enfoca) la carpeta del proyecto. 2) Abre un chat nuevo en modo agente en esa ventana con el prompt por stdin.
    const runCode = (args, input) => new Promise((resolve, reject) => {
      const p = spawn('cmd.exe', ['/d', '/s', '/c', `""${a.path}" ${args.map(x => `"${x}"`).join(' ')}"`], { cwd, windowsHide: true, windowsVerbatimArguments: true, stdio: [input ? 'pipe' : 'ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', d => { err += d; });
      p.on('error', reject);
      p.on('exit', code => (code ? reject(new Error(err.trim() || `VS Code terminó con código ${code}`)) : resolve()));
      if (input) { p.stdin.end(input); }
    });
    if (dryRun) return { agent, file: relFile, imgs, input: vsInput, dry: [[cwd], ['chat', '-m', 'agent', '-r', '--maximize', ...attach.flatMap(f => ['-a', f]), '-']] };
    await runCode([cwd]);
    await new Promise(r => setTimeout(r, 2500));
    await runCode(['chat', '-m', 'agent', '-r', '--maximize', ...attach.flatMap(f => ['-a', f]), '-'], vsInput);
    return { agent, file: relFile };
  }

  // Agentes de terminal: una consola nueva en la carpeta del repo, con un .cmd que arranca la sesión interactiva.
  // Se envía el prompt tal cual si cabe en una línea; si es largo o de varias líneas, se cita el archivo que lo contiene.
  const short = !first.includes('\n') && first.length < 1800;
  const firstLine = first.split('\n')[0].trim();
  const line = first.startsWith('/') && !short ? `${firstLine} (el detalle completo esta en el archivo ${relFile}${imgs.length ? '; las imagenes adjuntas estan en la misma carpeta' : ''})`
    : context && short ? `${first} (el detalle completo esta en el archivo ${relFile}${imgs.length ? '; las imagenes adjuntas estan en la misma carpeta' : ''})`
    : short ? first
    : /^[A-Z][A-Z0-9_]*-\d+$/.test(key) ? `Atiende la tarea de Jira ${key}. La descripcion completa esta en el archivo ${relFile}${imgs.length ? ' (las imagenes adjuntas estan en la misma carpeta)' : ''}: leelo primero, revisa el codigo relacionado, propon un plan breve y despues implementalo. No hagas commit ni push sin que te lo pida.`
    : `Lee el archivo ${relFile} y sigue sus instrucciones.`;
  const safeLine = line.replace(/[%"^&|<>]/g, ' ');
  const exe = agent === 'copilot' ? `"${a.path}" copilot -- -i "${safeLine}"` : `"${a.path}" "${safeLine}"`;
  const launcher = path.join(path.dirname(file), `${key}-${agent}.cmd`);
  fs.writeFileSync(launcher, `@echo off\r\nchcp 65001 >nul\r\ntitle Atender ${key}\r\ncd /d "${cwd}"\r\n${exe}\r\n`, 'utf8');
  if (dryRun) return { agent, file: relFile, imgs, dry: fs.readFileSync(launcher, 'utf8') };
  const p = spawn('cmd.exe', ['/d', '/c', 'start', '""', `"${launcher}"`], { cwd, detached: true, windowsVerbatimArguments: true, stdio: 'ignore' });
  p.unref();
  return { agent, file: relFile };
}

function ghPath() {
  const cands = ['C:\\Program Files\\GitHub CLI\\gh.exe', 'C:\\Program Files (x86)\\GitHub CLI\\gh.exe'];
  return cands.find(p => fs.existsSync(p)) || 'gh';
}
function copilotEnv(cfg) {
  // Si el perfil tiene GitHub conectado, se usa esa cuenta (su licencia de Copilot); si no, la sesión de gh.
  // Los tokens clásicos (ghp_) no sirven para Copilot: entonces se usa la sesión propia de Copilot o la de gh.
  const token = cfg?.profileId ? integ.githubToken(cfg.profileId) : '';
  return token && !/^ghp_/.test(token) ? { COPILOT_GITHUB_TOKEN: token } : {};
}
function runCopilot(cfg, args, timeout = 300000) {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'git-arbol-copilot-'));
  return new Promise((resolve, reject) => {
    execFile(ghPath(), ['copilot', '--', ...args], {
      cwd: dir, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
      env: { ...process.env, ...copilotEnv(cfg), GH_PROMPT_DISABLED: '1', NO_COLOR: '1', CI: '1' },
    }, (err, stdout, stderr) => {
      fs.rmSync(dir, { recursive: true, force: true });
      const out = (stdout || '').toString(), errTxt = (stderr || '').toString();
      if (err) {
        const msg = (errTxt || out || err.message).trim();
        if (err.killed) return reject(new Error('Copilot tardó demasiado en responder.'));
        if (/ENOENT/.test(err.code || '')) return reject(new Error('No se encontró GitHub CLI (gh). Instálalo para usar Copilot.'));
        if (/not installed|download/i.test(msg) && !out) return reject(new Error('Falta la CLI de GitHub Copilot. Instálala desde la configuración de IA.'));
        if (/auth|login|token|unauthori[sz]ed|403|401/i.test(msg)) return reject(new Error(`Copilot no pudo autenticarse: ${msg.slice(0, 300)}\nComprueba que la cuenta de GitHub del perfil tiene licencia de Copilot.`));
        return reject(new Error(`GitHub Copilot: ${msg.slice(0, 400)}`));
      }
      resolve(out);
    });
  });
}
// Quita el resumen de uso que la CLI imprime al final y los códigos de color.
const cleanCopilot = out => out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\n+\s*(Total usage est|Usage by model|Total duration|Total code changes)[\s\S]*$/i, '').trim();

async function copilotChat(cfg, system, user, json) {
  const prompt = `${system}\n\n${json ? 'IMPORTANTE: responde únicamente con el objeto JSON, sin texto antes ni después y sin bloques de código.\n\n' : ''}${cut(user, 24000)}`;
  // Solo texto: sin herramientas (shell, escritura, lectura, web), sin MCP y sin instrucciones de repos.
  const args = ['-p', prompt, '--silent', '--no-color', '--no-auto-update', '--no-custom-instructions', '--disable-builtin-mcps',
    '--deny-tool', 'shell', 'write', 'read', 'url', 'memory', ...(cfg?.copilotModel ? ['--model', cfg.copilotModel] : [])];
  return cleanCopilot(await runCopilot(cfg, args));
}

// Estado de la CLI de Copilot (gh la descarga la primera vez que se usa, ~200 MB).
const COPILOT_MODELS = ['auto', 'claude-sonnet-5.5', 'gpt-5-mini', 'gpt-4.1'];
async function copilotStatus(cfg, install) {
  const exe = path.join(process.env.LOCALAPPDATA || '', 'GitHub CLI', 'copilot', 'copilot.exe');
  if (!fs.existsSync(exe) && !install) return { installed: false, models: [] };
  const version = cleanCopilot(await runCopilot(cfg, ['--version'], 600000)).split('\n')[0].replace(/\.+$/, '');
  return { installed: true, version, models: await copilotModels(cfg) };
}
// Modelos que acepta la CLI de Copilot: salen de la ayuda de la opción "model" (copilot help config).
let copilotModelCache = null;
async function copilotModels(cfg) {
  if (copilotModelCache) return copilotModelCache;
  try {
    const help = cleanCopilot(await runCopilot(cfg, ['help', 'config'], 60000));
    const lines = help.split('\n'), i = lines.findIndex(l => /^\s*`model`:/.test(l));
    const out = [];
    for (let k = i + 1; i >= 0 && k < lines.length; k++) {
      const m = lines[k].match(/^\s+-\s+"([\w.\-]+)"\s*$/);
      if (!m) break;
      out.push(m[1]);
    }
    if (out.length) return (copilotModelCache = ['auto', ...out.filter(m => m !== 'auto')]);
  } catch { /* se usa la lista conocida */ }
  return COPILOT_MODELS;
}

const aiChat = (cfg, system, user, json) => (cfg?.provider === 'github' ? githubChat : cfg?.provider === 'copilot' ? copilotChat : ollamaChat)(cfg, system, user, json);

async function aiModels(cfg) {
  if (cfg?.provider === 'copilot') {
    const st = await copilotStatus(cfg, false);
    if (!st.installed) throw new Error('La CLI de GitHub Copilot no está instalada todavía.');
    return st.models;
  }
  if (cfg?.provider === 'github') {
    const res = await fetch(`${GH_MODELS}/catalog/models`, { headers: ghModelsHeaders(cfg), signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`GitHub Models (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const list = await res.json();
    return list.filter(m => !m.supported_output_modalities || m.supported_output_modalities.includes('text'))
      .filter(m => !/embed/i.test(m.id)).map(m => m.id);
  }
  return ollamaModels(cfg);
}

function parseJsonReply(text) {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  try {
    const j = JSON.parse(clean.slice(clean.indexOf('{'), clean.lastIndexOf('}') + 1));
    const desc = Array.isArray(j.description) ? j.description.map(d => (String(d).startsWith('-') ? d : '- ' + d)).join('\n') : (j.description || j.body || '');
    return { title: String(j.title || j.summary || '').trim(), description: String(desc).trim() };
  } catch {
    const [title, ...rest] = clean.split('\n');
    return { title: title.trim(), description: rest.join('\n').trim() };
  }
}

const cut = (s, n) => (s.length > n ? s.slice(0, n) + `\n… (recortado, ${s.length - n} caracteres más)` : s);

async function recentSubjects(cwd) {
  return (await git(cwd, ['log', '-n', '12', '--format=%s']).catch(() => '')).trim();
}

// Convierte un diff unificado en un texto sin ambigüedad para el modelo: los modelos pequeños confunden
// a menudo las líneas "+" y "-". Aquí cada cambio dice explícitamente ANTES / DESPUÉS, AÑADE o ELIMINA.
function readableDiff(diff) {
  const out = [];
  let file = null, oldNo = 0, newNo = 0, ctx = [], minus = [], plus = [], startNew = 0;
  const flush = () => {
    if (!minus.length && !plus.length) return;
    const where = `línea ${startNew}`;
    if (ctx.length) out.push(`  contexto (sin cambios):\n${ctx.map(l => '      ' + l).join('\n')}`);
    if (minus.length && plus.length) {
      out.push(`  CAMBIA (${where}):\n    ANTES (se quita):\n${minus.map(l => '      ' + l).join('\n')}\n    DESPUÉS (queda en el código):\n${plus.map(l => '      ' + l).join('\n')}`);
    } else if (plus.length) out.push(`  AÑADE (${where}):\n${plus.map(l => '      ' + l).join('\n')}`);
    else out.push(`  ELIMINA (${where}):\n${minus.map(l => '      ' + l).join('\n')}`);
    minus = []; plus = []; ctx = [];
  };
  for (const raw of diff.replace(/\r/g, '').split('\n')) {
    let m;
    if ((m = raw.match(/^diff --git a\/(.*) b\/(.*)$/))) { flush(); file = { a: m[1], b: m[2], kind: 'modificado' }; out.push(`\n### Archivo: ${m[2]}`); continue; }
    if (!file) continue;
    if (raw.startsWith('new file mode')) { out[out.length - 1] += ' (archivo NUEVO)'; continue; }
    if (raw.startsWith('deleted file mode')) { out[out.length - 1] += ' (archivo BORRADO)'; continue; }
    if (raw.startsWith('rename from ')) { out[out.length - 1] += ` (renombrado desde ${raw.slice(12)})`; continue; }
    if (/^(index |similarity |rename to |old mode|new mode|--- |\+\+\+ )/.test(raw)) continue;
    if (raw.startsWith('Binary files')) { out.push('  (archivo binario)'); continue; }
    if ((m = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/))) { flush(); oldNo = +m[1]; newNo = +m[2]; ctx = []; continue; }
    const tag = raw[0], line = raw.slice(1).replace(/\s+$/, '');
    if (tag === '-') { if (!minus.length && !plus.length) startNew = newNo; minus.push(line); oldNo++; }
    else if (tag === '+') { if (!minus.length && !plus.length) startNew = newNo; plus.push(line); newNo++; }
    else if (tag === ' ') { flush(); ctx.push(line); if (ctx.length > 2) ctx.shift(); oldNo++; newNo++; }
  }
  flush();
  return out.join('\n').trim();
}

const COMMIT_SYSTEM = `Eres un asistente que escribe mensajes de commit de git. Escribe en español.
Recibes los cambios ya interpretados: "AÑADE" son líneas nuevas que entran con este commit, "ELIMINA" son líneas que se quitan,
y en "CAMBIA" el bloque "ANTES" es el código que desaparece y "DESPUÉS" el código que queda tras el commit.
Reglas:
- Describe EXACTAMENTE lo que hace el commit: el resultado es el código de "DESPUÉS"/"AÑADE".
- Nunca digas que algo se corrige, elimina o restaura si el commit lo está añadiendo.
- Si el código nuevo parece un error (texto suelto, sintaxis inválida, código de depuración), dilo tal cual
  (por ejemplo "Añade texto inválido 'xyz' que rompe la compilación"); no lo maquilles.
- No inventes cambios que no aparezcan.
Responde SOLO con JSON válido con las claves "title" y "description":
- "title": una sola línea, máximo 72 caracteres, en modo imperativo, siguiendo el estilo de los commits recientes del repositorio
  (por ejemplo Conventional Commits "tipo(ámbito): resumen" si el repositorio los usa).
- "description": entre 1 y 5 viñetas que empiecen por "- ", explicando qué cambia, sin repetir el título.`;


// ---------- Reglas del repositorio para la IA (commits y pull requests) ----------
// Se leen las mismas fuentes que usa VS Code / Copilot, para que Git Árbol genere lo mismo que el equipo:
// .vscode/settings.json (github.copilot.chat.*Generation.instructions), archivos de instrucciones de .github,
// el hook commit-msg de Husky.Net / commitlint y, opcionalmente, reglas propias guardadas en Git Árbol.
function readJsonc(file) {
  try {
    const t = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'\\])\/\/.*$/gm, '$1').replace(/,(\s*[}\]])/g, '$1'));
  } catch { return null; }
}
const RULE_FILES = {
  commit: ['.github/copilot-commit-message.md', '.github/commit-message-instructions.md', '.github/git-commit-instructions.md', '.github/instructions/commit-message.instructions.md'],
  pr: ['.github/copilot-pull-request.md', '.github/pull-request-instructions.md', '.github/instructions/pull-request.instructions.md'],
};
const VS_RULE_KEY = {
  commit: 'github.copilot.chat.commitMessageGeneration.instructions',
  pr: 'github.copilot.chat.pullRequestDescriptionGeneration.instructions',
};
function commitHookRegex(root) {
  const tr = readJsonc(path.join(root, '.husky', 'task-runner.json'));
  for (const t of tr?.tasks || []) {
    if (!/commit/i.test(t.name || '')) continue;
    for (const a of [...(t.args || []), t.command || '']) {
      const m = String(a).match(/grep\s+-[a-zA-Z]*E[a-zA-Z]*\s+'([^']+)'/) || String(a).match(/grep\s+-[a-zA-Z]*E[a-zA-Z]*\s+"([^"]+)"/);
      if (m) { try { new RegExp(m[1]); return m[1]; } catch { /* regex no válida en JS */ } }
    }
  }
  try {
    const hook = fs.readFileSync(path.join(root, '.husky', 'commit-msg'), 'utf8');
    const m = hook.match(/grep\s+-[a-zA-Z]*E[a-zA-Z]*\s+'([^']+)'/);
    if (m) { new RegExp(m[1]); return m[1]; }
  } catch { /* sin hook */ }
  return null;
}
async function repoAiRules(cwd, kind, extra) {
  const root = path.resolve((await git(cwd, ['rev-parse', '--show-toplevel'])).trim());
  const rules = [], seen = new Set();
  const addFile = (rel, why) => {
    const f = path.resolve(root, String(rel));
    if (!(f + path.sep).startsWith(root + path.sep) && f !== root) return;
    if (seen.has(f) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return;
    seen.add(f);
    try { rules.push({ source: path.relative(root, f).replace(/\\/g, '/'), why, text: cut(fs.readFileSync(f, 'utf8').trim(), 6000) }); } catch { /* ilegible */ }
  };
  const vs = readJsonc(path.join(root, '.vscode', 'settings.json'));
  for (const it of [].concat(vs?.[VS_RULE_KEY[kind]] || [])) {
    if (it?.file) addFile(it.file, 'VS Code');
    else if (it?.text) rules.push({ source: '.vscode/settings.json', why: 'VS Code', text: String(it.text) });
  }
  if (!rules.length) for (const f of RULE_FILES[kind]) addFile(f, 'repositorio');
  if (extra?.file) addFile(extra.file, 'Git Árbol');
  if (extra?.text?.trim()) rules.push({ source: 'Reglas de Git Árbol', why: 'Git Árbol', text: cut(extra.text.trim(), 4000) });
  const regex = commitHookRegex(root);
  const commitlint = fs.readdirSync(root).some(n => /^(\.commitlintrc|commitlint\.config)/.test(n));
  return { rules, regex, commitlint };
}
function rulesPrompt(r, what) {
  const parts = [];
  if (r.rules.length) parts.push(`REGLAS DEL REPOSITORIO para ${what} (obligatorias; tienen prioridad sobre el estilo de los commits recientes):\n`
    + r.rules.map(x => `--- ${x.source} ---\n${x.text}`).join('\n\n'));
  if (r.regex) parts.push(`El título DEBE cumplir esta expresión regular, que valida el hook commit-msg del repositorio: ${r.regex}`);
  if (r.commitlint) parts.push('El repositorio valida los mensajes con commitlint (Conventional Commits: "tipo(ámbito): descripción").');
  return parts.length ? '\n\n' + parts.join('\n\n') : '';
}
// Pide el JSON y, si el título no cumple la regex del hook, reintenta una vez explicando el fallo.
async function aiTitled(cfg, system, user, regex) {
  let r = parseJsonReply(await aiChat(cfg, system, user, true));
  const re = regex ? new RegExp(regex) : null;
  if (re && r.title && !re.test(r.title)) {
    const again = parseJsonReply(await aiChat(cfg, system, `${user}\n\nATENCIÓN: tu respuesta anterior tenía el título "${r.title}", que NO cumple la expresión regular ${regex}. Corrige el título para que la cumpla.`, true));
    if (again?.title) r = again;
  }
  if (re && r.title && !re.test(r.title)) r.ruleWarning = `El título no cumple la regla del repositorio (${regex}): revísalo antes del commit.`;
  return r;
}
async function branchContext(cwd) {
  const b = (await git(cwd, ['branch', '--show-current']).catch(() => '')).trim();
  if (!b) return '';
  const key = (await git(cwd, ['config', '--get', `branch.${b}.jiraIssue`]).catch(() => '')).trim() || jiraKeyIn(b) || '';
  return `Rama actual: ${b}${key ? ` (tarea de Jira: ${key})` : ''}\n\n`;
}

async function aiCommitMessage(cwd, cfg, extraRules) {
  const st = await readStatus(cwd);
  let diff, files, scope;
  if (st.staged.length) {
    // Solo lo preparado: es exactamente lo que entrará en el commit.
    diff = await git(cwd, ['diff', '--cached', '--no-ext-diff', '-M', '-U3']);
    files = st.staged.length;
    scope = `${files} archivo(s) preparado(s)`;
  } else {
    // Nada preparado: el botón de commit preparará todo, así que se describe todo.
    diff = await git(cwd, ['diff', 'HEAD', '--no-ext-diff', '-M', '-U3']).catch(() => '');
    for (const f of st.unstaged.filter(x => x.untracked).slice(0, 15)) {
      try {
        const txt = fs.readFileSync(path.join(cwd, f.path), 'utf8');
        if (!txt.includes('\0')) {
          const lines = txt.replace(/\r/g, '').split('\n').slice(0, 80);
          diff += `\ndiff --git a/${f.path} b/${f.path}\nnew file mode 100644\n@@ -0,0 +1,${lines.length} @@\n` + lines.map(l => '+' + l).join('\n');
        }
      } catch { /* ignorar */ }
    }
    files = st.unstaged.length;
    scope = `todos los cambios (${files} archivo(s); no había nada preparado)`;
  }
  if (!diff.trim()) throw new Error('No hay cambios para describir.');
  const rules = await repoAiRules(cwd, 'commit', extraRules);
  const user = `${await branchContext(cwd)}Commits recientes del repositorio (solo para imitar el estilo del título):\n${await recentSubjects(cwd)}\n\nCambios de este commit:\n${cut(readableDiff(diff), 14000)}`;
  const r = await aiTitled(cfg, COMMIT_SYSTEM + rulesPrompt(rules, 'los mensajes de commit'), user, rules.regex);
  return { ...r, scope, rulesFrom: rules.rules.map(x => x.source).concat(rules.regex ? ['hook commit-msg'] : []) };
}

// Texto de las tareas de Jira relacionadas, para dar contexto a la IA.
function jiraPrompt(jira) {
  if (!jira?.length) return '';
  return '\n\nTAREAS DE JIRA RELACIONADAS (lo que se pidió):\n' + jira.map(i => [
    `[${i.key}] ${i.summary || ''} (${[i.type, i.status].filter(Boolean).join(', ')})`,
    i.parent ? `Épica/padre: ${i.parent.key} ${i.parent.summary || ''}` : '',
    i.description ? `Descripción:\n${cut(i.description.replace(/\[\[jira-(?:img|file):([0-9a-f]+)\]\]/g, (_, x) => `(adjunto: ${Buffer.from(x, 'hex').toString()})`), 3000)}` : 'Sin descripción.',
  ].filter(Boolean).join('\n')).join('\n\n');
}
const JIRA_RULE = ' Si se dan tareas de Jira, añade al final un apartado "**Relación con Jira**" que explique en 2-4 viñetas qué parte de lo pedido cubren estos cambios y qué parece faltar o diferir; no inventes requisitos que no estén en la tarea.';

async function aiExplainCommit(cwd, cfg, hash, jira) {
  const head = await git(cwd, ['show', '-s', '--format=Título: %s%n%n%b', hash]);
  const patch = await git(cwd, ['show', '--first-parent', '--no-ext-diff', '-M', '-U3', '--format=', hash]);
  const show = `${head.trim()}\n\nCambios (AÑADE = código nuevo, ELIMINA = código que se quita, ANTES → DESPUÉS):\n${cut(readableDiff(patch), 14000)}${jiraPrompt(jira)}`;
  const system = 'Explica en español, de forma concisa y clara, qué hace este commit. "AÑADE" son líneas nuevas, "ELIMINA" líneas quitadas y en "CAMBIA" el bloque DESPUÉS es el código resultante. Describe exactamente lo que ocurre, aunque parezca un error. Formato markdown: un párrafo de resumen de 1-2 frases, una línea en blanco y después una lista con viñetas "- " (una por cambio principal, por archivo o área). Usa `código` para nombres de archivos, métodos y fragmentos de código, y **negrita** solo para lo importante. Sin encabezados (#).' + (jira?.length ? JIRA_RULE : '');
  return (await aiChat(cfg, system, cut(show, 20000), false)).replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

// Explica todos los commits de una rama respecto a su rama base (lo que aportaría al fusionarla).
async function aiExplainBranch(cwd, cfg, { branch, base, jira }) {
  const b = await resolveRef(cwd, base);
  const log = await git(cwd, ['log', '--no-merges', '--format=- %h %s (%an, %ad)', '--date=short', `${b}..${branch}`]);
  if (!log.trim()) throw new Error(`${branch} no tiene commits que no estén ya en ${base}.`);
  const n = log.trim().split('\n').length;
  const stat = await git(cwd, ['diff', '--stat=120', `${b}...${branch}`]);
  const diff = await git(cwd, ['diff', '--no-ext-diff', '-M', '-U2', `${b}...${branch}`]);
  const user = `Rama: ${branch}\nRama base: ${base}\n\nCommits (${n}, del más reciente al más antiguo):\n${cut(log, 5000)}\n\nArchivos:\n${cut(stat, 3000)}\n\nCambios en conjunto (AÑADE = código nuevo, ELIMINA = código que se quita, ANTES → DESPUÉS):\n${cut(readableDiff(diff), 16000)}${jiraPrompt(jira)}`;
  const system = 'Explica en español qué aporta esta rama completa respecto a su rama base, para alguien que va a revisarla. "AÑADE" son líneas nuevas, "ELIMINA" líneas quitadas y en "CAMBIA" el bloque DESPUÉS es el código resultante. Describe lo que ocurre de verdad, aunque parezca un error. Formato markdown con estos apartados en negrita (sin encabezados #): **Resumen** (2-3 frases), **Cambios principales** (viñetas agrupadas por área o funcionalidad, no por commit), **Puntos a revisar** (riesgos, cambios de comportamiento, migraciones, posibles errores; omítelo si no hay nada relevante). Usa `código` para archivos, clases y métodos.' + (jira?.length ? JIRA_RULE : '');
  const text = (await aiChat(cfg, system, cut(user, 26000), false)).replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  return { text, commits: n };
}

async function aiPullRequest(cwd, cfg, { source, target, template, extraRules }) {
  const base = await resolveRef(cwd, target);
  const log = await git(cwd, ['log', '--format=- %s', `${base}..${source}`]);
  const stat = await git(cwd, ['diff', '--stat', `${base}...${source}`]);
  const diff = await git(cwd, ['diff', '--no-ext-diff', '-U2', `${base}...${source}`]);
  const system = `Eres un asistente que redacta pull requests. Escribe en español.
Responde SOLO con JSON válido con las claves "title" y "description".
- "title": una línea, máximo 80 caracteres, que resuma el objetivo del pull request.
- "description": ${template ? `markdown que sigue la PLANTILLA del repositorio que se da abajo: conserva sus encabezados, listas y casillas,
  rellena cada apartado con la información de los cambios (marca [x] solo lo que se cumpla) y quita comentarios HTML de la plantilla.` : 'markdown con una sección "## Resumen" (2-3 frases) y otra "## Cambios" con viñetas "- ".'}
Si en las ramas o commits aparece una clave de Jira (por ejemplo ABC-123), menciónala.
No inventes cambios que no aparezcan en los datos.`;
  // Reglas del PR; si el repositorio no tiene, el título sigue las reglas de commit (al hacer squash se convierte en el commit).
  let rules = await repoAiRules(cwd, 'pr', extraRules?.pr);
  let rulesTxt = rulesPrompt(rules, 'los pull requests');
  const cr = await repoAiRules(cwd, 'commit', extraRules?.commit);
  if (cr.rules.length || cr.regex) rulesTxt += `\n\nEl TÍTULO del pull request sigue el mismo formato que los títulos de commit del repositorio:${rulesPrompt(cr, 'los títulos de commit')}`;
  const sys = system + rulesTxt;
  const user = `${await branchContext(cwd)}Rama origen: ${source}\nRama destino: ${target}\n\nCommits:\n${log}\n\nArchivos:\n${stat}\n\nCambios (AÑADE = código nuevo, ELIMINA = código que se quita, ANTES → DESPUÉS):\n${cut(readableDiff(diff), 14000)}${template ? `\n\nPLANTILLA del repositorio para la descripción:\n${cut(template, 4000)}` : ''}`;
  const r = await aiTitled(cfg, sys, user, cr.regex);
  return { ...r, rulesFrom: [...rules.rules, ...cr.rules].map(x => x.source).concat(cr.regex ? ['hook commit-msg'] : []) };
}

async function aiReviewPr(cwd, cfg, { base, head, title, body }) {
  let diff;
  try { diff = await git(cwd, ['diff', '--no-ext-diff', '-M', '-U3', `${base}...${head}`]); } catch {
    throw new Error(`No tengo ${base} o ${head} en local. Pulsa Fetch para traer las ramas del pull request.`);
  }
  if (!diff.trim()) throw new Error('El pull request no tiene cambios respecto a la rama destino.');
  const system = `Eres un revisor de código senior. Escribe en español una revisión de un pull request en markdown.
Recibes los cambios ya interpretados: "AÑADE" son líneas nuevas, "ELIMINA" líneas quitadas y en "CAMBIA" el bloque DESPUÉS es el código resultante.
Estructura: una frase de valoración general; "**Problemas**" con viñetas (archivo y línea, qué falla y por qué; errores de compilación, bugs,
seguridad, rendimiento); "**Sugerencias**" con viñetas opcionales. Si no ves problemas, dilo. Sé concreto y breve; no inventes nada que no esté en el diff.
Termina con una línea "Veredicto: APROBAR", "Veredicto: COMENTAR" o "Veredicto: SOLICITAR CAMBIOS".`;
  const user = `Título: ${title}\n\nDescripción:\n${cut(body || '(sin descripción)', 3000)}\n\nCambios:\n${cut(readableDiff(diff), 16000)}`;
  const text = (await aiChat(cfg, system, user, false)).replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const m = text.match(/Veredicto:\s*(APROBAR|COMENTAR|SOLICITAR CAMBIOS)\s*$/i);
  const verdict = m ? { APROBAR: 'APPROVE', COMENTAR: 'COMMENT', 'SOLICITAR CAMBIOS': 'REQUEST_CHANGES' }[m[1].toUpperCase()] : 'COMMENT';
  return { text: m ? text.slice(0, m.index).trim() : text, verdict };
}

async function ollamaModels(cfg) {
  const url = (cfg?.url || 'http://localhost:11434').replace(/\/+$/, '');
  try {
    const res = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(5000) });
    const j = await res.json();
    return (j.models || []).map(m => m.name).filter(n => !/embed/i.test(n));
  } catch {
    throw new Error(`No se pudo conectar con Ollama en ${url}.`);
  }
}

// ---------- Ramas, merge y pull requests ----------
// ¿Los cambios de ref ya están en alguno de los destinos con otros commits (rebase, cherry-pick o squash)?
async function mergedByPatch(cwd, ref, targets) {
  for (const tg of targets) {
    const base = (await git(cwd, ['merge-base', ref, tg]).catch(() => '')).trim();
    if (!base) continue;
    const cherry = await git(cwd, ['cherry', tg, ref, base]).catch(() => null);
    if (cherry != null && !/^\+/m.test(cherry)) return `sus cambios ya están en ${tg} (rebase/cherry-pick)`;
    // Squash: un commit con el árbol de la rama sobre el punto común; si su parche ya está en el destino, se fusionó así.
    const tree = (await git(cwd, ['rev-parse', `${ref}^{tree}`])).trim();
    const squash = (await git(cwd, ['commit-tree', tree, '-p', base, '-m', 'squash-check']).catch(() => '')).trim();
    if (squash && /^-/m.test(await git(cwd, ['cherry', tg, squash, base]).catch(() => ''))) return `fusionada con squash en ${tg}`;
  }
  return '';
}
// Ramas principales: Git Árbol nunca las borra del remoto.
const MAIN_BRANCH = /^(main|master|develop|development|dev|trunk)$/i;
async function assertRemoteDeletable(cwd, remote, name) {
  const head = (await git(cwd, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]).catch(() => '')).trim();
  if (MAIN_BRANCH.test(name) || head === `${remote}/${name}`) throw new Error(`${name} es una rama principal: Git Árbol no la borra de ${remote}.`);
}
const refSha = async (cwd, ref) => (await git(cwd, ['rev-parse', '--verify', '--quiet', ref]).catch(() => '')).trim();

// Remoto al que sube el push de una rama y su referencia recién actualizada. named: "Push" desde el menú de la rama (usa el remoto por defecto).
async function pushTarget(cwd, branch, named) {
  const up = named ? '' : (await git(cwd, ['for-each-ref', '--format=%(upstream:remotename)', `refs/heads/${branch}`])).trim();
  const remote = up || await defaultRemote(cwd);
  const ref = `refs/remotes/${remote}/${branch}`;
  await git(cwd, ['fetch', remote, `+refs/heads/${branch}:${ref}`]);
  return { remote, ref };
}
async function currentBranch(cwd) {
  return (await git(cwd, ['branch', '--show-current'])).trim();
}
async function resolveRef(cwd, name) {
  // Prefiere la rama del remoto como base de comparación si existe.
  for (const cand of [`origin/${name}`, name]) {
    try { await git(cwd, ['rev-parse', '--verify', '-q', cand]); return cand; } catch { /* siguiente */ }
  }
  return name;
}
async function defaultRemote(cwd) {
  const remotes = (await git(cwd, ['remote'])).split('\n').filter(Boolean);
  if (!remotes.length) throw new Error('El repositorio no tiene remotos configurados.');
  return remotes.includes('origin') ? 'origin' : remotes[0];
}

async function prRemote(cwd) {
  const remotes = await readRemotes(cwd);
  return remotes.find(r => r.name === 'origin') || remotes[0] || null;
}

const repoPathOf = remote => (remote?.web ? new URL(remote.web).pathname.replace(/^\/+|\/+$/g, '') : '');

// URL del formulario web del proveedor con los datos ya rellenos.
function prWebUrl(info, { source, target, title, body, headOwner, draft }) {
  if (!info?.web) throw new Error('No se reconoce la URL del remoto para crear el pull request.');
  const q = encodeURIComponent;
  const qb = b => q(b).replace(/%2F/gi, '/').replace(/%3A/gi, ':'); // ramas: GitHub espera / y : sin codificar
  const head = headOwner ? `${headOwner}:${source}` : source;
  const urls = {
    github: `${info.web}/compare/${qb(target)}...${qb(head)}?quick_pull=1&title=${q(title || '')}&body=${q(body || '')}${draft ? '&draft=1' : ''}`,
    gitlab: `${info.web}/-/merge_requests/new?merge_request[source_branch]=${q(source)}&merge_request[target_branch]=${q(target)}&merge_request[title]=${q((draft ? 'Draft: ' : '') + (title || ''))}&merge_request[description]=${q(body || '')}`,
    azure: `${info.web}/pullrequestcreate?sourceRef=${q(source)}&targetRef=${q(target)}`,
    bitbucket: `${info.web}/pull-requests/new?source=${q(source)}&dest=${q(target)}`,
  };
  const url = urls[info.provider];
  if (!url) throw new Error(`No sé crear pull requests para ${info.web}`);
  return url;
}

async function prRemotes(cwd, fromRemote, toRemote) {
  const remotes = await readRemotes(cwd);
  const def = remotes.find(r => r.name === 'origin') || remotes[0];
  const from = remotes.find(r => r.name === fromRemote) || def;
  const to = remotes.find(r => r.name === toRemote) || def;
  if (!to) throw new Error('El repositorio no tiene remotos configurados.');
  const headOwner = from && to && from.name !== to.name && /github/.test(to.provider) ? repoPathOf(from).split('/')[0] : '';
  return { from, to, headOwner };
}

async function createPullRequest(cwd, { source, target, title, body, profileId, fromRemote, toRemote, draft, reviewers = [], assignees = [], labels = [] }) {
  const { from, to, headOwner } = await prRemotes(cwd, fromRemote, toRemote);
  // 1) La rama de origen tiene que estar subida y al día en el repo de origen.
  const br = (await readBranches(cwd)).local.find(b => b.name === source);
  if (br) {
    const onFrom = (await git(cwd, ['rev-parse', '--verify', '-q', `refs/remotes/${from.name}/${source}`]).catch(() => '')).trim();
    if (!onFrom || onFrom !== br.hash || br.upstreamGone) await git(cwd, ['push', '-u', from.name, source]);
  }
  const args = { source, target, title: title || source, body: body || '', draft, reviewers, assignees, labels, headOwner };
  // 2) Integración del perfil (GitHub, GitLab, Bitbucket, Azure DevOps): se crea por API.
  if (profileId) {
    try {
      const r = await integ.prCreate(profileId, to, args);
      if (r) return { created: true, ...r };
    } catch (e) {
      if (/already exists|ya existe|409/i.test(e.message)) return { created: false, existing: true, output: e.message };
      throw new Error(`No se pudo crear el pull request: ${e.message}`);
    }
  }
  // 3) Sin integración, GitHub + gh: se crea directamente.
  if (to.provider === 'github') {
    const host = new URL(to.web).host;
    const ghArgs = ['pr', 'create', '-R', host === 'github.com' ? repoPathOf(to) : `${host}/${repoPathOf(to)}`, '--base', target,
      '--head', headOwner ? `${headOwner}:${source}` : source, '--title', args.title, '--body', args.body];
    if (draft) ghArgs.push('--draft');
    if (reviewers.length) ghArgs.push('--reviewer', reviewers.join(','));
    if (assignees.length) ghArgs.push('--assignee', assignees.join(','));
    if (labels.length) ghArgs.push('--label', labels.join(','));
    try {
      const out = await run('gh', cwd, ghArgs);
      const url = (out.match(/https:\/\/\S+/) || [])[0];
      return { created: true, url, output: out.trim() };
    } catch (e) {
      if (/already exists/i.test(e.message)) {
        const url = (e.message.match(/https:\/\/\S+/) || [])[0];
        return { created: false, existing: true, url, output: e.message };
      }
      if (!/ENOENT|not found|gh auth login/i.test(e.message)) throw e;
      // gh no instalado o sin sesión: seguimos con el navegador.
    }
  }
  // 4) Resto: abrir el formulario del proveedor en el navegador.
  const url = prWebUrl(to, args);
  await shell.openExternal(url);
  return { created: false, opened: true, url };
}

// Plantillas de pull request del repositorio, leídas de la rama destino (o del directorio de trabajo).
const TEMPLATE_RE = /^(?:\.github\/|docs\/|\.azuredevops\/)?pull_request_template\.(?:md|txt)$|^(?:\.github\/|docs\/)?pull_request_template\/[^/]+\.md$|^\.gitlab\/merge_request_templates\/[^/]+\.md$|^\.azuredevops\/pull_request_templates\/[^/]+\.md$/i;
async function prTemplates(cwd, { target, toRemote }) {
  let ref = '';
  for (const cand of [`${toRemote || 'origin'}/${target}`, target]) {
    if (cand && (await git(cwd, ['rev-parse', '--verify', '-q', `${cand}^{commit}`]).catch(() => ''))) { ref = cand; break; }
  }
  const list = ref
    ? (await git(cwd, ['ls-tree', '-r', '--name-only', ref]).catch(() => '')).split('\n')
    : (await git(cwd, ['ls-files']).catch(() => '')).split('\n');
  const paths = list.filter(p => TEMPLATE_RE.test(p)).slice(0, 20);
  const out = [];
  for (const p of paths) {
    const content = ref ? await git(cwd, ['show', `${ref}:${p}`]).catch(() => null) : (() => { try { return fs.readFileSync(path.join(cwd, p), 'utf8'); } catch { return null; } })();
    if (content != null) out.push({ name: path.basename(p), path: p, content: content.replace(/\r\n/g, '\n') });
  }
  return out;
}

// ---------- Acciones ----------
const actions = {
  fetch: cwd => git(cwd, ['fetch', '--all', '--prune']),
  // Fetch en segundo plano: nunca abre ventanas para pedir credenciales y dice qué cambió en las ramas remotas.
  async autoFetch(cwd) {
    const refs = async () => new Map((await git(cwd, ['for-each-ref', '--format=%(refname:lstrip=2)%09%(objectname)', 'refs/remotes', 'refs/tags']))
      .split('\n').filter(l => l && !/^[^\t]+\/HEAD\t/.test(l)).map(l => l.split('\t')));
    const before = await refs();
    let error = '';
    try {
      await git(cwd, ['fetch', '--all', '--prune', '--no-write-fetch-head'],
        { GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never' }, 90000);
    } catch (e) { error = e.message; }
    const after = await refs();
    return {
      error,
      added: [...after.keys()].filter(k => !before.has(k)),
      removed: [...before.keys()].filter(k => !after.has(k)),
      updated: [...after.keys()].filter(k => before.has(k) && before.get(k) !== after.get(k)),
    };
  },
  // "Ir a origin/rama" cuando ya existe la local: cambia a ella y la pone al día (solo fast-forward, como un pull).
  async goToRemoteBranch(cwd, { name, remoteBranch }) {
    const remote = (await git(cwd, ['remote'])).split('\n').filter(r => r && remoteBranch.startsWith(r + '/')).sort((a, b) => b.length - a.length)[0];
    if (!remote) throw new Error(`No se encontró el remoto de ${remoteBranch}.`);
    const R = `refs/remotes/${remoteBranch}`, notes = [];
    if ((await currentBranch(cwd)) !== name) {
      const m = await switchWithStash(cwd, ['switch', name], name);
      notes.push(`Cambiado a ${name}.`);
      if (m) notes.push(m);
    }
    const upstream = (await git(cwd, ['for-each-ref', '--format=%(upstream:short)', `refs/heads/${name}`])).trim();
    if (upstream && upstream !== remoteBranch) return [...notes, `${name} sigue a ${upstream}, no a ${remoteBranch}: no se ha actualizado.`].join('\n');
    const short = remoteBranch.slice(remote.length + 1);
    try { await git(cwd, ['fetch', remote, `+refs/heads/${short}:${R}`]); } catch (e) {
      if (/couldn't find remote ref/i.test(e.message)) throw new Error([...notes, `${remoteBranch} ya no existe en el remoto: ${name} se queda como estaba.`].join('\n'));
      notes.push('No se pudo consultar el remoto: se usan los últimos commits conocidos.');
    }
    const [ahead, behind] = (await git(cwd, ['rev-list', '--left-right', '--count', `refs/heads/${name}...${R}`])).trim().split(/\s+/).map(Number);
    if (!behind) return [...notes, ahead ? `${name} está al día y tiene ${ahead} commit(s) sin subir.` : `${name} ya está al día con ${remoteBranch}.`].join('\n');
    if (ahead) throw new Error([...notes, `${name} y ${remoteBranch} se han separado: tienes ${ahead} commit(s) propio(s) y te faltan ${behind}. No se ha actualizado: usa "Pull con rebase" (flecha junto a Pull).`].join('\n'));
    try { await git(cwd, ['merge', '--ff-only', R]); } catch (e) {
      if (!/would be overwritten/i.test(e.message)) throw e;
      const files = e.message.split('\n').filter(l => /^\t/.test(l)).map(l => l.trim());
      throw new Error([...notes, `${name} no se ha actualizado: tus cambios sin confirmar tocan archivos que también cambian en ${remoteBranch}${files.length ? ` (${files.slice(0, 5).join(', ')}${files.length > 5 ? '…' : ''})` : ''}. Haz commit o un stash y vuelve a intentarlo.`].join('\n'));
    }
    return [...notes, `${name} actualizada con ${behind} commit(s) de ${remoteBranch}.`].join('\n');
  },
  pull: cwd => git(cwd, ['pull', '--ff-only']),
  // Pull de cualquier rama local: la actual con git pull --ff-only; otra rama, actualizándola desde su upstream sin cambiar de rama.
  async pullBranch(cwd, { name }) {
    const cur = (await git(cwd, ['branch', '--show-current'])).trim();
    const [remote, up] = (await git(cwd, ['for-each-ref', '--format=%(upstream:remotename)%09%(upstream:short)', `refs/heads/${name}`])).trim().split('\t');
    if (!up) throw new Error(`${name} no tiene upstream. Usa "Establecer upstream…" primero.`);
    if (name === cur) return git(cwd, ['pull', '--ff-only']);
    const remoteBranch = up.slice(remote.length + 1);
    try {
      await git(cwd, ['fetch', remote, `refs/heads/${remoteBranch}:refs/heads/${name}`]);
    } catch (e) {
      if (/non-fast-forward|rejected/i.test(e.message)) throw new Error(`${name} y ${up} se han separado (hay commits locales que no están en el remoto): no se puede hacer fast-forward. Cambia a la rama y haz pull con merge o rebase.`);
      if (/couldn't find remote ref/i.test(e.message)) throw new Error(`${up} ya no existe en ${remote}.`);
      throw e;
    }
    return `${name} actualizada desde ${up}`;
  },
  // Avanza una rama local (fast-forward) hasta otra referencia sin cambiar de rama.
  async fastForward(cwd, { name, to }) {
    const cur = (await git(cwd, ['branch', '--show-current'])).trim();
    if (name === cur) return git(cwd, ['merge', '--ff-only', to]);
    if (!(await git(cwd, ['merge-base', '--is-ancestor', `refs/heads/${name}`, to]).then(() => true, () => false))) {
      throw new Error(`No se puede hacer fast-forward: ${name} tiene commits que no están en ${to}.`);
    }
    await git(cwd, ['update-ref', '-m', `fast-forward a ${to}`, `refs/heads/${name}`, to]);
    return `${name} avanzada hasta ${to}`;
  },
  setUpstream: (cwd, { name, upstream }) => git(cwd, ['branch', `--set-upstream-to=${upstream}`, name]),
  unsetUpstream: (cwd, { name }) => git(cwd, ['branch', '--unset-upstream', name]),
  renameBranch: (cwd, { name, to }) => git(cwd, ['branch', '-m', name, to]),
  createTag: (cwd, { name, hash, message }) => git(cwd, ['tag', ...(message ? ['-a', '-m', message] : []), name, hash]),

  pullRebase: cwd => git(cwd, ['pull', '--rebase', '--autostash']),
  // Push rechazado porque el remoto tiene commits nuevos: los trae (fetch) y dice qué falta, sin tocar la rama.
  async pushDivergence(cwd, { name } = {}) {
    const cur = await currentBranch(cwd);
    const br = name || cur;
    const { remote, ref } = await pushTarget(cwd, br, !!name);
    const list = async range => (await git(cwd, ['log', '-z', '--format=%H%x1f%an%x1f%at%x1f%s', range])).split('\0').filter(Boolean)
      .map(l => { const [hash, author, at, subject] = l.split('\x1f'); return { hash, author, date: at * 1000, subject }; });
    const incoming = await list(`refs/heads/${br}..${ref}`);
    // Si un commit "que falta" ya fue la punta de la rama local, no es nuevo: se reescribió aquí (amend, rebase, reset).
    const past = new Set((await git(cwd, ['reflog', 'show', '--format=%H', `refs/heads/${br}`]).catch(() => '')).split('\n').filter(Boolean));
    return { branch: br, remote, current: br === cur, incoming, outgoing: await list(`${ref}..refs/heads/${br}`), rewritten: incoming.some(c => past.has(c.hash)) };
  },
  // Pone los commits locales encima de los del remoto y vuelve a subir. Nunca fuerza el push.
  async rebaseAndPush(cwd, { branch, named }) {
    const cur = await currentBranch(cwd);
    if (cur !== branch) throw new Error(`Ya no estás en ${branch}: cambia a esa rama y vuelve a intentarlo.`);
    const { remote, ref } = await pushTarget(cwd, branch, named);
    let out;
    try {
      out = await git(cwd, ['rebase', '--rebase-merges', '--autostash', ref]);
    } catch (e) {
      if ((await readStatus(cwd)).rebasing) throw new Error('El rebase se ha detenido por conflictos y todavía no se ha subido nada. Resuélvelos, prepara los archivos y pulsa Continuar en el aviso de arriba; cuando termine, pulsa Push. Con Abortar vuelves a como estabas.');
      throw e;
    }
    await git(cwd, ['push', '-u', remote, `refs/heads/${branch}:refs/heads/${branch}`]);
    return /autostash resulted in conflicts/i.test(out) ? 'Tus cambios sin confirmar chocan con los del remoto: siguen guardados en un stash (recupéralos con Pop).' : '';
  },
  async push(cwd) {
    const br = await currentBranch(cwd);
    if (!br) throw new Error('HEAD está desacoplado: no hay rama que subir.');
    let upstream = '';
    try { upstream = (await git(cwd, ['rev-parse', '--abbrev-ref', `${br}@{upstream}`])).trim(); } catch { /* sin upstream */ }
    if (upstream) return git(cwd, ['push']);
    return git(cwd, ['push', '-u', await defaultRemote(cwd), br]);
  },
  stash(cwd, { message } = {}) {
    const args = ['stash', 'push', '--include-untracked'];
    if (message) args.push('-m', message);
    return git(cwd, args);
  },
  // ---------- Acciones sobre un archivo ----------
  async discardFile(cwd, { path: file, untracked, staged }) {
    if (untracked) { await shell.trashItem(inRepo(cwd, file)); return `${file} enviado a la papelera`; }
    if (staged) return git(cwd, ['restore', '--source=HEAD', '--staged', '--worktree', '--', file]);
    return git(cwd, ['restore', '--worktree', '--', file]);
  },
  // Descarta los cambios de varios archivos (p. ej. una carpeta): los nuevos van a la papelera; los demás se restauran.
  async discardFiles(cwd, { files, staged }) {
    const list = (files || []).filter(f => f?.path);
    const tracked = list.filter(f => !f.untracked).map(f => f.path);
    for (let i = 0; i < tracked.length; i += 100) {
      const chunk = tracked.slice(i, i + 100);
      await git(cwd, staged ? ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...chunk] : ['restore', '--worktree', '--', ...chunk]);
    }
    for (const f of list.filter(x => x.untracked)) await shell.trashItem(inRepo(cwd, f.path));
    return `${list.length} archivo(s) descartado(s)`;
  },
  async ignore(cwd, { pattern }) {
    const gi = path.join(cwd, '.gitignore');
    const cur = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
    if (cur.split(/\r?\n/).includes(pattern)) return `${pattern} ya estaba en .gitignore`;
    fs.writeFileSync(gi, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + pattern + '\n');
    // Si el archivo ya estaba en seguimiento, se deja de seguir (sin borrarlo del disco).
    await git(cwd, ['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', pattern]).catch(() => {});
    return `${pattern} añadido a .gitignore`;
  },
  stashFile: (cwd, { path: file, message }) => git(cwd, ['stash', 'push', '--include-untracked', '-m', message || `Stash de ${file}`, '--', file]),
  // Busca commits por SHA, mensaje (título y cuerpo) o autor en todas las ramas visibles.
  async findCommits(cwd, { query = '', limit = 60 }) {
    const q = query.trim();
    if (!q) return [];
    const fmt = '--format=%H%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%D%x1e';
    const parse = (out, why) => out.split('\x1e').map(x => x.trim()).filter(Boolean).map(rec => {
      const [hash, author, email, at, subject, refs] = rec.split('\x1f');
      return { hash, author, email, avatar: avatarUrl(email), date: Number(at) * 1000, subject, refs: refs || '', why };
    });
    const found = [];
    if (/^[0-9a-f]{4,40}$/i.test(q)) {
      const full = (await git(cwd, ['rev-parse', '--verify', '-q', `${q}^{commit}`]).catch(() => '')).trim();
      if (full) found.push(...parse(await git(cwd, ['log', '-1', fmt, full]), 'sha'));
    }
    const [byMsg, byAuthor] = await Promise.all([
      git(cwd, ['log', ...VISIBLE_REFS, '-i', '--fixed-strings', `--grep=${q}`, `-n${limit}`, fmt]).catch(() => ''),
      git(cwd, ['log', ...VISIBLE_REFS, '-i', '--fixed-strings', `--author=${q}`, `-n${limit}`, fmt]).catch(() => ''),
    ]);
    const seen = new Set(found.map(c => c.hash));
    for (const c of [...parse(byMsg, 'mensaje'), ...parse(byAuthor, 'autor')]) if (!seen.has(c.hash)) { seen.add(c.hash); found.push(c); }
    const pinned = found.filter(c => c.why === 'sha');
    return [...pinned, ...found.filter(c => c.why !== 'sha').sort((a, b) => b.date - a.date)].slice(0, limit);
  },
  // Posición de un commit en el árbol (mismo orden que readCommits) para saber cuántos hay que cargar.
  async commitIndex(cwd, { hash }) {
    const out = await git(cwd, ['log', ...VISIBLE_REFS, '--date-order', '--format=%H']);
    return out.split('\n').indexOf(hash);
  },
  // Busca archivos en todo el historial (todas las ramas). Por defecto, solo los que se eliminaron en algún commit.
  async searchFiles(cwd, { query = '', deletedOnly = true }) {
    const terms = query.toLowerCase().replace(/\\/g, '/').split(/\s+/).filter(Boolean);
    const match = p => terms.every(q => p.toLowerCase().includes(q));
    const head = new Set((await git(cwd, ['ls-files']).catch(() => '')).split('\n').filter(Boolean));
    const out = await git(cwd, ['log', ...VISIBLE_REFS, '--diff-filter=D', '--name-only', '--format=%x1e%H%x1f%an%x1f%ae%x1f%at%x1f%s']);
    const byPath = new Map();
    for (const rec of out.split('\x1e')) {
      if (!rec.trim()) continue;
      const [hd, ...files] = rec.split('\n');
      const [hash, author, email, at, subject] = hd.split('\x1f');
      for (const f of files.map(x => x.trim()).filter(Boolean)) {
        if (!match(f)) continue;
        const e = byPath.get(f);
        if (e) { e.times++; continue; } // el log va del más reciente al más antiguo
        byPath.set(f, { path: f, deleted: { hash, author, email, avatar: avatarUrl(email), date: Number(at) * 1000, subject }, times: 1, exists: head.has(f) });
      }
    }
    let list = [...byPath.values()];
    if (!deletedOnly) {
      const all = (await git(cwd, ['log', ...VISIBLE_REFS, '--name-only', '--format=']).catch(() => '')).split('\n');
      for (const f of new Set(all.map(x => x.trim()).filter(Boolean))) {
        if (!byPath.has(f) && match(f)) list.push({ path: f, deleted: null, times: 0, exists: head.has(f) });
      }
    }
    list.sort((a, b) => (b.deleted?.date || 0) - (a.deleted?.date || 0) || a.path.localeCompare(b.path));
    return { total: list.length, items: list.slice(0, 300) };
  },
  // Restaura un archivo eliminado tal como estaba justo antes del commit que lo borró.
  async restoreDeleted(cwd, { hash, path: file }) {
    inRepo(cwd, file);
    if (fs.existsSync(path.join(cwd, file))) throw new Error(`Ya existe ${file} en el directorio de trabajo.`);
    await git(cwd, ['checkout', `${hash}^`, '--', file]);
    return `${file} restaurado desde ${hash.slice(0, 7)}^ (queda preparado para commit)`;
  },
  async fileHistory(cwd, { path: file, all }) {
    const out = await git(cwd, ['log', ...(all ? VISIBLE_REFS : []), '--follow', '-n', '300', '--name-status', '--format=%x1e%H%x1f%an%x1f%ae%x1f%at%x1f%s', '--', file]);
    return out.split('\x1e').filter(x => x.trim()).map(rec => {
      const [head, ...rest] = rec.split('\n');
      const [hash, author, email, at, subject] = head.split('\x1f');
      const ns = rest.find(l => /^[A-Z]\d*\t/.test(l)) || '';
      const parts = ns.split('\t');
      return { hash, author, email, date: Number(at) * 1000, subject, avatar: avatarUrl(email), status: (parts[0] || 'M')[0], path: parts[parts.length - 1] || file, from: parts.length > 2 ? parts[1] : null };
    });
  },
  async blame(cwd, { path: file, hash }) {
    const out = await git(cwd, ['blame', '--line-porcelain', ...(hash ? [hash] : []), '--', file]);
    const lines = [], info = {};
    let cur = null;
    for (const l of out.split('\n')) {
      let m;
      if ((m = l.match(/^([0-9a-f]{40}) \d+ (\d+)/))) { cur = info[m[1]] = info[m[1]] || { hash: m[1] }; cur._line = Number(m[2]); continue; }
      if (!cur) continue;
      if (l.startsWith('author ')) cur.author = l.slice(7);
      else if (l.startsWith('author-mail ')) cur.email = l.slice(12).replace(/[<>]/g, '');
      else if (l.startsWith('author-time ')) cur.date = Number(l.slice(12)) * 1000;
      else if (l.startsWith('summary ')) cur.subject = l.slice(8);
      else if (l.startsWith('\t')) lines.push({ n: cur._line, hash: cur.hash, text: l.slice(1) });
    }
    for (const c of Object.values(info)) { c.avatar = c.email ? avatarUrl(c.email) : ''; delete c._line; }
    return { lines, commits: info };
  },
  async openInEditor(cwd, { path: file }) {
    const full = inRepo(cwd, file);
    await new Promise((resolve, reject) => {
      const p = spawn('code', ['-g', full], { shell: true, detached: true, stdio: 'ignore', windowsHide: true });
      p.on('error', reject);
      p.on('exit', code => (code ? reject(new Error('No se encontró VS Code (comando "code" en el PATH).')) : resolve()));
      setTimeout(resolve, 3000);
    });
  },
  async externalDiff(cwd, { path: file, mode, hash }) {
    const tool = (await git(cwd, ['config', '--get', 'diff.tool']).catch(() => '')).trim();
    if (!tool) throw new Error('No hay herramienta de diff externa configurada. Configúrala con: git config --global diff.tool <herramienta>');
    const args = ['difftool', '--no-prompt'];
    if (mode === 'staged') args.push('--cached');
    if (mode === 'commit' && hash) args.push(`${hash}^`, hash);
    args.push('--', file);
    spawn('git', ['-C', cwd, ...args], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return `Abriendo ${file} en ${tool}`;
  },
  async createPatch(cwd, { path: file, mode, hash }) {
    let diff;
    if (mode === 'staged') diff = await git(cwd, ['diff', '--cached', '--binary', '--', file]);
    else if (mode === 'commit') diff = await git(cwd, ['diff', '--binary', `${hash}^`, hash, '--', file]).catch(() => git(cwd, ['show', '--binary', '--format=', hash, '--', file]));
    else if (mode === 'untracked') {
      const lines = fs.readFileSync(inRepo(cwd, file), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
      diff = `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(l => '+' + l).join('\n')}\n`;
    }
    else diff = await git(cwd, ['diff', '--binary', '--', file]);
    if (!diff.trim()) throw new Error('No hay cambios para crear un parche.');
    const r = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow(), {
      title: 'Guardar parche', defaultPath: path.join(cwd, path.basename(file) + '.patch'), filters: [{ name: 'Parche', extensions: ['patch', 'diff'] }],
    });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, diff);
    return `Parche guardado en ${r.filePath}`;
  },
  readWorkFile(cwd, { path: file }) {
    const full = inRepo(cwd, file);
    const buf = fs.readFileSync(full);
    if (buf.length > 2 * 1024 * 1024) throw new Error('El archivo es demasiado grande para editarlo aquí (más de 2 MB).');
    if (buf.subarray(0, 8000).includes(0)) throw new Error('Es un archivo binario.');
    const text = buf.toString('utf8');
    return { text, eol: text.includes('\r\n') ? '\r\n' : '\n' };
  },
  writeWorkFile(cwd, { path: file, text }) { fs.writeFileSync(inRepo(cwd, file), text); return `${file} guardado`; },
  async deleteFile(cwd, { path: file }) { await shell.trashItem(inRepo(cwd, file)); return `${file} enviado a la papelera`; },
  showInFolder(cwd, { path: file }) {
    const full = inRepo(cwd, file);
    if (fs.existsSync(full)) shell.showItemInFolder(full); else shell.openPath(path.dirname(full));
  },
  openWorkFile: (cwd, { path: file }) => shell.openPath(inRepo(cwd, file)),
  // Crear una rama desde otra guardando antes los cambios sin confirmar en un stash.
  attendIssue: (cwd, args) => attendIssue(cwd, args),
  async setBranchJira(cwd, { name, key }) {
    if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key || '')) throw new Error('Clave de Jira no válida.');
    await git(cwd, ['check-ref-format', '--branch', name]);
    await git(cwd, ['config', `branch.${name}.jiraIssue`, key]);
  },
  async branchWithStash(cwd, { name, from, carry, fetchFrom, noTrack }) {
    if (fetchFrom?.remote && fetchFrom?.branch) {
      await git(cwd, ['fetch', fetchFrom.remote, `+refs/heads/${fetchFrom.branch}:refs/remotes/${fetchFrom.remote}/${fetchFrom.branch}`]);
    }
    const st = await readStatus(cwd);
    let stashed = false;
    if (st.total) {
      const cur = await currentBranch(cwd);
      await git(cwd, ['stash', 'push', '--include-untracked', '-m', `Cambios de ${cur || 'HEAD'} antes de crear ${name}`]);
      stashed = true;
    }
    try {
      await git(cwd, ['switch', ...(noTrack ? ['--no-track'] : []), '-c', name, from]);
    } catch (e) {
      if (stashed) await git(cwd, ['stash', 'pop']).catch(() => {});
      throw e;
    }
    if (stashed && carry) {
      try {
        // --index conserva lo que estaba preparado; si no se puede, se aplica sin el índice.
        await git(cwd, ['stash', 'pop', '--index']).catch(() => git(cwd, ['stash', 'pop']));
      } catch (e) {
        throw new Error(`Rama ${name} creada, pero al aplicar tus cambios hubo conflictos. Resuélvelos; el stash sigue guardado.\n${e.message}`);
      }
      return `Rama ${name} creada desde ${from} con tus cambios`;
    }
    return stashed ? `Rama ${name} creada desde ${from}. Tus cambios quedaron en el stash.` : `Rama ${name} creada desde ${from}`;
  },
  // git no permite renombrar un stash: se guarda el mismo commit con el mensaje nuevo y se borra el anterior.
  async stashRename(cwd, { ref, hash, message }) {
    const h = (await git(cwd, ['rev-parse', ref])).trim();
    if (hash && h !== hash) throw new Error('La lista de stashes cambió; recarga e inténtalo de nuevo.');
    await git(cwd, ['stash', 'drop', ref]);
    await git(cwd, ['stash', 'store', '-m', message, h]);
    return '';
  },
  async stashPatch(cwd, { ref, clipboard }) {
    let diff = await git(cwd, ['stash', 'show', '-p', '--binary', '--include-untracked', ref]).catch(() => git(cwd, ['stash', 'show', '-p', '--binary', ref]));
    if (!diff.trim()) throw new Error('El stash no tiene cambios.');
    if (clipboard) return diff;
    const r = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow(), {
      title: 'Exportar stash como parche', defaultPath: path.join(cwd, ref.replace(/[@{}]/g, '-').replace(/-+$/, '') + '.patch'),
      filters: [{ name: 'Parche', extensions: ['patch', 'diff'] }],
    });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, diff);
    return `Parche guardado en ${r.filePath}`;
  },
  stashPop: (cwd, { ref } = {}) => git(cwd, ['stash', 'pop', ...(ref ? [ref] : [])]),
  stashApply: (cwd, { ref }) => git(cwd, ['stash', 'apply', ref]),
  stashDrop: (cwd, { ref }) => git(cwd, ['stash', 'drop', ref]),
  checkout: (cwd, { branch }) => switchWithStash(cwd, ['switch', branch], branch),
  checkoutRemote: (cwd, { remoteBranch, localName }) => switchWithStash(cwd, ['switch', '-c', localName, '--track', remoteBranch], localName),
  createBranch: (cwd, { name, from }) => git(cwd, ['switch', '-c', name, ...(from ? [from] : [])]),
  deleteBranch: (cwd, { name, force }) => git(cwd, ['branch', force ? '-D' : '-d', name]),
  // Borra varias ramas locales; las que fallan (sin fusionar, en uso por un worktree…) se informan aparte.
  // ¿Están a salvo los cambios de cada rama? (fusionada, en una rama remota, equivalente por rebase/cherry-pick
  // o fusionada con squash en la rama principal). Así se pueden borrar sin perder trabajo aunque git -d se niegue.
  async classifyBranches(cwd, { names }) {
    const remoteTargets = (await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes']).catch(() => ''))
      .split('\n').filter(r => /\/(develop|development|main|master|trunk)$/.test(r));
    const targets = [...new Set(['HEAD', ...remoteTargets])];
    const out = {};
    for (const name of names) {
      const ref = `refs/heads/${name}`;
      let status = null;
      for (const tg of targets) {
        if (await git(cwd, ['merge-base', '--is-ancestor', ref, tg]).then(() => true, () => false)) { status = { safe: true, why: `fusionada en ${tg}` }; break; }
      }
      if (!status) {
        const remotes = (await git(cwd, ['branch', '-r', '--contains', ref]).catch(() => '')).split('\n').map(x => x.trim()).filter(Boolean);
        if (remotes.length) status = { safe: true, why: `sus commits están en ${remotes[0]}` };
      }
      if (!status) {
        const why = await mergedByPatch(cwd, ref, targets.filter(x => x !== 'HEAD'));
        if (why) status = { safe: true, why };
      }
      if (!status) {
        const n = (await git(cwd, ['rev-list', '--count', ref, '--not', ...targets, '--remotes']).catch(() => '?')).trim();
        status = { safe: false, why: `${n} commit(s) que no están en ninguna rama remota` };
      }
      out[name] = status;
    }
    return out;
  },
  // Borra varias ramas locales. Las que git -d rechaza pero tienen sus cambios a salvo (squash, rebase…) también se borran;
  // las que perderían trabajo solo con "forzar".
  async deleteBranches(cwd, { names, force }) {
    const deleted = [], failed = [];
    let cls = null;
    for (const name of names) {
      try { await git(cwd, ['branch', force ? '-D' : '-d', '--', name]); deleted.push(name); continue; } catch (e) {
        const m = e.message;
        if (/checked out|used by worktree/i.test(m)) { failed.push({ name, error: 'está abierta en un worktree' }); continue; }
        if (!/not fully merged/i.test(m)) { failed.push({ name, error: m.trim().split('\n').pop() }); continue; }
      }
      cls = cls || await actions.classifyBranches(cwd, { names });
      if (cls[name]?.safe) {
        try { await git(cwd, ['branch', '-D', '--', name]); deleted.push(name); } catch (e) { failed.push({ name, error: e.message.trim().split('\n').pop() }); }
      } else failed.push({ name, error: `tiene ${cls[name]?.why || 'commits sin fusionar'}`, unmerged: true });
    }
    return { deleted, failed };
  },
  // Qué pasaría al eliminar una rama (local, del remoto o ambas). No borra nada; si se va a borrar del remoto, primero la actualiza.
  // lost: commits que dejarían de estar en cualquier otra rama o etiqueta.
  async deleteBranchInfo(cwd, { name, local, remote }) {
    const L = `refs/heads/${name}`, R = remote ? `refs/remotes/${remote}/${name}` : '';
    let remoteGone = false;
    if (remote) {
      await assertRemoteDeletable(cwd, remote, name);
      try { await git(cwd, ['fetch', remote, `+refs/heads/${name}:${R}`]); } catch (e) {
        if (!/couldn't find remote ref/i.test(e.message)) throw e;
        remoteGone = true;
      }
    }
    const localSha = local ? await refSha(cwd, L) : '';
    const remoteSha = remote && !remoteGone ? await refSha(cwd, R) : '';
    const current = (await currentBranch(cwd)) === name;
    const worktree = local && !current ? (await git(cwd, ['for-each-ref', '--format=%(worktreepath)', L])).trim() : '';
    const tips = [localSha, remoteSha].filter(Boolean);
    let lost = [], why = '';
    if (tips.length) {
      const out = await git(cwd, ['log', '-z', '--format=%H%x1f%an%x1f%at%x1f%s', ...tips, '--not',
        ...(local ? [`--exclude=${name}`] : []), '--branches', ...(remote ? [`--exclude=${remote}/${name}`] : []), '--remotes', '--tags']);
      lost = out.split('\0').filter(Boolean).map(l => { const [hash, author, at, subject] = l.split('\x1f'); return { hash, author, date: at * 1000, subject }; });
      if (lost.length) {
        const targets = (await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes'])).split('\n')
          .filter(r => MAIN_BRANCH.test(r.slice(r.indexOf('/') + 1)));
        const whys = [];
        for (const t of new Set(tips)) whys.push(await mergedByPatch(cwd, t, targets));
        if (whys.every(Boolean)) { why = whys[0]; lost = []; }
      }
    }
    // Puntas desde las que se podría recuperar todo (la local y la del remoto pueden ser distintas).
    const recover = tips.length ? (await git(cwd, ['merge-base', '--independent', ...tips])).split('\n').filter(Boolean) : [];
    return { recover, localSha, remoteSha, remoteGone, current, worktree, lost, why, changes: current ? (await readStatus(cwd)).total : 0 };
  },
  // Elimina la rama comprobada con deleteBranchInfo. Primero la del remoto: si falla, la local se conserva.
  async deleteBranchFull(cwd, { name, local, remote, localSha, remoteSha, switchTo }) {
    const notes = [];
    if (remote) await assertRemoteDeletable(cwd, remote, name);
    if (local) {
      if ((await refSha(cwd, `refs/heads/${name}`)) !== localSha) throw new Error(`${name} ha cambiado desde que abriste el diálogo. No se ha eliminado nada: vuelve a intentarlo.`);
      if ((await currentBranch(cwd)) === name) {
        if (!switchTo || switchTo === name) throw new Error('Elige a qué rama cambiar antes de eliminar la actual.');
        const m = await switchWithStash(cwd, ['switch', switchTo], switchTo);
        if (m) notes.push(m);
      }
    }
    const tail = local ? ' La rama local se conserva.' : '';
    if (remote && remoteSha) {
      try {
        // Solo se borra si sigue en el commit que se comprobó: si alguien subió algo mientras tanto, git lo rechaza.
        await git(cwd, ['push', `--force-with-lease=refs/heads/${name}:${remoteSha}`, remote, `:refs/heads/${name}`]);
      } catch (e) {
        if (/stale info/i.test(e.message)) throw new Error(`Alguien ha subido commits a ${remote}/${name} o la ha borrado mientras tanto. No se ha eliminado de ${remote}.${tail} Vuelve a intentarlo.`);
        throw new Error(`No se pudo eliminar ${name} de ${remote}.${tail}\n${e.message}`);
      }
    } else if (remote) {
      await git(cwd, ['update-ref', '-d', `refs/remotes/${remote}/${name}`]).catch(() => {});
    }
    if (local) {
      try { await git(cwd, ['branch', '-D', '--', name]); } catch (e) {
        throw new Error(`${remote ? `${name} se eliminó de ${remote}, pero la rama local no` : `No se pudo eliminar ${name}`}: ${e.message}`);
      }
    }
    return notes.join('\n');
  },
  // Borra ramas del remoto (git push <remoto> --delete …).
  async deleteRemoteBranches(cwd, { remote, branches }) {
    if (!branches.length) return { deleted: [], failed: [] };
    try {
      await git(cwd, ['push', remote, '--delete', ...branches]);
      return { deleted: branches, failed: [] };
    } catch (e) {
      // Si algunas fallan, push borra el resto: se comprueba cuáles siguen existiendo.
      await git(cwd, ['fetch', '--prune', remote]).catch(() => {});
      const left = new Set((await git(cwd, ['for-each-ref', '--format=%(refname:lstrip=3)', `refs/remotes/${remote}`])).split('\n'));
      return { deleted: branches.filter(b => !left.has(b)), failed: branches.filter(b => left.has(b)).map(name => ({ name, error: e.message.trim().split('\n').pop() })) };
    }
  },
  async pushBranch(cwd, { name }) { return git(cwd, ['push', '-u', await defaultRemote(cwd), name]); },
  addWorktree(cwd, { dir, branch, newBranch }) {
    const args = ['worktree', 'add'];
    if (newBranch) args.push('-b', newBranch, dir, branch || 'HEAD'); else args.push(dir, branch);
    return git(cwd, args);
  },
  removeWorktree: (cwd, { dir }) => git(cwd, ['worktree', 'remove', dir]),
  stage: (cwd, { paths }) => git(cwd, ['add', '-A', '--', ...paths]),
  stageAll: cwd => git(cwd, ['add', '-A']),
  unstage: (cwd, { paths }) => git(cwd, ['restore', '--staged', '--', ...paths]),
  unstageAll: cwd => git(cwd, ['reset', '-q']),
  async dotnetToolRestore(cwd) {
    const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
    if (!fs.existsSync(path.join(root, '.config', 'dotnet-tools.json')) && !fs.existsSync(path.join(root, 'dotnet-tools.json'))) {
      throw new Error('Este repositorio no tiene .config/dotnet-tools.json.');
    }
    return new Promise((resolve, reject) => execFile('dotnet', ['tool', 'restore'], { cwd: root, windowsHide: true, timeout: 300000 }, (e, out, err) => {
      if (e) reject(new Error(`dotnet tool restore falló:\n${String(err || out || e.message).trim()}`));
      else resolve(String(out).trim());
    }));
  },
  async commit(cwd, { title, description, stageAll }) {
    if (!title?.trim()) throw new Error('El commit necesita un título.');
    if (stageAll) await git(cwd, ['add', '-A']);
    const args = ['commit', '-m', title.trim()];
    if (description?.trim()) args.push('-m', description.trim());
    return git(cwd, args);
  },
  async merge(cwd, { source, target }) {
    const cur = await currentBranch(cwd);
    if (cur !== target) await git(cwd, ['switch', target]);
    return git(cwd, ['merge', '--no-edit', source]);
  },
  rebase: (cwd, { source, target }) => git(cwd, ['rebase', target, source]),
  // Cherry-pick de uno o varios commits sobre la rama actual. Un merge se aplica respecto a su primer padre (-m 1).
  async cherryPick(cwd, { hashes, noCommit, recordOrigin }) {
    const list = (hashes || []).filter(h => /^[0-9a-f]{7,40}$/i.test(h));
    if (!list.length) throw new Error('No hay commits para el cherry-pick.');
    const args = ['cherry-pick'];
    if (noCommit) args.push('--no-commit');
    if (recordOrigin && !noCommit) args.push('-x');
    if (list.length === 1) {
      const parents = (await git(cwd, ['rev-list', '--parents', '-n1', list[0]])).trim().split(' ').length - 1;
      if (parents > 1) args.push('-m', '1');
    }
    try {
      return await git(cwd, [...args, ...list]);
    } catch (e) {
      if (/previous cherry-pick is now empty|nothing to commit|is now empty/i.test(e.message)) {
        await git(cwd, ['cherry-pick', '--skip']).catch(() => {});
        throw new Error('Los cambios de ese commit ya están en la rama actual: no hay nada que aplicar.');
      }
      if (/conflict|could not apply|after resolving the conflicts/i.test(e.message)) {
        throw new Error('El cherry-pick tiene conflictos. Resuélvelos, prepara los archivos y pulsa "Continuar" en la barra superior (o "Abortar" para deshacerlo).');
      }
      throw e;
    }
  },
  cherryPickContinue: cwd => git(cwd, ['-c', 'core.editor=true', 'cherry-pick', '--continue'], { GIT_EDITOR: 'true' }),
  cherryPickAbort: cwd => git(cwd, ['cherry-pick', '--abort']),
  mergeAbort: cwd => git(cwd, ['merge', '--abort']),
  mergeContinue: cwd => git(cwd, ['commit', '--no-edit']),
  rebaseAbort: cwd => git(cwd, ['rebase', '--abort']),
  rebaseContinue: cwd => git(cwd, ['-c', 'core.editor=true', 'rebase', '--continue'], { GIT_EDITOR: 'true' }),
  createPullRequest,
  prTemplates,
  async prWebUrl(cwd, a) { const { to, headOwner } = await prRemotes(cwd, a.fromRemote, a.toRemote); return prWebUrl(to, { ...a, headOwner }); },
  diffFile,
  // Trae la referencia de un pull request (útil para los que vienen de un fork) y opcionalmente cambia a ella.
  // Trae la rama del PR (o su head si viene de un fork) para poder ubicarla en el árbol. Devuelve el hash de su último commit.
  async locatePr(cwd, { number, provider, source, fork, sha }) {
    const remote = (await prRemote(cwd))?.name || 'origin';
    let ref;
    if (!fork && source) {
      ref = `refs/remotes/${remote}/${source}`;
      await git(cwd, ['fetch', remote, `+refs/heads/${source}:${ref}`]).catch(e => { if (!sha) throw e; });
    } else {
      // De un fork: se guarda como rama remota "<remoto>/pr/N" para que aparezca en el árbol.
      const src = /^gitlab/.test(provider) ? `merge-requests/${number}/head` : `pull/${number}/head`;
      ref = `refs/remotes/${remote}/pr/${number}`;
      await git(cwd, ['fetch', remote, `+refs/${src}:${ref}`]).catch(e => { if (!sha) throw e; });
    }
    const hash = (await git(cwd, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).catch(() => '')).trim();
    if (hash) return { hash, ref: ref.replace('refs/remotes/', '') };
    if (sha && (await git(cwd, ['cat-file', '-e', `${sha}^{commit}`]).then(() => true, () => false))) return { hash: sha, ref: '' };
    throw new Error(`No se pudo traer la rama ${source || '#' + number} desde ${remote}.`);
  },
  async fetchPr(cwd, { number, provider, checkout }) {
    const remote = (await prRemote(cwd))?.name || 'origin';
    const src = /^gitlab/.test(provider) ? `merge-requests/${number}/head` : `pull/${number}/head`;
    await git(cwd, ['fetch', remote, `+refs/${src}:refs/pull/${number}/head`]);
    if (checkout) {
      const name = `pr-${number}`;
      await git(cwd, ['switch', '-C', name, `refs/pull/${number}/head`]);
      return `Cambiado a ${name} (pull request #${number})`;
    }
    return 'ok';
  },
  async rangeFiles(cwd, { base, head }) {
    const out = await git(cwd, ['diff', '--name-status', '-M', `${base}...${head}`]).catch(() => {
      throw new Error(`No tengo ${base} o ${head} en local. Pulsa Fetch para traer las ramas del pull request.`);
    });
    return out.split('\n').filter(Boolean).map(l => { const p = l.split('\t'); return { status: p[0][0], path: p[p.length - 1], from: p.length > 2 ? p[1] : null }; });
  },
  async show(cwd, { hash }) {
    const meta = await git(cwd, ['show', '-s', '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%B', hash]);
    const [h, parents, an, ae, at, cn, body] = meta.split(US);
    const files = await git(cwd, ['show', '--format=', '--name-status', '-M', '--first-parent', hash]);
    const stat = await git(cwd, ['show', '--format=', '--shortstat', '--first-parent', hash]).catch(() => '');
    return {
      hash: h, parents: parents ? parents.split(' ') : [], author: an, email: ae, date: Number(at) * 1000,
      committer: cn, body: body.trim(), avatar: avatarUrl(ae), stat: stat.trim(),
      files: files.split('\n').filter(Boolean).map(l => {
        const p = l.split('\t');
        return { status: p[0][0], path: p[p.length - 1], from: p.length > 2 ? p[1] : null };
      }),
    };
  },
  openTerminal(cwd) {
    spawn('cmd.exe', ['/c', 'start', '', 'powershell.exe', '-NoExit', '-Command', `Set-Location -LiteralPath '${cwd.replace(/'/g, "''")}'`],
      { detached: true, windowsHide: false, stdio: 'ignore' }).unref();
    return '';
  },
  aiCommitMessage: (cwd, { ai, rules }) => aiCommitMessage(cwd, ai, rules?.commit),
  aiRulesInfo: async (cwd, { rules }) => ({ commit: await repoAiRules(cwd, 'commit', rules?.commit), pr: await repoAiRules(cwd, 'pr', rules?.pr) }),
  openspecInfo: cwd => openspecInfo(cwd),
  workflowsMeta: (cwd, { paths }) => workflowsMeta(cwd, paths),
  openspecChange: (cwd, { name }) => openspecChange(cwd, name),
  aiExplainCommit: (cwd, { ai, hash, jira }) => aiExplainCommit(cwd, ai, hash, jira),
  aiExplainBranch: (cwd, { ai, branch, base, jira }) => aiExplainBranch(cwd, ai, { branch, base, jira }),
  async rangeLog(cwd, { base, head }) {
    const b = await resolveRef(cwd, base);
    const text = await git(cwd, ['log', '--no-merges', '--format=%s%n%b', '-n', '300', `${b}..${head}`]);
    const count = Number((await git(cwd, ['rev-list', '--no-merges', '--count', `${b}..${head}`])).trim()) || 0;
    return { count, text: text.slice(0, 20000) };
  },
  aiPullRequest: (cwd, { ai, source, target, template, rules }) => aiPullRequest(cwd, ai, { source, target, template, extraRules: rules }),
  aiReviewPr: (cwd, { ai, ...args }) => aiReviewPr(cwd, ai, args),
};

// ---------- Inicializar una carpeta como repositorio y publicarla ----------
// Detecta el tipo de proyecto para proponer un .gitignore adecuado.
const GITIGNORES = {
  node: ['node_modules/', 'dist/', 'build/', 'out/', '.env', '.env.*', '!.env.example', 'npm-debug.log*', '*.log', '.DS_Store', 'Thumbs.db', '.vscode/', '.idea/'],
  dotnet: ['bin/', 'obj/', '.vs/', '*.user', '*.suo', '*.userprefs', 'packages/', 'TestResults/', 'appsettings.*.local.json', '*.log', '.DS_Store', 'Thumbs.db'],
  python: ['__pycache__/', '*.py[cod]', '.venv/', 'venv/', '.env', 'dist/', 'build/', '*.egg-info/', '.pytest_cache/', '.DS_Store', 'Thumbs.db'],
  java: ['target/', 'build/', '.gradle/', '*.class', '.idea/', '*.iml', '.DS_Store', 'Thumbs.db'],
  generic: ['.env', '*.log', '.DS_Store', 'Thumbs.db', '.vscode/', '.idea/'],
};
function initInfo(dir) {
  const has = f => fs.existsSync(path.join(dir, f));
  const files = (() => { try { return fs.readdirSync(dir); } catch { return []; } })();
  const kind = has('package.json') ? 'node' : files.some(f => /\.(sln|csproj)$/i.test(f)) ? 'dotnet'
    : has('requirements.txt') || has('pyproject.toml') ? 'python' : has('pom.xml') || has('build.gradle') ? 'java' : 'generic';
  return {
    dir, name: path.basename(dir), kind, files: files.length,
    hasGitignore: has('.gitignore'), hasReadme: files.some(f => /^readme(\.md)?$/i.test(f)),
    gitignore: GITIGNORES[kind].join('\n') + '\n',
  };
}
async function initRepo(dir, { branch = 'main', gitignore, readme, commit, message }) {
  await git(dir, ['init', '-b', branch]);
  if (gitignore && !fs.existsSync(path.join(dir, '.gitignore'))) fs.writeFileSync(path.join(dir, '.gitignore'), gitignore);
  if (readme && !fs.readdirSync(dir).some(f => /^readme(\.md)?$/i.test(f))) fs.writeFileSync(path.join(dir, 'README.md'), readme);
  if (commit) {
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-m', message || 'Commit inicial', '--allow-empty']);
  }
  return repoRoot(dir);
}
// Cuentas con sesión en GitHub CLI (no se devuelve ningún token).
async function ghAccounts() {
  try {
    const out = await run(ghPath(), process.cwd(), ['auth', 'status', '--hostname', 'github.com']);
    return [...out.matchAll(/account (\S+)[^\n]*\n\s*- Active account: (true|false)/g)].map(m => ({ login: m[1], active: m[2] === 'true' }));
  } catch (e) {
    const out = e.message || '';
    return [...out.matchAll(/account (\S+)[^\n]*\n\s*- Active account: (true|false)/g)].map(m => ({ login: m[1], active: m[2] === 'true' }));
  }
}
// Crea el repositorio en GitHub con la cuenta elegida de gh y sube la rama actual. El token se pasa solo al proceso de gh/git.
async function publishRepo(cwd, { account, name, description, visibility = 'private', owner }) {
  if (!/^[A-Za-z0-9._-]+$/.test(name || '')) throw new Error('Nombre de repositorio no válido: usa letras, números, guiones, puntos o guiones bajos.');
  if ((await git(cwd, ['remote'])).split('\n').includes('origin')) throw new Error('Este repositorio ya tiene un remoto "origin".');
  if (!(await git(cwd, ['rev-parse', '--verify', '-q', 'HEAD']).catch(() => ''))) throw new Error('El repositorio no tiene commits: haz un commit antes de publicarlo.');
  const gh = ghPath();
  const token = account ? (await run(gh, cwd, ['auth', 'token', '--hostname', 'github.com', '--user', account])).trim() : '';
  const env = { ...process.env, ...(token ? { GH_TOKEN: token } : {}), GH_PROMPT_DISABLED: '1' };
  const exec = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, { cwd, env, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
    (err, so, se) => (err ? reject(new Error(((se || '') + (so || '')).trim() || err.message)) : resolve((so || '').toString()))));
  const full = owner ? `${owner}/${name}` : name;
  const out = await exec(gh, ['repo', 'create', full, `--${visibility}`, ...(description ? ['--description', description] : []), '--source', '.', '--remote', 'origin']);
  const url = (out.match(/https:\/\/github\.com\/\S+/) || [])[0] || `https://github.com/${owner || account}/${name}`;
  const br = (await git(cwd, ['branch', '--show-current'])).trim();
  // Push con las credenciales de gh para esa cuenta (sin tocar el gestor de credenciales del sistema).
  await exec('git', ['-c', 'credential.helper=', '-c', `credential.helper=!"${gh.replace(/\\/g, '/')}" auth git-credential`, 'push', '-u', 'origin', br]);
  return { url: url.replace(/\.git$/, ''), branch: br };
}

// ---------- IPC ----------
ipcMain.handle('state:load', () => loadState());
ipcMain.handle('state:save', (_e, s) => saveState(s));
ipcMain.handle('repo:pick', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, { title: 'Abrir repositorio git', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  try { return await repoRoot(r.filePaths[0]); } catch { return { notRepo: true, dir: r.filePaths[0] }; }
});
ipcMain.handle('repo:initInfo', (_e, dir) => initInfo(dir));
ipcMain.handle('repo:init', (_e, dir, opts) => callIdentity.run(normId(opts.identity), () => initRepo(dir, opts)));
ipcMain.handle('repo:ghAccounts', () => ghAccounts());
ipcMain.handle('repo:publish', async (_e, dir, opts) => publishRepo(await repoRoot(dir), opts));
ipcMain.handle('repo:pickDir', async (e, title) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory', 'promptToCreate'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('repo:snapshot', (_e, dir, limit) => snapshot(dir, limit));
ipcMain.handle('repo:action', async (_e, dir, name, args, id) => {
  if (!actions[name]) throw new Error(`Acción desconocida: ${name}`);
  return callIdentity.run(normId(id), () => actions[name](dir, args || {}));
});
ipcMain.handle('ai:models', (_e, cfg) => aiModels(cfg));
ipcMain.handle('ai:copilotStatus', (_e, cfg, install) => copilotStatus(cfg, install));
ipcMain.handle('ai:agents', () => aiAgents());
ipcMain.handle('profile:identity', (_e, id) => { identity = normId(id); });
ipcMain.handle('profile:avatar', (_e, email) => (email ? avatarUrl(email) : ''));
// Integraciones por perfil y pull requests
ipcMain.handle('integ:list', (_e, pid) => integ.publicList(pid));
ipcMain.handle('integ:connect', async (_e, pid, provider, form) => {
  if (form.useGh) {
    const host = provider === 'github-enterprise' ? String(form.host || '').replace(/^https?:\/\//, '').replace(/\/+$/, '') : '';
    try {
      form.token = (await run('gh', process.cwd(), ['auth', 'token', ...(host ? ['--hostname', host] : [])])).trim();
    } catch (e) {
      throw new Error(`No hay sesión de GitHub CLI${host ? ' para ' + host : ''}. Ejecuta "gh auth login" o usa un token.`);
    }
    form.via = 'gh';
  }
  return integ.connect(pid, provider, form);
});
ipcMain.handle('integ:disconnect', (_e, pid, provider) => integ.disconnect(pid, provider));
ipcMain.handle('integ:deleteProfile', (_e, pid) => integ.deleteProfile(pid));
ipcMain.handle('pr:list', async (_e, pid, dir) => integ.prList(pid, await prRemote(await repoRoot(dir))));
ipcMain.handle('gha:list', async (_e, pid, dir, opts) => integ.ghActions(pid, await prRemote(await repoRoot(dir)), opts || {}));
ipcMain.handle('gha:do', async (_e, pid, dir, args) => integ.ghActionsDo(pid, await prRemote(await repoRoot(dir)), args || {}));
ipcMain.handle('pr:detail', async (_e, pid, dir, n) => integ.prDetail(pid, await prRemote(await repoRoot(dir)), n));
ipcMain.handle('pr:comments', async (_e, pid, dir, n) => integ.prComments(pid, await prRemote(await repoRoot(dir)), n));
// Datos del formulario de pull request (revisores, asignados, etiquetas) para el repo destino.
ipcMain.handle('pr:meta', async (_e, pid, dir, toRemote) => {
  const cwd = await repoRoot(dir);
  const { to } = await prRemotes(cwd, toRemote, toRemote);
  const r = await integ.prMeta(pid, to).catch(e => ({ error: e.message }));
  if (r && !r.error) return { ...r, via: 'integration' };
  if (to.provider === 'github') {
    // Sin integración: se intenta con la sesión de GitHub CLI.
    try {
      const host = new URL(to.web).host, p = repoPathOf(to);
      const api = async q => JSON.parse(await run('gh', cwd, ['api', ...(host !== 'github.com' ? ['--hostname', host] : []), q]));
      const [users, labels] = await Promise.all([api(`repos/${p}/assignees?per_page=100`).catch(() => []), api(`repos/${p}/labels?per_page=100`).catch(() => [])]);
      return {
        provider: 'github', via: 'gh', fields: { reviewers: true, assignees: true, labels: true },
        users: users.map(u => ({ id: u.login, login: u.login, name: u.login, avatar: u.avatar_url })),
        labels: labels.map(l => ({ id: l.name, name: l.name, color: '#' + l.color, description: l.description || '' })),
      };
    } catch { /* sin gh */ }
  }
  return { provider: to.provider, via: 'none', fields: {}, users: [], labels: [], error: r?.error };
});
ipcMain.handle('pr:review', async (_e, pid, dir, n, args) => integ.prReview(pid, await prRemote(await repoRoot(dir)), n, args));
ipcMain.handle('pr:copilot', async (_e, pid, dir, n) => {
  const cwd = await repoRoot(dir);
  const r = await integ.prRequestCopilot(pid, await prRemote(cwd), n);
  if (r.ok) return 'Copilot añadido como revisor. Su revisión aparecerá en unos minutos.';
  // Respaldo: GitHub CLI sabe pedir la revisión de Copilot con @copilot.
  try {
    await run('gh', cwd, ['pr', 'edit', String(n), '-R', r.fallback.repoArg, '--add-reviewer', '@copilot']);
    return 'Copilot añadido como revisor (con GitHub CLI). Su revisión aparecerá en unos minutos.';
  } catch (e) {
    throw new Error(`No se pudo pedir la revisión a Copilot. ${r.error ? r.error + ' ' : ''}${e.message}\n`
      + 'Comprueba que tu cuenta u organización tiene Copilot code review habilitado.');
  }
});
ipcMain.handle('jira:issues', (_e, pid, keys) => integ.jiraIssues(pid, keys));
ipcMain.handle('jira:boards', (_e, pid, opts) => integ.jiraBoards(pid, opts || {}));
ipcMain.handle('jira:search', (_e, pid, opts) => integ.jiraSearch(pid, opts || {}));
ipcMain.handle('jira:assignMe', (_e, pid, key) => integ.jiraAssignMe(pid, String(key)));
ipcMain.handle('jira:attachment', (_e, pid, id) => integ.jiraAttachment(pid, String(id)));
ipcMain.handle('git:globalIdentity', async () => {
  const get = k => git(process.cwd(), ['config', '--global', k]).then(s => s.trim()).catch(() => '');
  return { name: await get('user.name'), email: await get('user.email') };
});
ipcMain.handle('shell:openPath', (_e, p) => shell.openPath(p));
ipcMain.handle('shell:openExternal', (_e, url) => (/^https:\/\//.test(url) ? shell.openExternal(url) : null));
// Rutas pasadas por línea de comandos: `npm start -- C:\ruta\repo`
ipcMain.handle('app:argv', () => process.argv.slice(app.isPackaged ? 1 : 2)
  .filter(a => !a.startsWith('-') && a !== '.')
  .filter(a => { try { return fs.statSync(a).isDirectory(); } catch { return false; } })
  .map(a => path.resolve(a)));

function createWindow() {
  const win = new BrowserWindow({
    width: 1500, height: 920, minWidth: 1000, minHeight: 560,
    backgroundColor: '#1b1f27',
    title: 'Git Árbol',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('focus', () => win.webContents.send('window:focus'));
  // Captura de pantalla para pruebas: GIT_ARBOL_SHOT=salida.png [GIT_ARBOL_SHOT_JS=código]
  if (process.env.GIT_ARBOL_SHOT) {
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      // GIT_ARBOL_SHOT_KEYS="Control+Shift+F": teclas reales enviadas a la ventana antes del script.
      if (process.env.GIT_ARBOL_SHOT_PRE_JS) await win.webContents.executeJavaScript(process.env.GIT_ARBOL_SHOT_PRE_JS).catch(() => {});
      if (process.env.GIT_ARBOL_KEYLOG) win.webContents.on('before-input-event', (_e, i) => console.log('KEY', i.type, i.key, i.code, i.control, i.shift));
      for (const combo of (process.env.GIT_ARBOL_SHOT_KEYS || '').split(/\s+/).filter(Boolean)) {
        win.focus(); win.webContents.focus();
        const click = combo.match(/^click:(\d+),(\d+)$/);
        if (click) {
          const [x, y] = [Number(click[1]), Number(click[2])];
          win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
          win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
          await new Promise(res => setTimeout(res, 400));
          continue;
        }
        const parts = combo.split('+'), keyCode = parts.pop(), modifiers = parts.map(m => m.toLowerCase());
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
        await new Promise(res => setTimeout(res, 600));
      }
      if (process.env.GIT_ARBOL_SHOT_JS) {
        const r = await win.webContents.executeJavaScript(process.env.GIT_ARBOL_SHOT_JS).catch(e => 'ERR ' + e.message);
        console.log('JS:', JSON.stringify(r));
        await new Promise(res => setTimeout(res, 1500));
      }
      fs.writeFileSync(process.env.GIT_ARBOL_SHOT, (await win.webContents.capturePage()).toPNG());
      app.quit();
    }, Number(process.env.GIT_ARBOL_SHOT_DELAY || 3500)));
  }
}

// Carpeta de datos alternativa (útil para pruebas sin tocar la configuración real).
if (process.env.GIT_ARBOL_USERDATA) app.setPath('userData', process.env.GIT_ARBOL_USERDATA);
app.whenReady().then(() => { integ.init(app.getPath('userData')); createWindow(); });
app.on('window-all-closed', () => app.quit());
