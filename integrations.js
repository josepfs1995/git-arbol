// Integraciones por perfil: GitHub, GitHub Enterprise, GitLab, GitLab self-managed, Bitbucket, Azure DevOps y Jira.
// Los tokens se guardan cifrados (safeStorage → DPAPI en Windows) y nunca salen del proceso principal.
const { safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

let file = null;
const meCache = new Map();
const forget = pid => { for (const k of [...meCache.keys()]) if (k.startsWith(pid + ':')) meCache.delete(k); };
const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
const save = d => fs.writeFileSync(file, JSON.stringify(d, null, 2));
function init(userData) { file = path.join(userData, 'integraciones.json'); }

function enc(s) {
  if (!s) return '';
  return safeStorage.isEncryptionAvailable()
    ? 'enc:' + safeStorage.encryptString(s).toString('base64')
    : 'raw:' + Buffer.from(s).toString('base64');
}
function dec(s) {
  if (!s) return '';
  if (s.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(s.slice(4), 'base64'));
  if (s.startsWith('raw:')) return Buffer.from(s.slice(4), 'base64').toString();
  return '';
}
const b64 = s => Buffer.from(s).toString('base64');
const normHost = h => String(h || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');

// ---------- HTTP ----------
async function req(url, { headers = {}, method = 'GET', body } = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'User-Agent': 'git-arbol', Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = data?.message || data?.error?.message || data?.errorMessages?.join(', ') || (Array.isArray(data?.errors) ? data.errors.map(e => e.message || e).join(', ') : '')
      || (typeof data === 'string' ? data.replace(/<[^>]+>/g, ' ').trim().slice(0, 200) : '');
    const e = new Error(`${res.status} ${msg || res.statusText}`);
    e.status = res.status;
    throw e;
  }
  return data;
}

// ---------- Repositorio a partir del remoto ----------
function repoInfo(remote) {
  if (!remote?.web) return null;
  const u = new URL(remote.web);
  const host = u.host.toLowerCase();
  const parts = u.pathname.replace(/^\/+|\/+$/g, '').split('/');
  if (/dev\.azure\.com$/.test(host)) {
    const gi = parts.indexOf('_git');
    return { host, provider: 'azure', org: parts[0], project: parts[gi - 1], name: parts[gi + 1], path: parts.join('/'), web: remote.web };
  }
  if (/\.visualstudio\.com$/.test(host)) {
    const gi = parts.indexOf('_git');
    return { host, provider: 'azure', org: host.split('.')[0], project: parts[gi - 1], name: parts[gi + 1], path: parts.join('/'), web: remote.web };
  }
  return { host, provider: remote.provider, path: parts.join('/'), web: remote.web };
}

function pick(all, repo) {
  const h = repo.host;
  if (h === 'github.com') return ['github', all.github];
  if (h === 'gitlab.com') return ['gitlab', all.gitlab];
  if (h === 'bitbucket.org') return ['bitbucket', all.bitbucket];
  if (repo.provider === 'azure') return ['azure', all.azure];
  if (all['github-enterprise'] && normHost(all['github-enterprise'].host) === h) return ['github-enterprise', all['github-enterprise']];
  if (all['gitlab-self'] && normHost(all['gitlab-self'].host) === h) return ['gitlab-self', all['gitlab-self']];
  if (repo.provider === 'github') return ['github-enterprise', null];
  if (repo.provider === 'gitlab') return ['gitlab-self', null];
  return [null, null];
}

// ---------- Adaptadores ----------
const reviewState = s => ({ APPROVED: 'APPROVED', CHANGES_REQUESTED: 'CHANGES_REQUESTED', COMMENTED: 'COMMENTED', DISMISSED: 'PENDING' }[s] || 'PENDING');

const github = {
  api: cfg => (cfg?.host && normHost(cfg.host) !== 'github.com' ? `https://${normHost(cfg.host)}/api/v3` : 'https://api.github.com'),
  headers: cfg => ({ Accept: 'application/vnd.github+json', ...(cfg?.token ? { Authorization: `Bearer ${cfg.token}` } : {}) }),
  user: u => (u ? { login: u.login, name: u.login, avatar: u.avatar_url, id: u.id } : null),
  async me(cfg) { const u = await req(`${github.api(cfg)}/user`, { headers: github.headers(cfg) }); return { login: u.login, name: u.name || u.login, avatar: u.avatar_url, id: u.id }; },
  norm(p, me) {
    return {
      number: p.number, title: p.title, url: p.html_url, draft: !!p.draft, author: github.user(p.user),
      headSha: p.head?.sha, source: p.head?.ref, sourceRepo: p.head?.repo?.full_name, fork: !!p.head?.repo && p.head.repo.full_name !== p.base?.repo?.full_name, target: p.base?.ref, created: p.created_at, updated: p.updated_at,
      body: p.body || '', labels: (p.labels || []).map(l => ({ name: l.name, color: '#' + (l.color || '6b7383') })),
      assignees: (p.assignees || []).map(github.user),
      reviewers: (p.requested_reviewers || []).map(u => ({ ...github.user(u), state: 'PENDING' })),
      mine: !!me && p.user?.login === me.login,
      assigned: !!me && (p.assignees || []).some(a => a.login === me.login),
      reviewRequested: !!me && (p.requested_reviewers || []).some(r => r.login === me.login),
    };
  },
  async list(cfg, repo, me) {
    const out = [];
    for (let page = 1; page <= 3; page++) {
      const arr = await req(`${github.api(cfg)}/repos/${repo.path}/pulls?state=open&per_page=100&page=${page}`, { headers: github.headers(cfg) });
      out.push(...arr.map(p => github.norm(p, me)));
      if (arr.length < 100) break;
    }
    return out;
  },
  async detail(cfg, repo, n, me) {
    const base = `${github.api(cfg)}/repos/${repo.path}/pulls/${n}`, headers = github.headers(cfg);
    const [p, reviews, files] = await Promise.all([
      req(base, { headers }), req(`${base}/reviews?per_page=100`, { headers }).catch(() => []), req(`${base}/files?per_page=100`, { headers }).catch(() => []),
    ]);
    const pr = github.norm(p, me);
    const last = new Map();
    for (const r of reviews) {
      if (!r.user) continue;
      const prev = last.get(r.user.login);
      if (r.state === 'COMMENTED' && prev && prev.state !== 'COMMENTED') continue; // un comentario no anula una aprobación
      last.set(r.user.login, { ...github.user(r.user), state: reviewState(r.state) });
    }
    for (const r of last.values()) if (!pr.reviewers.some(x => x.login === r.login)) pr.reviewers.push(r);
    Object.assign(pr, {
      additions: p.additions, deletions: p.deletions, changedFiles: p.changed_files, commits: p.commits,
      comments: (p.comments || 0) + (p.review_comments || 0), mergeable: p.mergeable_state,
      files: files.map(f => ({ status: { added: 'A', removed: 'D', renamed: 'R', copied: 'C' }[f.status] || 'M', path: f.filename, from: f.previous_filename || null, additions: f.additions, deletions: f.deletions })),
    });
    return pr;
  },
};

const bitbucket = {
  api: 'https://api.bitbucket.org/2.0',
  headers: cfg => (cfg?.token ? { Authorization: 'Basic ' + b64(`${cfg.username}:${cfg.token}`) } : {}),
  user: u => (u ? { login: u.nickname || u.display_name, name: u.display_name, avatar: u.links?.avatar?.href, id: u.account_id } : null),
  async me(cfg) { const u = await req(`${bitbucket.api}/user`, { headers: bitbucket.headers(cfg) }); return { ...bitbucket.user(u), login: u.username || u.nickname }; },
  norm(p, me) {
    const parts = p.participants || [];
    return {
      number: p.id, title: p.title, url: p.links?.html?.href, draft: !!p.draft, author: bitbucket.user(p.author),
      headSha: p.source?.commit?.hash, source: p.source?.branch?.name, fork: !!p.source?.repository && p.source.repository.full_name !== p.destination?.repository?.full_name, target: p.destination?.branch?.name, created: p.created_on, updated: p.updated_on,
      body: p.description || p.summary?.raw || '', labels: [], assignees: [],
      reviewers: (p.reviewers || []).map(r => {
        const pt = parts.find(x => x.user?.account_id === r.account_id);
        const state = pt?.state === 'approved' || pt?.approved ? 'APPROVED' : pt?.state === 'changes_requested' ? 'CHANGES_REQUESTED' : 'PENDING';
        return { ...bitbucket.user(r), state };
      }),
      mine: !!me && p.author?.account_id === me.id,
      assigned: false,
      reviewRequested: !!me && (p.reviewers || []).some(r => r.account_id === me.id),
      comments: p.comment_count,
    };
  },
  async list(cfg, repo, me) {
    const out = [];
    let url = `${bitbucket.api}/repositories/${repo.path}/pullrequests?state=OPEN&pagelen=50&fields=${encodeURIComponent('+values.participants,+values.reviewers,+values.description')}`;
    for (let i = 0; url && i < 4; i++) {
      const d = await req(url, { headers: bitbucket.headers(cfg) });
      out.push(...(d.values || []).map(p => bitbucket.norm(p, me)));
      url = d.next;
    }
    return out;
  },
  async detail(cfg, repo, n, me) {
    const base = `${bitbucket.api}/repositories/${repo.path}/pullrequests/${n}`, headers = bitbucket.headers(cfg);
    const [p, ds] = await Promise.all([req(base, { headers }), req(`${base}/diffstat?pagelen=100`, { headers }).catch(() => ({ values: [] }))]);
    const pr = bitbucket.norm(p, me);
    const files = (ds.values || []).map(f => ({
      status: { added: 'A', removed: 'D', renamed: 'R' }[f.status] || 'M', path: (f.new || f.old)?.path, from: f.status === 'renamed' ? f.old?.path : null,
      additions: f.lines_added, deletions: f.lines_removed,
    }));
    return { ...pr, files, changedFiles: files.length, additions: files.reduce((a, f) => a + (f.additions || 0), 0), deletions: files.reduce((a, f) => a + (f.deletions || 0), 0) };
  },
};

const gitlab = {
  api: (cfg, repo) => `https://${normHost(cfg?.host) || repo?.host || 'gitlab.com'}/api/v4`,
  headers: cfg => (cfg?.token ? { 'PRIVATE-TOKEN': cfg.token } : {}),
  user: u => (u ? { login: u.username, name: u.name, avatar: u.avatar_url, id: u.id } : null),
  async me(cfg) { return gitlab.user(await req(`${gitlab.api(cfg)}/user`, { headers: gitlab.headers(cfg) })); },
  pid: repo => encodeURIComponent(repo.path),
  norm(m, me) {
    return {
      number: m.iid, title: m.title, url: m.web_url, draft: !!(m.draft || m.work_in_progress), author: gitlab.user(m.author),
      headSha: m.sha, source: m.source_branch, fork: m.source_project_id !== m.target_project_id, target: m.target_branch, created: m.created_at, updated: m.updated_at, body: m.description || '',
      labels: (m.labels || []).map(n => ({ name: typeof n === 'string' ? n : n.name, color: '#6b7383' })),
      assignees: (m.assignees || []).map(gitlab.user),
      reviewers: (m.reviewers || []).map(u => ({ ...gitlab.user(u), state: 'PENDING' })),
      mine: !!me && m.author?.id === me.id,
      assigned: !!me && (m.assignees || []).some(a => a.id === me.id),
      reviewRequested: !!me && (m.reviewers || []).some(r => r.id === me.id),
      comments: m.user_notes_count,
    };
  },
  async list(cfg, repo, me) {
    const arr = await req(`${gitlab.api(cfg, repo)}/projects/${gitlab.pid(repo)}/merge_requests?state=opened&per_page=100`, { headers: gitlab.headers(cfg) });
    return arr.map(m => gitlab.norm(m, me));
  },
  async detail(cfg, repo, n, me) {
    const base = `${gitlab.api(cfg, repo)}/projects/${gitlab.pid(repo)}/merge_requests/${n}`, headers = gitlab.headers(cfg);
    const [m, appr, diffs] = await Promise.all([
      req(base, { headers }), req(`${base}/approvals`, { headers }).catch(() => null), req(`${base}/diffs?per_page=100`, { headers }).catch(() => []),
    ]);
    const pr = gitlab.norm(m, me);
    for (const a of appr?.approved_by || []) {
      const u = gitlab.user(a.user);
      const r = pr.reviewers.find(x => x.id === u.id);
      if (r) r.state = 'APPROVED'; else pr.reviewers.push({ ...u, state: 'APPROVED' });
    }
    const files = (Array.isArray(diffs) ? diffs : []).map(f => ({
      status: f.new_file ? 'A' : f.deleted_file ? 'D' : f.renamed_file ? 'R' : 'M', path: f.new_path, from: f.renamed_file ? f.old_path : null,
    }));
    return { ...pr, files, changedFiles: files.length || Number(m.changes_count) || 0 };
  },
};

const azure = {
  headers: cfg => ({ Authorization: 'Basic ' + b64(':' + (cfg?.token || '')) }),
  base: repo => `https://dev.azure.com/${repo.org}/${encodeURIComponent(repo.project)}/_apis/git/repositories/${encodeURIComponent(repo.name)}`,
  user: u => (u ? { login: u.uniqueName, name: u.displayName, avatar: u.imageUrl, id: u.id } : null),
  async me(cfg, org) {
    const d = await req(`https://dev.azure.com/${org || cfg.org}/_apis/connectionData`, { headers: azure.headers(cfg) });
    return { login: d.authenticatedUser?.properties?.Account?.$value || d.authenticatedUser?.providerDisplayName, name: d.authenticatedUser?.providerDisplayName, id: d.authenticatedUser?.id };
  },
  vote: v => (v >= 5 ? 'APPROVED' : v <= -5 ? 'CHANGES_REQUESTED' : 'PENDING'),
  norm(p, me, repo) {
    return {
      number: p.pullRequestId, title: p.title, url: `${repo.web}/pullrequest/${p.pullRequestId}`, draft: !!p.isDraft, author: azure.user(p.createdBy),
      headSha: p.lastMergeSourceCommit?.commitId, source: (p.sourceRefName || '').replace('refs/heads/', ''), fork: !!p.forkSource, target: (p.targetRefName || '').replace('refs/heads/', ''),
      created: p.creationDate, body: p.description || '', labels: (p.labels || []).map(l => ({ name: l.name, color: '#6b7383' })), assignees: [],
      reviewers: (p.reviewers || []).map(r => ({ ...azure.user(r), state: azure.vote(r.vote) })),
      mine: !!me && p.createdBy?.id === me.id, assigned: false,
      reviewRequested: !!me && (p.reviewers || []).some(r => r.id === me.id),
    };
  },
  async list(cfg, repo, me) {
    const d = await req(`${azure.base(repo)}/pullrequests?searchCriteria.status=active&$top=100&api-version=7.0`, { headers: azure.headers(cfg) });
    return (d.value || []).map(p => azure.norm(p, me, repo));
  },
  async detail(cfg, repo, n, me) {
    const p = await req(`${azure.base(repo)}/pullrequests/${n}?api-version=7.0`, { headers: azure.headers(cfg) });
    return { ...azure.norm(p, me, repo), files: null }; // la lista de archivos se calcula con git local
  },
};

const ADAPTERS = { github, 'github-enterprise': github, gitlab, 'gitlab-self': gitlab, bitbucket, azure };

// ---------- Comentarios de un pull request ----------
// Devuelve hilos: { id, kind: 'comment' | 'review' | 'inline', state?, path?, line?, hunk?, resolved?, url?, comments: [{ id, author, date, body }] }
const pages = async (url, opts, key) => {
  // GitHub/GitLab devuelven arrays paginados con &page=N; Bitbucket, objetos con "next".
  const out = [];
  let next = url;
  for (let i = 1; next && i <= 10; i++) {
    const r = await req(next, opts);
    if (Array.isArray(r)) { out.push(...r); next = r.length >= 100 ? `${url}&page=${i + 1}` : null; }
    else { out.push(...(r[key || 'values'] || [])); next = r.next || null; }
  }
  return out;
};
const COMMENTS = {
  async github(cfg, repo, n) {
    const H = { headers: github.headers(cfg) }, base = `${github.api(cfg)}/repos/${repo.path}`;
    const [issue, reviews, inline] = await Promise.all([
      pages(`${base}/issues/${n}/comments?per_page=100`, H).catch(() => []),
      pages(`${base}/pulls/${n}/reviews?per_page=100`, H).catch(() => []),
      pages(`${base}/pulls/${n}/comments?per_page=100`, H).catch(() => []),
    ]);
    const c = x => ({ id: x.id, author: github.user(x.user), date: x.created_at || x.submitted_at, body: x.body || '' });
    const threads = [
      ...issue.map(x => ({ id: `i${x.id}`, kind: 'comment', url: x.html_url, comments: [c(x)] })),
      ...reviews.filter(r => r.body || r.state !== 'COMMENTED').map(r => ({ id: `r${r.id}`, kind: 'review', state: reviewState(r.state), url: r.html_url, comments: [c(r)] })),
    ];
    const roots = new Map();
    for (const x of inline.sort((a, b) => a.id - b.id)) {
      const root = x.in_reply_to_id && roots.get(x.in_reply_to_id);
      if (root) { root.comments.push(c(x)); roots.set(x.id, root); continue; }
      const t = { id: `l${x.id}`, kind: 'inline', path: x.path, line: x.line || x.original_line, hunk: (x.diff_hunk || '').split('\n').slice(-6).join('\n'), outdated: x.position == null, url: x.html_url, comments: [c(x)] };
      roots.set(x.id, t); threads.push(t);
    }
    return threads;
  },
  async gitlab(cfg, repo, n) {
    const H = { headers: gitlab.headers(cfg) };
    const ds = await pages(`${gitlab.api(cfg, repo)}/projects/${gitlab.pid(repo)}/merge_requests/${n}/discussions?per_page=100`, H);
    return ds.map(d => {
      const notes = (d.notes || []).filter(x => !x.system);
      if (!notes.length) return null;
      const pos = notes[0].position;
      return {
        id: `g${d.id}`, kind: pos ? 'inline' : 'comment', path: pos?.new_path || pos?.old_path, line: pos?.new_line || pos?.old_line,
        resolved: notes[0].resolvable ? !!notes[0].resolved : undefined,
        comments: notes.map(x => ({ id: x.id, author: gitlab.user(x.author), date: x.created_at, body: x.body || '' })),
      };
    }).filter(Boolean);
  },
  async bitbucket(cfg, repo, n) {
    const all = await pages(`${bitbucket.api}/repositories/${repo.path}/pullrequests/${n}/comments?pagelen=100`, { headers: bitbucket.headers(cfg) });
    const byId = new Map(), threads = [];
    for (const x of all.filter(x => !x.deleted).sort((a, b) => a.id - b.id)) {
      const cm = { id: x.id, author: bitbucket.user(x.user), date: x.created_on, body: x.content?.raw || '' };
      const parent = x.parent && byId.get(x.parent.id);
      if (parent) { parent.comments.push(cm); byId.set(x.id, parent); continue; }
      const t = { id: `b${x.id}`, kind: x.inline ? 'inline' : 'comment', path: x.inline?.path, line: x.inline?.to || x.inline?.from, url: x.links?.html?.href, comments: [cm] };
      byId.set(x.id, t); threads.push(t);
    }
    return threads;
  },
  async azure(cfg, repo, n) {
    const r = await req(`${azure.base(repo)}/pullRequests/${n}/threads?api-version=7.0`, { headers: azure.headers(cfg) });
    return (r.value || []).filter(t => !t.isDeleted).map(t => {
      const comments = (t.comments || []).filter(x => x.commentType !== 'system' && !x.isDeleted && x.content);
      if (!comments.length) return null;
      return {
        id: `a${t.id}`, kind: t.threadContext?.filePath ? 'inline' : 'comment', path: (t.threadContext?.filePath || '').replace(/^\//, '') || undefined,
        line: t.threadContext?.rightFileStart?.line || t.threadContext?.leftFileStart?.line, resolved: t.status ? ['fixed', 'closed', 'wontFix', 'byDesign'].includes(t.status) : undefined,
        comments: comments.map(x => ({ id: x.id, author: azure.user(x.author), date: x.publishedDate, body: x.content })),
      };
    }).filter(Boolean);
  },
};
COMMENTS['github-enterprise'] = COMMENTS.github;
COMMENTS['gitlab-self'] = COMMENTS.gitlab;

async function prComments(profileId, remote, number) {
  const { repo, provider, cfg } = resolve(profileId, remote);
  if (!provider) throw new Error('Este remoto no tiene una integración compatible.');
  try {
    const threads = await COMMENTS[provider](cfg || {}, repo, number);
    const first = t => new Date(t.comments[0]?.date || 0).getTime();
    return threads.sort((a, b) => first(a) - first(b));
  } catch (e) {
    if (cfg?.token && [401, 403, 404].includes(e.status)) throw new Error(accessHint(provider, repo, cfg, e));
    throw e;
  }
}

// ---------- Datos para el formulario de pull request: revisores, asignados y etiquetas ----------
const META = {
  async github(cfg, repo) {
    const H = { headers: github.headers(cfg) }, base = `${github.api(cfg)}/repos/${repo.path}`;
    const [users, labels] = await Promise.all([
      req(`${base}/assignees?per_page=100`, H).catch(() => []),
      req(`${base}/labels?per_page=100`, H).catch(() => []),
    ]);
    return {
      fields: { reviewers: true, assignees: true, labels: true },
      users: users.map(u => ({ id: u.login, login: u.login, name: u.login, avatar: u.avatar_url })),
      labels: labels.map(l => ({ id: l.name, name: l.name, color: '#' + l.color, description: l.description || '' })),
    };
  },
  async gitlab(cfg, repo) {
    const H = { headers: gitlab.headers(cfg) }, base = `${gitlab.api(cfg, repo)}/projects/${gitlab.pid(repo)}`;
    const [users, labels] = await Promise.all([
      req(`${base}/members/all?per_page=100`, H).catch(() => []),
      req(`${base}/labels?per_page=100`, H).catch(() => []),
    ]);
    return {
      fields: { reviewers: true, assignees: true, labels: true },
      users: users.map(u => ({ id: u.id, login: u.username, name: u.name, avatar: u.avatar_url })),
      labels: labels.map(l => ({ id: l.name, name: l.name, color: l.color, description: l.description || '' })),
    };
  },
  async bitbucket(cfg, repo) {
    const H = { headers: bitbucket.headers(cfg) }, ws = repo.path.split('/')[0];
    const [def, members] = await Promise.all([
      req(`${bitbucket.api}/repositories/${repo.path}/effective-default-reviewers?pagelen=100`, H).catch(() => ({ values: [] })),
      req(`${bitbucket.api}/workspaces/${ws}/members?pagelen=100`, H).catch(() => ({ values: [] })),
    ]);
    const map = new Map();
    for (const u of [...(def.values || []).map(v => v.user), ...(members.values || []).map(v => v.user)]) {
      if (u?.uuid && !map.has(u.uuid)) map.set(u.uuid, { id: u.uuid, login: u.nickname || u.display_name, name: u.display_name, avatar: u.links?.avatar?.href });
    }
    return { fields: { reviewers: true, assignees: false, labels: false }, users: [...map.values()], labels: [], defaultReviewers: (def.values || []).map(v => v.user?.uuid).filter(Boolean) };
  },
  async azure() { return { fields: { reviewers: false, assignees: false, labels: false }, users: [], labels: [] }; },
};
META['github-enterprise'] = META.github;
META['gitlab-self'] = META.gitlab;

// ---------- Crear pull request con todas las opciones ----------
// args: { source, target, title, body, draft, reviewers, assignees, labels, headOwner }
const CREATE = {
  async github(cfg, repo, a) {
    const H = github.headers(cfg), base = `${github.api(cfg)}/repos/${repo.path}`;
    const head = a.headOwner ? `${a.headOwner}:${a.source}` : a.source;
    const p = await req(`${base}/pulls`, { method: 'POST', headers: H, body: { title: a.title, head, base: a.target, body: a.body, draft: !!a.draft } });
    const warnings = [];
    const extra = async (what, fn) => { try { await fn(); } catch (e) { warnings.push(`${what}: ${e.message}`); } };
    if (a.reviewers?.length) await extra('Revisores', () => req(`${base}/pulls/${p.number}/requested_reviewers`, { method: 'POST', headers: H, body: { reviewers: a.reviewers } }));
    if (a.assignees?.length) await extra('Asignados', () => req(`${base}/issues/${p.number}/assignees`, { method: 'POST', headers: H, body: { assignees: a.assignees } }));
    if (a.labels?.length) {
      // POST /labels y, si falla, PATCH del issue (otro permiso del token). Después se comprueba que quedaron puestas.
      let err = null;
      try { await req(`${base}/issues/${p.number}/labels`, { method: 'POST', headers: H, body: { labels: a.labels } }); } catch (e) { err = e; }
      if (err) {
        try { await req(`${base}/issues/${p.number}`, { method: 'PATCH', headers: H, body: { labels: a.labels } }); err = null; } catch (e) { err = e; }
      }
      let missing = [];
      try {
        const now = await req(`${base}/issues/${p.number}/labels`, { headers: H });
        const have = new Set((now || []).map(l => String(l.name).toLowerCase()));
        missing = a.labels.filter(l => !have.has(String(l).toLowerCase()));
      } catch { /* sin lectura: se confía en la respuesta anterior */ }
      if (err) warnings.push(`Etiquetas (${a.labels.join(', ')}): ${err.message}`);
      else if (missing.length) warnings.push(`Etiquetas: GitHub no aplicó ${missing.join(', ')} (puede que tu usuario no tenga permiso para etiquetar o que una regla del repositorio las quite).`);
    }
    return { url: p.html_url, number: p.number, warnings };
  },
  async gitlab(cfg, repo, a) {
    const m = await req(`${gitlab.api(cfg, repo)}/projects/${gitlab.pid(repo)}/merge_requests`, {
      method: 'POST', headers: gitlab.headers(cfg),
      body: {
        source_branch: a.source, target_branch: a.target, title: (a.draft && !/^draft:/i.test(a.title) ? 'Draft: ' : '') + a.title, description: a.body,
        ...(a.assignees?.length ? { assignee_ids: a.assignees } : {}), ...(a.reviewers?.length ? { reviewer_ids: a.reviewers } : {}),
        ...(a.labels?.length ? { labels: a.labels.join(',') } : {}),
      },
    });
    return { url: m.web_url, number: m.iid, warnings: [] };
  },
  async bitbucket(cfg, repo, a) {
    const p = await req(`${bitbucket.api}/repositories/${repo.path}/pullrequests`, {
      method: 'POST', headers: bitbucket.headers(cfg),
      body: {
        title: a.title, description: a.body, draft: !!a.draft, source: { branch: { name: a.source } }, destination: { branch: { name: a.target } },
        ...(a.reviewers?.length ? { reviewers: a.reviewers.map(uuid => ({ uuid })) } : {}),
      },
    });
    return { url: p.links?.html?.href, number: p.id, warnings: [] };
  },
  async azure(cfg, repo, a) {
    const p = await req(`${azure.base(repo)}/pullrequests?api-version=7.0`, {
      method: 'POST', headers: azure.headers(cfg),
      body: { sourceRefName: `refs/heads/${a.source}`, targetRefName: `refs/heads/${a.target}`, title: a.title, description: a.body, isDraft: !!a.draft },
    });
    return { url: `${repo.web}/pullrequest/${p.pullRequestId}`, number: p.pullRequestId, warnings: [] };
  },
};
CREATE['github-enterprise'] = CREATE.github;
CREATE['gitlab-self'] = CREATE.gitlab;

// ---------- Revisiones: aprobar, comentar, solicitar cambios ----------
// event: 'APPROVE' | 'COMMENT' | 'REQUEST_CHANGES'
const REVIEW = {
  async github(cfg, repo, n, { event, body }) {
    await req(`${github.api(cfg)}/repos/${repo.path}/pulls/${n}/reviews`, { method: 'POST', headers: github.headers(cfg), body: { event, body: body || '' } });
  },
  async gitlab(cfg, repo, n, { event, body }) {
    const base = `${gitlab.api(cfg, repo)}/projects/${gitlab.pid(repo)}/merge_requests/${n}`, headers = gitlab.headers(cfg);
    if (event === 'APPROVE') await req(`${base}/approve`, { method: 'POST', headers, body: {} });
    if (event === 'REQUEST_CHANGES') await req(`${base}/unapprove`, { method: 'POST', headers, body: {} }).catch(() => {});
    const text = event === 'REQUEST_CHANGES' ? `**Cambios solicitados**\n\n${body || ''}` : body;
    if (text?.trim()) await req(`${base}/notes`, { method: 'POST', headers, body: { body: text } });
  },
  async bitbucket(cfg, repo, n, { event, body }) {
    const base = `${bitbucket.api}/repositories/${repo.path}/pullrequests/${n}`, headers = bitbucket.headers(cfg);
    if (event === 'APPROVE') await req(`${base}/approve`, { method: 'POST', headers });
    if (event === 'REQUEST_CHANGES') await req(`${base}/request-changes`, { method: 'POST', headers });
    if (body?.trim()) await req(`${base}/comments`, { method: 'POST', headers, body: { content: { raw: body } } });
  },
  async azure(cfg, repo, n, { event, body }, me) {
    const base = `${azure.base(repo)}/pullrequests/${n}`, headers = azure.headers(cfg);
    if (event !== 'COMMENT') {
      if (!me?.id) throw new Error('No se pudo identificar tu usuario de Azure DevOps.');
      await req(`${base}/reviewers/${me.id}?api-version=7.0`, { method: 'PUT', headers, body: { vote: event === 'APPROVE' ? 10 : -5 } });
    }
    if (body?.trim()) await req(`${base}/threads?api-version=7.0`, { method: 'POST', headers, body: { comments: [{ content: body, commentType: 1 }], status: 1 } });
  },
};
REVIEW['github-enterprise'] = REVIEW.github;
REVIEW['gitlab-self'] = REVIEW.gitlab;

const COPILOT_BOT = 'copilot-pull-request-reviewer[bot]';
async function requestCopilotApi(cfg, repo, n) {
  const r = await req(`${github.api(cfg)}/repos/${repo.path}/pulls/${n}/requested_reviewers`, {
    method: 'POST', headers: github.headers(cfg), body: { reviewers: [COPILOT_BOT] },
  });
  // GitHub acepta la petición aunque ignore un revisor que no puede asignar: se comprueba que Copilot quedó en la lista.
  const ok = (r?.requested_reviewers || []).some(u => /copilot/i.test(u.login));
  if (!ok) { const e = new Error('GitHub no añadió a Copilot como revisor.'); e.status = 422; throw e; }
}


// Convierte el formato wiki de Jira a markdown sencillo (el que entiende el visor de la app).
function jiraWikiToMd(t) {
  if (!t) return '';
  const blocks = [];
  t = t.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
    // Jira Cloud envuelve los estilos pegados a texto con llaves: {*}negrita{*}, {_}cursiva{_}.
    .replace(/\{([*_+^~-])\}([^\n]*?)\{\1\}/g, (_, k, x) => (k === '+' || k === '^' || k === '~' ? x : k + x + k))
    .replace(/\{[*_+^~-]\}/g, '')
    .replace(/\{(code|noformat)(?::[^}]*)?\}([\s\S]*?)\{\1\}/g, (_, _k, code) => { blocks.push(code.replace(/^\n|\n$/g, '')); return `\u0000${blocks.length - 1}\u0000`; });
  t = t.split('\n').map(l => l
    .replace(/^\s*(#+)\s+/, (_, s) => '  '.repeat(s.length - 1) + '1. ')
    .replace(/^h([1-6])\.\s+/, (_, n) => '#'.repeat(Number(n)) + ' ')
    .replace(/^bq\.\s+/, '> ')
    .replace(/^\s*([*-]+)\s+(?=\S)/, (_, s) => '  '.repeat(s.length - 1) + '- ')
    .replace(/^\|\|(.*)\|\|$/, (_, c) => '| ' + c.split('||').map(x => `**${x.trim()}**`).join(' | ') + ' |')
  ).join('\n')
    .replace(/\{\{([^}]+)\}\}/g, '`$1`')
    .replace(/(^|[\s(])\*(\S(?:[^*\n]*\S)?)\*(?=[\s).,:;!?]|$)/gm, '$1**$2**')
    .replace(/(^|[\s(])-(\S(?:[^-\n]*\S)?)-(?=[\s).,:;!?]|$)/gm, '$1~~$2~~')
    .replace(/\[([^|\]\n]+)\|(https?:\/\/[^\]\s]+)[^\]]*\]/g, '[$1]($2)')
    .replace(/\[(https?:\/\/[^\]\s|]+)\]/g, '$1')
    .replace(/\[~([^\]]+)\]/g, '@$1')
    // Imágenes y adjuntos: marcador con el nombre en hexadecimal (la app los sustituye por el archivo real).
    .replace(/!([^!\n|]+\.(?:png|jpe?g|gif|bmp|svg|webp))(?:\|[^!]*)?!/gi, (_, n) => `\n[[jira-img:${Buffer.from(n.trim()).toString('hex')}]]\n`)
    .replace(/\[\^([^\]\n]+)\]/g, (_, n) => `[[jira-file:${Buffer.from(n.trim()).toString('hex')}]]`)
    .replace(/\{color(?::[^}]*)?\}/g, '').replace(/\{panel(?::[^}]*)?\}/g, '').replace(/\{quote\}/g, '')
    .split('\n').filter(l => !/^\s*\*{1,4}\s*$/.test(l)).join('\n')
    .replace(/\n{3,}/g, '\n\n');
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => '\n```\n' + blocks[Number(i)] + '\n```\n').trim();
}

