const { contextBridge, ipcRenderer } = require('electron');

// Identidad (nombre/correo de autor) del perfil activo: viaja con cada acción git.
let identity = null;

contextBridge.exposeInMainWorld('api', {
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (s) => ipcRenderer.invoke('state:save', s),
  pickRepo: () => ipcRenderer.invoke('repo:pick'),
  initInfo: (dir) => ipcRenderer.invoke('repo:initInfo', dir),
  initRepo: (dir, opts) => ipcRenderer.invoke('repo:init', dir, { ...opts, identity }),
  ghAccounts: () => ipcRenderer.invoke('repo:ghAccounts'),
  publishRepo: (dir, opts) => ipcRenderer.invoke('repo:publish', dir, opts),
  pickDir: (title) => ipcRenderer.invoke('repo:pickDir', title),
  snapshot: (dir, limit) => ipcRenderer.invoke('repo:snapshot', dir, limit),
  action: (dir, name, args) => ipcRenderer.invoke('repo:action', dir, name, args, identity),
  aiModels: (cfg) => ipcRenderer.invoke('ai:models', cfg),
  copilotStatus: (cfg, install) => ipcRenderer.invoke('ai:copilotStatus', cfg, install),
  setIdentity: (id) => { identity = id && (id.name || id.email) ? { name: id.name || '', email: id.email || '' } : null; return ipcRenderer.invoke('profile:identity', identity); },
  avatarUrl: (email) => ipcRenderer.invoke('profile:avatar', email),
  globalIdentity: () => ipcRenderer.invoke('git:globalIdentity'),
  integList: (pid) => ipcRenderer.invoke('integ:list', pid),
  integConnect: (pid, provider, form) => ipcRenderer.invoke('integ:connect', pid, provider, form),
  integDisconnect: (pid, provider) => ipcRenderer.invoke('integ:disconnect', pid, provider),
  integDeleteProfile: (pid) => ipcRenderer.invoke('integ:deleteProfile', pid),
  prList: (pid, dir) => ipcRenderer.invoke('pr:list', pid, dir),
  prDetail: (pid, dir, n) => ipcRenderer.invoke('pr:detail', pid, dir, n),
  prComments: (pid, dir, n) => ipcRenderer.invoke('pr:comments', pid, dir, n),
  prMeta: (pid, dir, toRemote) => ipcRenderer.invoke('pr:meta', pid, dir, toRemote),
  prReview: (pid, dir, n, args) => ipcRenderer.invoke('pr:review', pid, dir, n, args),
  prCopilot: (pid, dir, n) => ipcRenderer.invoke('pr:copilot', pid, dir, n),
  jiraIssues: (pid, keys) => ipcRenderer.invoke('jira:issues', pid, keys),
  jiraAttachment: (pid, id) => ipcRenderer.invoke('jira:attachment', pid, id),
  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  argv: () => ipcRenderer.invoke('app:argv'),
  onFocus: (cb) => ipcRenderer.on('window:focus', cb),
});