const jira = {
  base: cfg => `https://${normHost(cfg.host)}`,
  ver: kind => (kind === 'jira-cloud' ? '3' : '2'),
  headers: (cfg, kind) => (kind === 'jira-cloud' ? { Authorization: 'Basic ' + b64(`${cfg.email}:${cfg.token}`) } : { Authorization: `Bearer ${cfg.token}` }),
  async me(cfg, kind) {
    const u = await req(`${jira.base(cfg)}/rest/api/${jira.ver(kind)}/myself`, { headers: jira.headers(cfg, kind) });
    return { login: u.emailAddress || u.name, name: u.displayName, avatar: u.avatarUrls?.['48x48'] };
  },
  // Se usa la API v2 también en Cloud: devuelve la descripción en formato wiki (texto), más fácil de mostrar que ADF.
  async search(cfg, kind, jql, max = 50) {
    const fields = 'summary,status,issuetype,assignee,priority,updated,parent';
    const q = `jql=${encodeURIComponent(jql)}&fields=${fields}&maxResults=${max}`;
    const H = { headers: jira.headers(cfg, kind) };
    let r;
    if (kind === 'jira-cloud') {
      // Jira Cloud retiró /rest/api/2/search; el nuevo es /rest/api/3/search/jql.
      r = await req(`${jira.base(cfg)}/rest/api/3/search/jql?${q}`, H).catch(e => (e.status === 404 ? req(`${jira.base(cfg)}/rest/api/2/search?${q}`, H) : Promise.reject(e)));
    } else r = await req(`${jira.base(cfg)}/rest/api/2/search?${q}`, H);
    return (r.issues || []).map(i => jira.brief(cfg, i));
  },
  brief(cfg, i) {
    {
      const f = i.fields || {};
      return {
        key: i.key, summary: f.summary, status: f.status?.name, statusColor: f.status?.statusCategory?.colorName, type: f.issuetype?.name,
        subtask: !!f.issuetype?.subtask, assignee: f.assignee?.displayName || null, priority: f.priority?.name, updated: f.updated,
        parent: f.parent ? { key: f.parent.key, summary: f.parent.fields?.summary } : null, url: `${jira.base(cfg)}/browse/${i.key}`,
      };
    }
  },
  // Tableros (API Agile, igual en Cloud y Data Center).
  async boards(cfg, kind, { name, project } = {}) {
    const H = { headers: jira.headers(cfg, kind) }, out = [];
    for (let start = 0; start < 300; start += 50) {
      const q = `maxResults=50&startAt=${start}${name ? `&name=${encodeURIComponent(name)}` : ''}${project ? `&projectKeyOrId=${encodeURIComponent(project)}` : ''}`;
      const r = await req(`${jira.base(cfg)}/rest/agile/1.0/board?${q}`, H);
      for (const b of r.values || []) {
        out.push({ id: b.id, name: b.name, type: b.type, project: b.location?.projectKey || '', projectName: b.location?.projectName || b.location?.displayName || '' });
      }
      if (r.isLast !== false || !(r.values || []).length) break;
    }
    return out;
  },
  async boardIssues(cfg, kind, boardId, jql, max = 50) {
    const fields = 'summary,status,issuetype,assignee,priority,updated,parent';
    const r = await req(`${jira.base(cfg)}/rest/agile/1.0/board/${boardId}/issue?jql=${encodeURIComponent(jql)}&fields=${fields}&maxResults=${max}`, { headers: jira.headers(cfg, kind) });
    return r.issues || [];
  },
  async assignMe(cfg, kind, key) {
    const u = await req(`${jira.base(cfg)}/rest/api/2/myself`, { headers: jira.headers(cfg, kind) });
    const body = kind === 'jira-cloud' ? { accountId: u.accountId } : { name: u.name };
    await req(`${jira.base(cfg)}/rest/api/2/issue/${encodeURIComponent(key)}/assignee`, { method: 'PUT', headers: jira.headers(cfg, kind), body });
    return u.displayName;
  },
  async issue(cfg, kind, key) {
    const fields = 'summary,status,issuetype,assignee,reporter,priority,description,labels,components,fixVersions,parent,created,updated,comment,attachment';
    const i = await req(`${jira.base(cfg)}/rest/api/2/issue/${encodeURIComponent(key)}?fields=${fields}`, { headers: jira.headers(cfg, kind) });
    const f = i.fields || {};
    const comments = (f.comment?.comments || []).slice(-5).map(c => ({ author: c.author?.displayName, date: c.created, body: jiraWikiToMd(c.body || '') }));
    return {
      key: i.key, summary: f.summary, status: f.status?.name, statusColor: f.status?.statusCategory?.colorName,
      type: f.issuetype?.name, assignee: f.assignee?.displayName, reporter: f.reporter?.displayName, priority: f.priority?.name,
      labels: f.labels || [], components: (f.components || []).map(c => c.name), fixVersions: (f.fixVersions || []).map(v => v.name),
      parent: f.parent ? { key: f.parent.key, summary: f.parent.fields?.summary } : null,
      created: f.created, updated: f.updated, description: jiraWikiToMd(typeof f.description === 'string' ? f.description : ''),
      comments, commentCount: f.comment?.total || 0, url: `${jira.base(cfg)}/browse/${i.key}`,
      attachments: (f.attachment || []).map(a => ({
        id: String(a.id), name: a.filename, mime: a.mimeType, size: a.size, created: a.created, author: a.author?.displayName, _content: a.content,
      })),
    };
  },
};

// ---------- API pública ----------
function withSecrets(entry) {
  if (!entry) return null;
  const { tokenEnc, ...rest } = entry;
  return { ...rest, token: dec(tokenEnc) };
}

function publicList(profileId) {
  const all = load()[profileId] || {};
  const out = {};
  for (const [k, v] of Object.entries(all)) {
    const { tokenEnc, ...rest } = v;
    out[k] = { ...rest, connected: !!tokenEnc };
  }
  return out;
}

async function connect(profileId, provider, form) {
  const cfg = {
    host: normHost(form.host), username: (form.username || '').trim(), email: (form.email || '').trim(),
    org: String(form.org || '').trim().replace(/^https?:\/\/dev\.azure\.com\//, '').replace(/\/.*$/, ''), token: (form.token || '').trim(),
  };
  if (!cfg.token) throw new Error('Falta el token.');
  if (['github-enterprise', 'gitlab-self', 'jira-cloud', 'jira-dc'].includes(provider) && !cfg.host) throw new Error('Falta la URL del servidor.');
  if (provider === 'bitbucket' && !cfg.username) throw new Error('Falta el usuario o correo de Atlassian.');
  if (provider === 'jira-cloud' && !cfg.email) throw new Error('Falta el correo de tu cuenta de Atlassian.');
  let user;
  if (provider.startsWith('jira')) user = await jira.me(cfg, provider);
  else if (provider === 'azure') user = cfg.org ? await azure.me(cfg, cfg.org) : { name: 'Token de Azure DevOps', login: '' };
  else user = await ADAPTERS[provider].me(cfg);
  const all = load();
  all[profileId] = all[profileId] || {};
  const { token, ...rest } = cfg;
  all[profileId][provider] = { ...rest, user, tokenEnc: enc(token), via: form.via || 'token', connectedAt: new Date().toISOString() };
  save(all);
  forget(profileId);
  return publicList(profileId)[provider];
}

function disconnect(profileId, provider) {
  const all = load();
  if (all[profileId]) { delete all[profileId][provider]; save(all); }
  forget(profileId);
}

function deleteProfile(profileId) {
  const all = load();
  delete all[profileId];
  save(all);
}

async function meFor(profileId, provider, cfg, repo) {
  if (!cfg?.token) return null;
  const key = `${profileId}:${provider}:${repo?.org || ''}`;
  if (meCache.has(key)) return meCache.get(key);
  const me = provider === 'azure' ? await azure.me(cfg, repo.org) : await ADAPTERS[provider].me(cfg);
  meCache.set(key, me);
  return me;
}

function resolve(profileId, remote) {
  const repo = repoInfo(remote);
  if (!repo) return { repo: null };
  const [provider, entry] = pick(load()[profileId] || {}, repo);
  return { repo, provider, cfg: withSecrets(entry) };
}

async function prList(profileId, remote) {
  const { repo, provider, cfg } = resolve(profileId, remote);
  if (!repo || !provider) return { unsupported: true, host: repo?.host, noRemote: !remote, url: remote?.url };
  const adapter = ADAPTERS[provider];
  const authed = !!cfg?.token;
  if (!authed && (provider === 'azure' || provider.endsWith('-enterprise') || provider.endsWith('-self'))) return { needs: provider, host: repo.host };
  try {
    const me = authed ? await meFor(profileId, provider, cfg, repo) : null;
    const prs = await adapter.list(authed ? cfg : { host: cfg?.host || (provider === 'gitlab-self' || provider === 'github-enterprise' ? repo.host : '') }, repo, me);
    return { provider, host: repo.host, repoPath: repo.path, me, anonymous: !authed, prs };
  } catch (e) {
    if (!authed && [401, 403, 404].includes(e.status)) return { needs: provider, host: repo.host, error: e.message };
    if (authed && [401, 403, 404].includes(e.status)) return { noAccess: true, provider, host: repo.host, repoPath: repo.path, account: cfg.user?.login || '', via: cfg.via, error: accessHint(provider, repo, cfg, e) };
    throw e;
  }
}

// Explica un 401/403/404 con token: casi siempre es que el token no tiene acceso a ese repositorio.
function accessHint(provider, repo, cfg, e) {
  const who = cfg.user?.login ? ` con la cuenta ${cfg.user.login}` : '';
  let tip = '';
  if (provider.startsWith('github')) {
    tip = 'Si es un token fine-grained, en "Resource owner" elige la organización del repositorio y dale acceso a ese repo con permisos '
      + 'Pull requests y Contents (lectura). Si es clásico, necesita "repo" y, si la organización usa SSO, pulsa "Configure SSO" → Authorize en la página del token. '
      + 'También puedes reconectar usando la sesión de GitHub CLI (gh).';
  } else if (provider === 'bitbucket') tip = 'Revisa que el API token tenga permisos de lectura de repositorios y pull requests en ese workspace.';
  else if (provider.startsWith('gitlab')) tip = 'El token necesita el permiso read_api (o api) y ser miembro del proyecto.';
  else if (provider === 'azure') tip = 'El PAT necesita el permiso Code (Read) en esa organización.';
  return `${e.status === 401 ? 'Token rechazado' : 'Sin acceso'} a ${repo.path}${who} (${e.message}). ${tip}`;
}

async function prDetail(profileId, remote, number) {
  const { repo, provider, cfg } = resolve(profileId, remote);
  if (!provider) throw new Error('Este remoto no tiene una integración compatible.');
  const me = cfg?.token ? await meFor(profileId, provider, cfg, repo) : null;
  try {
    return { provider, ...(await ADAPTERS[provider].detail(cfg || {}, repo, number, me)) };
  } catch (e) {
    if (cfg?.token && [401, 403, 404].includes(e.status)) throw new Error(accessHint(provider, repo, cfg, e));
    throw e;
  }
}

async function prCreate(profileId, remote, args) {
  const { repo, provider, cfg } = resolve(profileId, remote);
  if (!provider || !cfg?.token) return null; // sin integración: se usa gh o el navegador
  return CREATE[provider](cfg, repo, args);
}

// null si el perfil no tiene integración para ese remoto (main puede intentarlo con gh).
async function prMeta(profileId, remote) {
  const { repo, provider, cfg } = resolve(profileId, remote);
  if (!provider) return { provider: null, fields: {}, users: [], labels: [] };
  if (!cfg?.token) return null;
  const me = await meFor(profileId, provider, cfg, repo).catch(() => null);
  return { provider, me: me?.login || null, ...(await META[provider](cfg, repo)) };
}

const issueCache = new Map();
async function jiraIssues(profileId, keys) {
  const all = load()[profileId] || {};
  const kind = all['jira-cloud'] ? 'jira-cloud' : all['jira-dc'] ? 'jira-dc' : null;
  if (!kind) return { connected: false, issues: [] };
  const cfg = withSecrets(all[kind]);
  const issues = await Promise.all([...new Set(keys)].slice(0, 10).map(async key => {
    const ck = `${profileId}:${key}`, hit = issueCache.get(ck);
    if (hit && Date.now() - hit.at < 5 * 60e3) return hit.v;
    const v = await jira.issue(cfg, kind, key).catch(e => (e.status === 404 ? null : { key, error: e.message }));
    issueCache.set(ck, { v, at: Date.now() });
    return v;
  }));
  for (const v of issues) for (const a of v?.attachments || []) if (a._content) attUrls.set(`${profileId}:${a.id}`, { url: a._content, mime: a.mime, size: a.size, kind });
  return { connected: true, issues: issues.filter(Boolean).map(v => (v.attachments ? { ...v, attachments: v.attachments.map(({ _content, ...a }) => a) } : v)) };
}

function jiraCfg(profileId) {
  const all = load()[profileId] || {};
  const kind = all['jira-cloud'] ? 'jira-cloud' : all['jira-dc'] ? 'jira-dc' : null;
  return kind ? { kind, cfg: withSecrets(all[kind]) } : null;
}

// Tareas de Jira para la barra lateral. mode: 'unassigned' | 'mine'. projects: claves de proyecto (PEGA, AMP…).
async function jiraSearch(profileId, { mode = 'unassigned', board, sprintOnly = false, projects = [], max = 50 } = {}) {
  const j = jiraCfg(profileId);
  if (!j) return { connected: false, issues: [] };
  const id = Number(board);
  if (!Number.isInteger(id) || id <= 0) return { connected: true, needsBoard: true, issues: [] };
  const who = mode === 'mine' ? 'assignee = currentUser() AND ' : mode === 'all' ? '' : 'assignee is EMPTY AND ';
  const keys = [...new Set((projects || []).map(x => String(x).toUpperCase()).filter(x => /^[A-Z][A-Z0-9_]{0,19}$/.test(x)))];
  const jql = `${keys.length ? `project in (${keys.join(',')}) AND ` : ''}${who}statusCategory != Done${sprintOnly ? ' AND sprint in openSprints()' : ''} ORDER BY priority DESC, updated DESC`;
  try {
    const issues = await jira.boardIssues(j.cfg, j.kind, id, jql, mode === 'all' ? 100 : Math.min(100, max));
    return { connected: true, jql, issues: issues.map(i => jira.brief(j.cfg, i)) };
  } catch (e) {
    if (e.status === 404) throw new Error('No se encontró el tablero o no tienes acceso. Elige otro con el engranaje de la sección Jira.');
    if (sprintOnly && e.status === 400) throw new Error('Este tablero no usa sprints: desmarca "Solo el sprint activo".');
    throw e;
  }
}

async function jiraBoards(profileId, { name, projects = [] } = {}) {
  const j = jiraCfg(profileId);
  if (!j) throw new Error('Jira no está conectado en este perfil.');
  const q = String(name || '').trim();
  const keys = projects.filter(x => /^[A-Z][A-Z0-9_]{0,19}$/.test(x)).slice(0, 4);
  let list;
  if (q) list = await jira.boards(j.cfg, j.kind, { name: q });
  else if (keys.length) list = (await Promise.all(keys.map(k => jira.boards(j.cfg, j.kind, { project: k }).catch(() => [])))).flat();
  if (!list?.length && !q) list = await jira.boards(j.cfg, j.kind, {});
  const seen = new Set();
  return list.filter(b => !seen.has(b.id) && seen.add(b.id));
}

async function jiraAssignMe(profileId, key) {
  const j = jiraCfg(profileId);
  if (!j) throw new Error('Jira no está conectado en este perfil.');
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) throw new Error('Clave de Jira no válida.');
  const who = await jira.assignMe(j.cfg, j.kind, key);
  for (const k of [...issueCache.keys()]) if (k.endsWith(`:${key}`)) issueCache.delete(k);
  return who;
}

// Descarga un adjunto ya listado por jiraIssues (solo esos: no se aceptan URL del renderer). Devuelve un data: URL.
const attUrls = new Map(), attCache = new Map();
async function jiraAttachment(profileId, id) {
  const ck = `${profileId}:${id}`, a = attUrls.get(ck);
  if (!a) throw new Error('Adjunto desconocido.');
  if (a.size > 15 * 1024 * 1024) throw new Error('El adjunto es demasiado grande para mostrarlo.');
  if (attCache.has(ck)) return attCache.get(ck);
  const all = load()[profileId] || {};
  const cfg = withSecrets(all[a.kind]);
  if (!cfg?.token) throw new Error('Jira no está conectado en este perfil.');
  const res = await fetch(a.url, { headers: { 'User-Agent': 'git-arbol', ...jira.headers(cfg, a.kind) }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Jira respondió ${res.status} al descargar el adjunto.`);
  const buf = Buffer.from(await res.arrayBuffer());
  const mime = (res.headers.get('content-type') || a.mime || 'application/octet-stream').split(';')[0].trim();
  const url = `data:${mime};base64,${buf.toString('base64')}`;
  if (attCache.size > 40) attCache.delete(attCache.keys().next().value);
  attCache.set(ck, url);
  return url;
}


// ---------- GitHub Actions: workflows, ejecuciones y lanzarlos (workflow_dispatch) ----------
function ghaCtx(profileId, remote) {
  const { repo, provider, cfg } = resolve(profileId, remote);
  if (!repo || !provider || !provider.startsWith('github')) return { unsupported: true, provider, host: repo?.host };
  if (!cfg?.token) return { needs: provider, host: repo.host };
  return { repo, provider, cfg, base: `${github.api(cfg)}/repos/${repo.path}/actions`, H: github.headers(cfg) };
}
const ghaRun = r => ({
  id: r.id, workflowId: r.workflow_id, name: r.name, title: r.display_title || r.head_commit?.message?.split('\n')[0] || '',
  number: r.run_number, attempt: r.run_attempt, branch: r.head_branch, sha: r.head_sha, event: r.event,
  status: r.status, conclusion: r.conclusion, created: r.created_at, updated: r.updated_at, url: r.html_url,
  actor: r.triggering_actor?.login || r.actor?.login || '',
});
async function ghActions(profileId, remote, { branch } = {}) {
  const c = ghaCtx(profileId, remote);
  if (!c.repo) return c;
  try {
    const q = `per_page=25${branch ? `&branch=${encodeURIComponent(branch)}` : ''}`;
    const [wf, runs] = await Promise.all([
      req(`${c.base}/workflows?per_page=100`, { headers: c.H }),
      req(`${c.base}/runs?${q}`, { headers: c.H }),
    ]);
    return {
      provider: c.provider, repoPath: c.repo.path, web: `https://${c.repo.host}/${c.repo.path}/actions`,
      workflows: (wf.workflows || []).map(w => ({ id: w.id, name: w.name, path: w.path, state: w.state, url: w.html_url })),
      runs: (runs.workflow_runs || []).map(ghaRun),
    };
  } catch (e) {
    if ([401, 403, 404].includes(e.status)) return { noAccess: true, provider: c.provider, error: accessHint(c.provider, c.repo, c.cfg, e) + ' Para ver Actions, el token necesita permiso de lectura de Actions.' };
    throw e;
  }
}
async function ghActionsDo(profileId, remote, a = {}) {
  const c = ghaCtx(profileId, remote);
  if (c.unsupported) throw new Error('GitHub Actions solo está disponible para repositorios de GitHub.');
  if (c.needs) throw new Error('Conecta GitHub en las integraciones del perfil para usar Actions.');
  const id = v => { if (!/^\d+$/.test(String(v))) throw new Error('Identificador no válido.'); return String(v); };
  const post = (url, body) => req(url, { method: 'POST', headers: c.H, body: body || {} });
  try {
    switch (a.op) {
      case 'dispatch': {
        if (!/^[\w./-]{1,250}$/.test(a.ref || '')) throw new Error('Rama no válida.');
        const inputs = {};
        for (const [k, v] of Object.entries(a.inputs || {})) if (/^[\w-]{1,100}$/.test(k)) inputs[k] = typeof v === 'boolean' ? String(v) : String(v ?? '');
        await post(`${c.base}/workflows/${id(a.workflowId)}/dispatches`, { ref: a.ref, inputs });
        return { ok: true };
      }
      case 'rerun': await post(`${c.base}/runs/${id(a.runId)}/rerun`); return { ok: true };
      case 'rerunFailed': await post(`${c.base}/runs/${id(a.runId)}/rerun-failed-jobs`); return { ok: true };
      case 'cancel': await post(`${c.base}/runs/${id(a.runId)}/cancel`); return { ok: true };
      case 'run': {
        const [r, j] = await Promise.all([
          req(`${c.base}/runs/${id(a.runId)}`, { headers: c.H }),
          req(`${c.base}/runs/${id(a.runId)}/jobs?per_page=100`, { headers: c.H }),
        ]);
        return {
          run: ghaRun(r),
          jobs: (j.jobs || []).map(x => ({
            id: x.id, name: x.name, status: x.status, conclusion: x.conclusion, url: x.html_url, started: x.started_at, completed: x.completed_at,
            steps: (x.steps || []).map(s => ({ name: s.name, status: s.status, conclusion: s.conclusion, number: s.number })),
          })),
        };
      }
      default: throw new Error('Operación desconocida.');
    }
  } catch (e) {
    if (e.status === 403 || e.status === 404) throw new Error(`GitHub no permite esta acción con tu cuenta (${e.status}). Para ejecutar, reejecutar o cancelar workflows el token necesita permiso de escritura en Actions (o el scope "workflow").`);
    if (e.status === 422) throw new Error(`GitHub rechazó la petición: ${e.message}`);
    throw e;
  }
}

function githubToken(profileId) {
  return withSecrets((load()[profileId] || {}).github)?.token || '';
}

async function prReview(profileId, remote, number, args) {
  const { repo, provider, cfg } = resolve(profileId, remote);
  if (!provider || !cfg?.token) throw new Error(`Conecta ${provider || 'el proveedor'} en las integraciones del perfil para revisar.`);
  const me = await meFor(profileId, provider, cfg, repo).catch(() => null);
  try {
    await REVIEW[provider](cfg, repo, number, args, me);
  } catch (e) {
    if (e.status === 422 && /own pull request/i.test(e.message)) throw new Error('GitHub no permite aprobar ni pedir cambios en tu propio pull request. Puedes dejar un comentario.');
    if ([401, 403, 404].includes(e.status)) throw new Error(accessHint(provider, repo, cfg, e) + ' Para revisar, el token necesita permiso de escritura en Pull requests.');
    throw e;
  }
}

// Devuelve { ok } si se pidió por API, o { fallback: {repoArg} } para que main lo intente con gh.
async function prRequestCopilot(profileId, remote, number) {
  const { repo, provider, cfg } = resolve(profileId, remote);
  if (!provider?.startsWith('github')) throw new Error('La revisión de Copilot solo existe en GitHub.');
  const repoArg = repo.host === 'github.com' ? repo.path : `${repo.host}/${repo.path}`;
  if (!cfg?.token) return { fallback: { repoArg } };
  try { await requestCopilotApi(cfg, repo, number); return { ok: true }; } catch (e) { return { fallback: { repoArg }, error: e.message }; }
}

module.exports = { ghActions, ghActionsDo, _CREATE: CREATE, jiraAttachment, jiraSearch, jiraBoards, jiraAssignMe, _COMMENTS: COMMENTS, _jiraWikiToMd: jiraWikiToMd, githubToken, init, publicList, connect, disconnect, deleteProfile, prList, prDetail, prComments, prCreate, prMeta, prReview, prRequestCopilot, jiraIssues };
