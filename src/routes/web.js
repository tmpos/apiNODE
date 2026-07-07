import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import { auth, backups, databaseBridge, functions, licenses, logs, metrics, migrations, projects, records, schema, sql, storage, transfer, webhooks } from '../services/index.js';
import { config } from '../config.js';

const upload = multer({ storage: multer.memoryStorage() });
export const webRouter = express.Router();

function e(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function attrs(obj) {
  return Object.entries(obj)
    .filter(([, value]) => value !== false && value !== null && value !== undefined)
    .map(([key, value]) => value === true ? key : `${key}="${e(value)}"`)
    .join(' ');
}

function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').filter(Boolean).map((part) => {
    const index = part.indexOf('=');
    if (index === -1) return [part.trim(), ''];
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1))];
  }));
}

function sessionCookie(token, expires = null) {
  const parts = [`tmpbase_session=${encodeURIComponent(token || '')}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (config.env === 'production' && config.appUrl.startsWith('https://')) parts.push('Secure');
  if (expires) parts.push(`Expires=${new Date(expires).toUTCString()}`);
  if (!token) parts.push('Max-Age=0');
  return parts.join('; ');
}

function injectCsrf(html, csrf) {
  if (!csrf || typeof html !== 'string' || !html.includes('<form')) return html;
  const hidden = `<input type="hidden" name="_csrf" value="${e(csrf)}">`;
  return html.replace(/<form\b([^>]*)>/gi, (match, attrsText) => {
    if (!/\bmethod=["']?post["']?/i.test(attrsText)) return match;
    return `${match}${hidden}`;
  });
}

function layout(title, body) {
  return `<!doctype html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${e(title)} | TMPBase</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <script>tailwind.config={darkMode:'class',theme:{extend:{colors:{ink:'#090d12',panel:'#111820',line:'#22303d',brand:'#2dd4bf'}}}}</script>
  <link rel="stylesheet" href="/assets/css/app.css">
  <link rel="stylesheet" href="/assets/css/node-dashboard.css">
</head>
<body class="min-h-screen bg-ink text-slate-200 antialiased">
<div class="min-h-screen lg:flex">
  <aside id="sidebar" class="fixed inset-y-0 left-0 z-40 hidden w-64 border-r border-line bg-[#0c1218] lg:block">
    <div class="flex h-16 items-center gap-3 border-b border-line px-6">
      <span class="grid h-9 w-9 place-items-center rounded-xl bg-brand font-black text-ink">T</span>
      <div><strong class="block text-white">TMPBase</strong><span class="text-xs text-slate-500">Node + Supabase port</span></div>
    </div>
    <nav class="space-y-1 p-4 text-sm">
      <a href="/dashboard" class="nav-link">Dashboard</a>
      <a href="/dashboard#projects" class="nav-link">Projects</a>
      <a href="/dashboard#activity" class="nav-link">Activity</a>
      <div class="px-3 pb-2 pt-6 text-xs font-semibold uppercase tracking-widest text-slate-600">Workspace</div>
      <a href="/api-docs" class="nav-link">API Docs</a>
      <a href="/backups" class="nav-link">Backups</a>
      <a href="/storage" class="nav-link">Storage</a>
      <a href="/licenses" class="nav-link">Licenses</a>
    </nav>
    <div class="absolute inset-x-4 bottom-4 rounded-xl border border-line bg-panel p-3 text-xs text-slate-400">
      <span>Signed in as</span>
      <strong class="mt-1 block truncate text-slate-200">${e(globalThis.__tmpbaseCurrentUser?.email || config.dashboardEmail)}</strong>
      <form method="post" action="/logout" class="mt-2"><button class="text-rose-300 hover:text-rose-200">Sign out</button></form>
      <div class="mt-3 border-t border-line pt-3">Node API <strong class="mt-1 block truncate text-slate-200">${e(config.appUrl)}</strong></div>
    </div>
  </aside>
  <main class="min-w-0 flex-1 lg:ml-64">
    <header class="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-line bg-ink/90 px-4 backdrop-blur md:px-8">
      <button class="rounded-lg border border-line p-2 lg:hidden" data-sidebar-toggle>Menu</button>
      <div><h1 class="font-semibold text-white">${e(title)}</h1></div>
      <button data-dialog-open="#new-project-dialog" class="btn-primary">New project</button>
    </header>
    <div class="mx-auto max-w-[1600px] p-4 md:p-8">${body}</div>
  </main>
</div>
${newProjectDialog()}
<script src="/assets/js/app.js"></script>
<script src="/assets/js/node-dashboard.js"></script>
</body>
</html>`;
}

function loginPage(error = '') {
  return `<!doctype html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Login | TMPBase</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link rel="stylesheet" href="/assets/css/node-dashboard.css">
</head>
<body class="grid min-h-screen place-items-center bg-ink p-6 text-slate-200">
  <main class="w-full max-w-sm rounded-xl border border-line bg-panel p-6">
    <div class="mb-6 flex items-center gap-3">
      <span class="grid h-10 w-10 place-items-center rounded-xl bg-brand font-black text-ink">T</span>
      <div><h1 class="font-semibold text-white">TMPBase</h1><p class="text-xs text-slate-500">Node dashboard</p></div>
    </div>
    ${error ? `<div class="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">${e(error)}</div>` : ''}
    <form method="post" action="/login" class="space-y-4">
      <label><span class="label">Email</span><input class="input" name="email" type="email" value="${e(config.dashboardEmail)}" required></label>
      <label><span class="label">Password</span><input class="input" name="password" type="password" required></label>
      <button class="btn-primary w-full">Sign in</button>
    </form>
    <p class="mt-4 text-xs text-slate-500">Default local admin: ${e(config.dashboardEmail)} / configured in .env.</p>
  </main>
</body>
</html>`;
}

function newProjectDialog() {
  return `<dialog id="new-project-dialog" class="w-full max-w-lg rounded-2xl border border-line bg-panel p-0 text-slate-200">
  <form method="post" action="/projects" class="p-6">
    <div class="mb-6 flex justify-between"><div><h2 class="text-lg font-semibold text-white">New project</h2><p class="text-sm text-slate-500">Creates an isolated SQLite database.</p></div><button type="button" data-dialog-close class="text-slate-500">Close</button></div>
    <div class="space-y-4">
      <label><span class="label">Name</span><input class="input" name="name" required maxlength="100"></label>
      <label><span class="label">Slug (optional)</span><input class="input" name="slug" pattern="[A-Za-z0-9_-]+"></label>
      <label><span class="label">Description</span><textarea class="input" name="description" rows="3"></textarea></label>
    </div>
    <button class="btn-primary mt-6 w-full">Create project</button>
  </form>
</dialog>`;
}

function redirectBack(res, fallback = '/dashboard') {
  res.redirect(res.req.get('referer') || fallback);
}

function asyncRoute(fn) {
  return (req, res) => Promise.resolve(fn(req, res)).catch((error) => {
    res.status(error.status || 400).send(layout('Error', `<div class="card border-rose-500/30 p-6"><h2 class="text-xl font-bold text-rose-300">No se pudo cargar el dashboard</h2><p class="mt-2 text-sm text-rose-300">${e(error.message)}</p><p class="mt-3 text-sm text-slate-400">El port Node ahora usa SQLite igual que el PHP. Si acabas de actualizar, ejecuta <span class="font-mono text-slate-200">npm install</span> para instalar <span class="font-mono text-slate-200">better-sqlite3</span> y reinicia <span class="font-mono text-slate-200">npm run dev</span>.</p></div>`));
  });
}

webRouter.use(async (req, res, next) => {
  const originalSend = res.send.bind(res);
  res.send = (body) => originalSend(injectCsrf(body, res.locals.csrf));
  next();
});

webRouter.get('/login', (req, res) => res.send(loginPage()));
webRouter.post('/login', asyncRoute(async (req, res) => {
  const session = await auth.login(req.body.email, req.body.password, { ip: req.ip, userAgent: req.get('user-agent') });
  res.setHeader('Set-Cookie', sessionCookie(session.token, session.expires));
  res.redirect('/dashboard');
}));

webRouter.use((req, res, next) => {
  Promise.resolve(auth.session(parseCookies(req).tmpbase_session)).then((session) => {
    if (!session) {
      if (req.method === 'GET') return res.redirect('/login');
      return res.status(401).send(loginPage('Session expired. Sign in again.'));
    }
    req.dashboardSession = session;
    res.locals.csrf = session.csrf;
    globalThis.__tmpbaseCurrentUser = session.user;
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      const token = req.body?._csrf || req.get('x-csrf-token');
      if (token !== session.csrf) return res.status(403).send(loginPage('Invalid CSRF token. Sign in again.'));
    }
    return next();
  }).catch(next);
});

webRouter.get('/', (req, res) => res.redirect('/dashboard'));
webRouter.get('/install', (req, res) => res.redirect('/dashboard'));
webRouter.post('/install', (req, res) => res.redirect('/dashboard'));
webRouter.post('/logout', asyncRoute(async (req, res) => {
  await auth.logout(parseCookies(req).tmpbase_session);
  res.setHeader('Set-Cookie', sessionCookie(null));
  res.redirect('/login');
}));

webRouter.get('/dashboard', asyncRoute(async (req, res) => {
  const allProjects = await projects.all();
  let tableCount = 0;
  let recordCount = 0;
  for (const project of allProjects) {
    for (const table of await schema.tables(project)) {
      tableCount += 1;
      recordCount += Number(table.count || 0);
    }
  }
  const recentLogs = await logs.recent(null, 12);
  const cards = [
    ['Projects', allProjects.length, 'Active workspaces'],
    ['Tables', tableCount, 'User-defined tables'],
    ['Records', recordCount, 'Across all projects']
  ].map(([label, value, hint]) => `<article class="card p-5"><p class="text-sm text-slate-500">${label}</p><strong class="mt-2 block text-3xl text-white">${Number(value).toLocaleString()}</strong><p class="mt-1 text-xs text-slate-600">${hint}</p></article>`).join('');
  const projectRows = allProjects.length ? allProjects.map((project) => `
    <a href="/projects/${e(project.uid)}" class="flex items-center justify-between border-b border-line/70 p-5 transition hover:bg-white/[.02]">
      <div><strong class="text-white">${e(project.name)}</strong><p class="mt-1 text-xs text-slate-500">${e(project.description || project.slug)}</p></div>
      <span class="rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300">${e(project.status)}</span>
    </a>`).join('') : '<div class="p-12 text-center text-sm text-slate-500">No projects yet. Create the first workspace.</div>';
  const activity = recentLogs.length ? recentLogs.map((log) => `<div class="p-4"><p class="text-sm text-slate-300">${e(log.action)}</p><p class="mt-1 truncate text-xs text-slate-600">${e((log.table_name || 'system') + ' | ' + log.created_at)}</p></div>`).join('') : '<p class="p-8 text-center text-sm text-slate-600">No activity recorded.</p>';
  res.send(layout('Dashboard', `
    <section class="grid gap-4 md:grid-cols-3">${cards}</section>
    <section class="mt-8 grid gap-6 xl:grid-cols-[1.5fr_1fr]">
      <div id="projects" class="card overflow-hidden">
        <div class="flex items-center justify-between border-b border-line p-5"><div><h2 class="font-semibold text-white">Projects</h2><p class="mt-1 text-sm text-slate-500">Independent SQLite databases and API keys.</p></div><button data-dialog-open="#new-project-dialog" class="btn-primary">Create</button></div>
        ${projectRows}
      </div>
      <div id="activity" class="card"><div class="border-b border-line p-5"><h2 class="font-semibold text-white">Recent activity</h2></div><div class="divide-y divide-line/70">${activity}</div></div>
    </section>`));
}));

webRouter.post('/projects', asyncRoute(async (req, res) => {
  const project = await projects.create(req.body);
  await licenses.create(project.uid, {
    system_name: req.body.system_name || project.name,
    tipo: 'trial',
    expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' '),
    max_uses: 1,
    nombre: req.body.nombre || req.body.name || '',
    project_url: `${config.appUrl}/api/${project.uid}`,
    public_key: project.public_key,
    secret_key: project.secret_key
  });
  res.redirect(`/projects/${project.uid}`);
}));

webRouter.get('/projects/:uid', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  const tab = req.query.tab || 'tables';
  const tables = await schema.tables(project);
  const body = await projectBody(project, tab, tables);
  res.send(layout(project.name, body));
}));

async function projectBody(project, tab, tables) {
  const tabMap = { tables: 'Tables', settings: 'API keys', backups: 'Backups', storage: 'Storage', webhooks: 'Webhooks', licenses: 'Licenses', logs: 'Logs', metrics: 'Metrics', realtime: 'Realtime', sql: 'SQL', migrations: 'Migrations', functions: 'Functions', database: 'Database Bridge' };
  const tabs = Object.entries(tabMap).map(([key, label]) => `<a class="tab ${tab === key ? 'active' : ''}" href="?tab=${key}">${label}</a>`).join('');
  let content = '';
  if (tab === 'settings') content = projectSettings(project);
  else if (tab === 'backups') content = await projectBackups(project);
  else if (tab === 'storage') content = await projectStorage(project);
  else if (tab === 'webhooks') content = await projectWebhooks(project);
  else if (tab === 'licenses') content = await projectLicenses(project);
  else if (tab === 'logs') content = await projectLogs(project);
  else if (tab === 'metrics') content = await projectMetrics(project);
  else if (tab === 'realtime') content = projectRealtime(project);
  else if (tab === 'sql') content = projectSql(project);
  else if (tab === 'migrations') content = await projectMigrations(project);
  else if (tab === 'functions') content = await projectFunctions(project);
  else if (tab === 'database') content = await projectDatabase(project);
  else content = projectTables(project, tables);
  return `<div class="mb-6 flex flex-wrap items-center justify-between gap-4">
    <div><a href="/dashboard" class="text-sm text-slate-500 hover:text-brand">&lt;- Projects</a><h2 class="mt-2 text-2xl font-bold text-white">${e(project.name)}</h2><p class="mt-1 text-sm text-slate-500">${e(project.description || 'No description')}</p></div>
    <div class="flex items-center gap-2"><button data-dialog-open="#new-table-dialog" class="btn-primary">New table</button><form method="post" action="/projects/${e(project.uid)}/delete" data-confirm="Permanently delete this project?"><button class="btn-danger">Delete project</button></form></div>
  </div>
  <nav class="mb-6 flex gap-6 overflow-x-auto border-b border-line">${tabs}</nav>
  ${content}
  ${newTableDialog(project)}`;
}

function projectTables(project, tables) {
  const rows = tables.length ? tables.map((table) => `<tr data-table-name="${e(table.name)}"><td><a class="font-semibold text-brand" href="/projects/${e(project.uid)}/tables/${e(table.name)}">${e(table.name)}</a></td><td>${Number(table.count).toLocaleString()}</td><td class="font-mono text-xs">/api/${e(project.uid)}/${e(table.name)}</td><td><a class="btn-secondary" href="/projects/${e(project.uid)}/tables/${e(table.name)}">Open</a></td></tr>`).join('') : '<tr><td colspan="4" class="py-12 text-center">No user tables yet.</td></tr>';
  return `${tables.length ? `<div class="mb-3 flex flex-wrap items-center justify-between gap-2"><input id="table-filter" data-table-filter="#tables-list" class="input max-w-md" type="text" placeholder="Filter tables..." autocomplete="off"><form method="post" action="/projects/${e(project.uid)}/tables/delete-all" data-confirm="Delete every table in this project? This does not delete the project, API keys, backups or licenses."><button class="btn-danger">Delete all tables</button></form></div>` : ''}
  <div class="table-wrap"><table class="data-table" id="tables-list"><thead><tr><th>Table</th><th>Records</th><th>Endpoint</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function projectSettings(project) {
  const apiUrl = `${config.appUrl}/api/${project.uid}`;
  return `<div class="card max-w-3xl p-6">
    <h3 class="font-semibold text-white">Project API keys</h3><p class="mt-1 text-sm text-slate-500">Public keys can read private tables. Secret keys can write and perform destructive actions.</p>
    <label class="mt-5 block"><span class="label">Project API URL</span><div class="flex gap-2"><input class="input font-mono text-xs" readonly value="${e(apiUrl)}"><button type="button" data-copy="${e(apiUrl)}" class="btn-secondary">Copy</button></div></label>
    ${['public_key', 'secret_key'].map((field) => `<label class="mt-5 block"><span class="label">${field === 'public_key' ? 'Public key' : 'Secret key'}</span><div class="flex gap-2"><input id="${field}" class="input font-mono text-xs" type="password" readonly value="${e(project[field])}"><button type="button" data-secret-toggle="#${field}" class="btn-secondary">Show</button><button type="button" data-copy="${e(project[field])}" class="btn-secondary">Copy</button></div></label>`).join('')}
    <form class="mt-6" method="post" action="/projects/${e(project.uid)}/keys" data-confirm="Existing integrations will stop working. Regenerate both API keys?"><button class="btn-danger">Regenerate keys</button></form>
  </div>`;
}

async function projectBackups(project) {
  const items = await backups.all(project.uid);
  const rows = items.map((backup) => `<tr><td>${e(backup.created_at)}</td><td>${Number(backup.size / 1024).toFixed(1)} KB</td><td class="font-mono text-xs">${e(backup.uid)}</td><td class="flex gap-2"><a class="btn-secondary" href="/api/${e(project.uid)}/backups/${e(backup.uid)}/download">Download</a><form method="post" action="/projects/${e(project.uid)}/backups/${e(backup.uid)}/delete" data-confirm="Delete this backup?"><button class="btn-danger">Delete</button></form></td></tr>`).join('');
  return `<div class="mb-4 flex justify-end"><form method="post" action="/projects/${e(project.uid)}/backups"><button class="btn-primary">Create backup</button></form></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Created</th><th>Size</th><th>UID</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function projectStorage(project) {
  const files = await storage.all(project);
  const rows = files.map((file) => `<tr><td>${e(file.original_name)}</td><td>${e(file.mime_type)}</td><td>${Number(file.size / 1024).toFixed(1)} KB</td><td class="flex gap-2"><button data-copy="${e(file.url)}" class="btn-secondary">Copy URL</button><form method="post" action="/projects/${e(project.uid)}/storage/${e(file.uid)}/delete" data-confirm="Delete this file?"><button class="btn-danger">Delete</button></form></td></tr>`).join('');
  return `<form class="card mb-5 flex flex-wrap items-end gap-3 p-5" method="post" enctype="multipart/form-data" action="/projects/${e(project.uid)}/storage"><label class="min-w-64 flex-1"><span class="label">Upload file</span><input class="input" type="file" name="file" required></label><button class="btn-primary">Upload</button></form><div class="table-wrap"><table class="data-table"><thead><tr><th>Name</th><th>Type</th><th>Size</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function projectWebhooks(project) {
  const hooks = await webhooks.all(project.uid);
  const rows = hooks.map((hook) => `<tr><td>${e(hook.event)}</td><td>${e(hook.url)}</td><td>${hook.is_active ? 'Active' : 'Disabled'}</td></tr>`).join('');
  return `<form class="card mb-5 grid gap-4 p-5 md:grid-cols-[1fr_2fr_auto]" method="post" action="/projects/${e(project.uid)}/webhooks"><label><span class="label">Event</span><select class="input" name="event">${['record.created','record.updated','record.deleted','table.created','table.updated','table.truncated','table.deleted'].map((event) => `<option>${event}</option>`).join('')}</select></label><label><span class="label">URL</span><input class="input" type="url" name="url" required placeholder="https://example.com/webhook"></label><button class="btn-primary self-end">Add webhook</button></form><div class="table-wrap"><table class="data-table"><thead><tr><th>Event</th><th>URL</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function projectLicenses(project) {
  const items = await licenses.all(project.uid);
  const statusForm = (lic, status, label, danger = false) => `<form method="post" action="/projects/${e(project.uid)}/licenses/${e(lic.uid)}/status" ${danger ? `data-confirm="${e(label)} this license?"` : ''}><input type="hidden" name="status" value="${e(status)}"><button class="${danger ? 'btn-danger' : 'btn-secondary'} text-xs">${e(label)}</button></form>`;
  const rows = items.map((lic) => {
    const devices = Array.isArray(lic.dispositivos) ? lic.dispositivos : [];
    const blocked = Array.isArray(lic.equipos_no_autorizados) ? lic.equipos_no_autorizados : [];
    return `<tr>
      <td><strong class="text-white">${e(lic.system_name)}</strong><p class="mt-1 text-xs text-slate-500">${e(lic.nombre || lic.email || '')}</p></td>
      <td><button type="button" data-copy="${e(lic.license_key)}" class="font-mono text-xs text-brand">${e(lic.license_key)}</button></td>
      <td><span class="rounded-full px-2.5 py-1 text-xs ${lic.status === 'active' ? 'bg-emerald-500/10 text-emerald-300' : lic.status === 'blocked' ? 'bg-rose-500/10 text-rose-300' : 'bg-amber-500/15 text-amber-400'}">${e(lic.status)}</span></td>
      <td>${e(lic.current_uses)} / ${e(lic.max_uses)}<p class="mt-1 text-xs text-slate-500">${devices.length} devices, ${blocked.length} blocked</p></td>
      <td class="min-w-80">
        <div class="flex flex-wrap gap-2">
          ${statusForm(lic, 'active', 'Activate')}
          ${statusForm(lic, 'blocked', 'Block', true)}
          ${statusForm(lic, 'cancelled', 'Cancel', true)}
          ${statusForm(lic, 'expired', 'Expire', true)}
          <form method="post" action="/projects/${e(project.uid)}/licenses/${e(lic.uid)}/reset-uses" data-confirm="Reset license uses and clear registered devices?"><button class="btn-secondary text-xs">Reset uses</button></form>
          <form method="post" action="/projects/${e(project.uid)}/licenses/${e(lic.uid)}/delete" data-confirm="Delete this license permanently?"><button class="btn-danger text-xs">Delete</button></form>
        </div>
        <div class="mt-3 grid gap-2 md:grid-cols-2">
          <form class="flex gap-2" method="post" action="/projects/${e(project.uid)}/licenses/${e(lic.uid)}/authorize-device"><input class="input text-xs" name="device_id" placeholder="Device ID"><button class="btn-secondary text-xs">Authorize</button></form>
          <form class="flex gap-2" method="post" action="/projects/${e(project.uid)}/licenses/${e(lic.uid)}/block-device"><input class="input text-xs" name="device_id" placeholder="Device ID"><button class="btn-danger text-xs">Block device</button></form>
        </div>
      </td>
    </tr>`;
  }).join('');
  return `<form class="card mb-5 grid gap-4 p-5 md:grid-cols-[1fr_1fr_1fr_auto]" method="post" action="/projects/${e(project.uid)}/licenses"><label><span class="label">System name</span><input class="input" name="system_name" required></label><label><span class="label">Max uses/devices</span><input class="input" name="max_uses" type="number" min="0" value="1"></label><label><span class="label">Expires at</span><input class="input" name="expires_at" type="datetime-local"></label><button class="btn-primary self-end">Create license</button></form><div class="table-wrap"><table class="data-table"><thead><tr><th>System</th><th>Key</th><th>Status</th><th>Uses</th><th>Actions</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="py-12 text-center text-slate-600">No licenses yet.</td></tr>'}</tbody></table></div>`;
}

async function projectLogs(project) {
  const items = await logs.recent(project.uid, 100);
  const rows = items.map((log) => `<tr><td>${e(log.action)}</td><td>${e(log.table_name || 'system')}</td><td>${e(log.record_uid || '')}</td><td>${e(log.created_at)}</td></tr>`).join('');
  return `<div class="table-wrap"><table class="data-table"><thead><tr><th>Action</th><th>Table</th><th>Record</th><th>Created</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function projectMetrics(project) {
  const summary = await metrics.summary(project.uid);
  const rows = summary.map((item) => `<tr><td>${e(item.metric)}</td><td>${Number(item.total).toLocaleString()}</td></tr>`).join('');
  return `<div class="table-wrap"><table class="data-table"><thead><tr><th>Metric</th><th>Total 24h</th></tr></thead><tbody>${rows || '<tr><td colspan="2" class="py-12 text-center text-slate-600">No metrics yet.</td></tr>'}</tbody></table></div>`;
}

function projectRealtime(project) {
  const url = `${config.appUrl}/api/${project.uid}/realtime?apikey=${encodeURIComponent(project.public_key)}`;
  const fullUrl = `${url}&full=1`;
  return `<div class="card p-6">
    <h3 class="font-semibold text-white">Realtime stream</h3>
    <p class="mt-1 text-sm text-slate-500">Server-Sent Events with Supabase-style change payloads. It emits only live changes, never an initial snapshot.</p>
    <label class="mt-5 block"><span class="label">Changes stream URL</span><div class="flex gap-2"><input class="input font-mono text-xs" readonly value="${e(url)}"><button type="button" data-copy="${e(url)}" class="btn-secondary">Copy</button></div></label>
    <label class="mt-5 block"><span class="label">Full payload URL</span><div class="flex gap-2"><input class="input font-mono text-xs" readonly value="${e(fullUrl)}"><button type="button" data-copy="${e(fullUrl)}" class="btn-secondary">Copy</button></div></label>
    <pre class="mt-5 overflow-x-auto rounded-lg bg-black/20 p-4 text-xs text-slate-400">const events = new EventSource('${e(url)}');
events.addEventListener('postgres_changes', (event) =&gt; {
  const payload = JSON.parse(event.data);
  // payload.eventType: INSERT | UPDATE | DELETE
  // payload.changes: changed fields only on UPDATE
  console.log(payload.table, payload.eventType, payload.changes);
});</pre>
  </div>`;
}

function projectSql(project) {
  return `<form class="card p-6" method="post" action="/projects/${e(project.uid)}/sql">
    <h3 class="font-semibold text-white">SQL editor</h3>
    <p class="mt-1 text-sm text-slate-500">Runs against this project's SQLite database. Destructive SQLite escape features are blocked.</p>
    <textarea class="input mt-5 font-mono text-sm" name="sql" rows="10" spellcheck="false" placeholder="SELECT * FROM sqlite_master;"></textarea>
    <button class="btn-primary mt-4">Run SQL</button>
  </form>`;
}

async function projectMigrations(project) {
  const items = await migrations.all(project);
  const rows = items.map((item) => `<tr><td>${e(item.name)}</td><td>${e(item.applied_at)}</td><td class="font-mono text-xs">${e(item.uid)}</td><td><form method="post" action="/projects/${e(project.uid)}/migrations/rollback" data-confirm="Rollback this migration?"><input type="hidden" name="uid" value="${e(item.uid)}"><button class="btn-danger text-xs">Rollback</button></form></td></tr>`).join('');
  return `<div class="grid gap-6 xl:grid-cols-[1fr_1fr]">
    <form class="card p-6" method="post" action="/projects/${e(project.uid)}/migrations/migrate">
      <h3 class="font-semibold text-white">Apply migration</h3>
      <label class="mt-4 block"><span class="label">Name</span><input class="input" name="name" placeholder="add_customer_index"></label>
      <label class="mt-4 block"><span class="label">Up SQL</span><textarea class="input font-mono text-sm" name="up_sql" rows="8" required></textarea></label>
      <label class="mt-4 block"><span class="label">Down SQL</span><textarea class="input font-mono text-sm" name="down_sql" rows="5"></textarea></label>
      <button class="btn-primary mt-4">Apply</button>
    </form>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>Name</th><th>Applied</th><th>UID</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="py-12 text-center text-slate-600">No migrations yet.</td></tr>'}</tbody></table></div>
  </div>`;
}

async function projectFunctions(project) {
  const items = await functions.all(project);
  const rows = items.map((item) => `<tr><td>${e(item.name)}</td><td>${item.is_active ? 'Active' : 'Disabled'}</td><td>${e(item.updated_at)}</td><td class="flex gap-2"><form method="post" action="/projects/${e(project.uid)}/functions/${e(item.uid)}/toggle"><button class="btn-secondary text-xs">Toggle</button></form><form method="post" action="/projects/${e(project.uid)}/functions/${e(item.uid)}/delete" data-confirm="Delete this function?"><button class="btn-danger text-xs">Delete</button></form></td></tr>`).join('');
  return `<div class="grid gap-6 xl:grid-cols-[1fr_1fr]">
    <form class="card p-6" method="post" action="/projects/${e(project.uid)}/functions">
      <h3 class="font-semibold text-white">Create function</h3>
      <label class="mt-4 block"><span class="label">Name</span><input class="input" name="name" required pattern="[A-Za-z][A-Za-z0-9_]{0,62}" placeholder="hello"></label>
      <label class="mt-4 block"><span class="label">Code</span><textarea class="input font-mono text-sm" name="code" rows="10" required>(payload) =&gt; ({ ok: true, payload })</textarea></label>
      <button class="btn-primary mt-4">Save function</button>
    </form>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>Name</th><th>Status</th><th>Updated</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="py-12 text-center text-slate-600">No functions yet.</td></tr>'}</tbody></table></div>
  </div>`;
}

async function projectDatabase(project) {
  const items = await databaseBridge.all(project.uid);
  const rows = items.map((item) => `<tr><td>${e(item.name)}</td><td>${e(item.host)}:${e(item.port)}</td><td>${e(item.database_name)}</td><td class="flex gap-2"><form method="post" action="/projects/${e(project.uid)}/database/connections/${e(item.uid)}/test"><button class="btn-secondary text-xs">Test</button></form><form method="post" action="/projects/${e(project.uid)}/database/transfer" data-confirm="Import MySQL tables into this SQLite project?"><input type="hidden" name="connection_uid" value="${e(item.uid)}"><button class="btn-primary text-xs">Transfer</button></form><form method="post" action="/projects/${e(project.uid)}/database/connections/${e(item.uid)}/delete" data-confirm="Delete this connection?"><button class="btn-danger text-xs">Delete</button></form></td></tr>`).join('');
  return `<div class="grid gap-6 xl:grid-cols-[1fr_1fr]">
    <form class="card p-6" method="post" action="/projects/${e(project.uid)}/database/connections">
      <h3 class="font-semibold text-white">MySQL connection</h3>
      <div class="mt-4 grid gap-4 md:grid-cols-2">
        <label><span class="label">Name</span><input class="input" name="name" required></label>
        <label><span class="label">Host</span><input class="input" name="host" value="127.0.0.1" required></label>
        <label><span class="label">Port</span><input class="input" name="port" type="number" value="3306" required></label>
        <label><span class="label">Database</span><input class="input" name="database_name" required></label>
        <label><span class="label">Username</span><input class="input" name="username" required></label>
        <label><span class="label">Password</span><input class="input" name="password" type="password"></label>
      </div>
      <button class="btn-primary mt-4">Save connection</button>
    </form>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>Name</th><th>Host</th><th>Database</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="py-12 text-center text-slate-600">No connections yet.</td></tr>'}</tbody></table></div>
  </div>`;
}

function newTableDialog(project) {
  return `<dialog id="new-table-dialog" class="w-full max-w-md rounded-2xl border border-line bg-panel p-0 text-slate-200"><form class="p-6" method="post" action="/projects/${e(project.uid)}/tables"><div class="mb-5 flex justify-between"><h3 class="text-lg font-semibold text-white">Create table</h3><button type="button" data-dialog-close>Close</button></div><label><span class="label">Table name</span><input class="input" name="name" required pattern="[A-Za-z][A-Za-z0-9_]{0,62}" placeholder="customers"></label><p class="mt-2 text-xs text-slate-500">id, uid, created_at and updated_at are added automatically.</p><button class="btn-primary mt-5 w-full">Create table</button></form></dialog>`;
}

webRouter.post('/projects/:uid/tables', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await schema.createTable(project, req.body.name);
  await webhooks.dispatch('table.created', project, req.body.name, null);
  res.redirect(`/projects/${project.uid}/tables/${req.body.name}`);
}));

webRouter.post('/projects/:uid/tables/delete-all', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  for (const table of await schema.tables(project)) {
    await schema.dropTable(project, table.name);
    await webhooks.dispatch('table.deleted', project, table.name, null);
  }
  res.redirect(`/projects/${project.uid}`);
}));

webRouter.post('/projects/:uid/keys', asyncRoute(async (req, res) => {
  await projects.regenerateKeys(req.params.uid);
  res.redirect(`/projects/${req.params.uid}?tab=settings`);
}));

webRouter.post('/projects/:uid/delete', asyncRoute(async (req, res) => {
  await projects.delete(req.params.uid);
  res.redirect('/dashboard');
}));

webRouter.post('/projects/:uid/backups', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await backups.create(project);
  res.redirect(`/projects/${project.uid}?tab=backups`);
}));

webRouter.post('/projects/:uid/backups/:backup/delete', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await backups.delete(project, req.params.backup);
  res.redirect(`/projects/${project.uid}?tab=backups`);
}));

webRouter.get('/projects/:uid/backups/:backup/download', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  const backup = (await backups.all(project.uid)).find((item) => item.uid === req.params.backup);
  if (!backup || !fs.existsSync(backup.file_path)) throw new Error('Backup not found.');
  res.download(backup.file_path);
}));

webRouter.post('/projects/:uid/backups/:backup/restore', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await backups.restore(project, req.params.backup);
  res.redirect(`/projects/${project.uid}?tab=backups`);
}));

webRouter.post('/projects/:uid/storage', upload.single('file'), asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await storage.upload(project, req.file);
  res.redirect(`/projects/${project.uid}?tab=storage`);
}));

webRouter.post('/projects/:uid/storage/:file/delete', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await storage.delete(project, req.params.file);
  res.redirect(`/projects/${project.uid}?tab=storage`);
}));

webRouter.post('/projects/:uid/webhooks', asyncRoute(async (req, res) => {
  await webhooks.create(req.params.uid, req.body.event, req.body.url);
  res.redirect(`/projects/${req.params.uid}?tab=webhooks`);
}));

webRouter.post('/projects/:uid/licenses', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  const expiresAt = req.body.expires_at ? String(req.body.expires_at).replace('T', ' ') : null;
  await licenses.create(project.uid, {
    ...req.body,
    expires_at: expiresAt,
    project_url: `${config.appUrl}/api/${project.uid}`,
    public_key: project.public_key,
    secret_key: project.secret_key
  });
  res.redirect(`/projects/${project.uid}?tab=licenses`);
}));

webRouter.post('/projects/:uid/licenses/:license/update', asyncRoute(async (req, res) => {
  await licenses.update(req.params.license, req.body);
  res.redirect(`/projects/${req.params.uid}?tab=licenses`);
}));

webRouter.post('/projects/:uid/licenses/:license/status', asyncRoute(async (req, res) => {
  await licenses.setStatus(req.params.license, req.body.status || 'active');
  res.redirect(`/projects/${req.params.uid}?tab=licenses`);
}));

webRouter.post('/projects/:uid/licenses/:license/reset-uses', asyncRoute(async (req, res) => {
  await licenses.resetUses(req.params.license);
  res.redirect(`/projects/${req.params.uid}?tab=licenses`);
}));

webRouter.post('/projects/:uid/licenses/:license/delete', asyncRoute(async (req, res) => {
  await licenses.delete(req.params.license);
  res.redirect(`/projects/${req.params.uid}?tab=licenses`);
}));

webRouter.post('/projects/:uid/licenses/:license/authorize-device', asyncRoute(async (req, res) => {
  await licenses.authorizeDevice(req.params.license, req.body.device_id || '');
  res.redirect(`/projects/${req.params.uid}?tab=licenses`);
}));

webRouter.post('/projects/:uid/licenses/:license/block-device', asyncRoute(async (req, res) => {
  await licenses.blockDevice(req.params.license, req.body.device_id || '');
  res.redirect(`/projects/${req.params.uid}?tab=licenses`);
}));

webRouter.get('/projects/:uid/tables/:table', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  const tab = req.query.tab || 'data';
  const cols = await schema.columns(project, req.params.table);
  const result = await records.paginate(project, req.params.table, req.query);
  const files = await storage.all(project);
  res.send(layout(req.params.table, await tableBody(project, req.params.table, tab, cols, result, files)));
}));

async function tableBody(project, table, tab, columns, result, files = []) {
  const tabs = { data: 'Data', images: 'Images', structure: 'Structure', api: 'API docs', settings: 'Settings' };
  const nav = Object.entries(tabs).map(([key, label]) => `<a class="tab ${tab === key ? 'active' : ''}" href="?tab=${key}">${label}</a>`).join('');
  let content = '';
  if (tab === 'structure') content = tableStructure(project, table, columns);
  else if (tab === 'images') content = await tableImages(project, table, columns, files);
  else if (tab === 'api') content = tableApi(project, table);
  else if (tab === 'settings') content = tableSettings(project, table);
  else content = tableData(project, table, columns, result, files);
  return `<div class="mb-5 flex flex-wrap items-center justify-between gap-4"><div><a href="/projects/${e(project.uid)}" class="text-sm text-slate-500 hover:text-brand">&lt;- ${e(project.name)}</a><h2 class="mt-2 font-mono text-xl font-bold text-white">${e(table)}</h2></div><div class="flex gap-2"><a class="btn-secondary" href="/api/${e(project.uid)}/${e(table)}/export?format=csv">Export CSV</a><button data-dialog-open="#record-dialog" class="btn-primary">Add record</button></div></div><nav class="mb-6 flex gap-6 overflow-x-auto border-b border-line">${nav}</nav>${content}${recordDialog(project, table, columns)}`;
}

function tableData(project, table, columns, result, files = []) {
  const uploadedImages = Object.fromEntries(files
    .filter((file) => String(file.mime_type || '').startsWith('image/'))
    .flatMap((file) => [[String(file.uid), file], [String(file.url), file]]));
  const header = columns.map((col) => `<th>${e(col.name)}</th>`).join('');
  const cell = (row, col) => {
    const raw = String(row[col.name] ?? '');
    const image = uploadedImages[raw];
    if (image) return `<td title="${e(raw)}"><a href="${e(image.url)}" target="_blank"><img src="${e(image.url)}" alt="${e(image.original_name)}" class="h-16 w-16 rounded-lg border border-line object-cover"></a></td>`;
    return `<td title="${e(raw)}">${e(raw)}</td>`;
  };
  const rows = result.data.length ? result.data.map((row) => `<tr><td><div class="flex gap-1"><button class="btn-secondary text-xs px-2 py-1.5" data-dialog-open="#edit-${e(row.uid)}">Edit</button><form method="post" action="/projects/${e(project.uid)}/tables/${e(table)}/records/${e(row.uid)}" data-confirm="Delete this record permanently?"><input type="hidden" name="_action" value="delete"><button class="btn-danger text-xs px-2 py-1.5">Del</button></form></div></td>${columns.map((col) => cell(row, col)).join('')}</tr>`).join('') : `<tr><td colspan="${columns.length + 1}" class="py-14 text-center text-slate-600">No records found.</td></tr>`;
  const dialogs = result.data.map((row) => editDialog(project, table, columns, row)).join('');
  return `<form class="mb-4 flex gap-2" method="get"><input class="input max-w-md" name="search" value="" placeholder="Search all columns..."><button class="btn-secondary">Search</button></form><div class="mb-3 flex justify-end gap-2"><form method="post" data-confirm="Delete every record and reset IDs to 1?" action="/projects/${e(project.uid)}/tables/${e(table)}/actions"><input type="hidden" name="_action" value="truncate"><button class="btn-danger text-xs">Clear table</button></form><form method="post" data-confirm="Permanently delete this table and all data?" action="/projects/${e(project.uid)}/tables/${e(table)}/actions"><input type="hidden" name="_action" value="drop"><button class="btn-danger text-xs">Delete table</button></form></div><div class="table-wrap"><table class="data-table"><thead><tr><th class="w-28"></th>${header}</tr></thead><tbody>${rows}</tbody></table></div><div class="mt-4 text-sm text-slate-500">${Number(result.meta.total).toLocaleString()} records</div>${dialogs}`;
}

async function tableImages(project, table, columns, files) {
  const rows = await records.all(project, table);
  const references = {};
  for (const row of rows) {
    for (const column of columns) {
      const value = String(row[column.name] ?? '');
      if (value) {
        references[value] ||= [];
        references[value].push({ record_uid: row.uid, column: column.name });
      }
    }
  }
  const images = files
    .filter((file) => String(file.mime_type || '').startsWith('image/'))
    .map((file) => ({ file, refs: [...(references[file.uid] || []), ...(references[file.url] || [])] }))
    .filter((item) => item.refs.length || String(item.file.directory || '').replaceAll('/', '') === table);
  if (!images.length) return `<div class="card py-16 text-center"><p class="font-semibold text-slate-300">No images associated with this table.</p><p class="mt-2 text-sm text-slate-500">Uploaded images will appear here after a record stores their URL or UID.</p></div>`;
  return `<form id="image-bulk-form" method="post" action="/projects/${e(project.uid)}/tables/${e(table)}/images/bulk-delete"></form>
  <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
    <div><h3 class="font-semibold text-white">Table images</h3><p class="mt-1 text-sm text-slate-500">${images.length} uploaded image(s) associated with ${e(table)}.</p></div>
    <div class="flex items-center gap-3"><label class="text-sm text-slate-400"><input id="select-all-images" type="checkbox" class="accent-brand"> Select all</label><button id="delete-selected-images" form="image-bulk-form" class="btn-danger text-xs" disabled data-confirm="Delete the selected images and clear their record references?">Delete selected</button></div>
  </div>
  <div class="grid gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">${images.map(({ file, refs }) => `<article class="card relative overflow-hidden p-0">
    <label class="absolute left-3 top-3 z-10 grid h-8 w-8 place-items-center rounded-lg bg-black/70"><input form="image-bulk-form" type="checkbox" name="files" value="${e(file.uid)}" class="image-checkbox accent-brand"></label>
    <a href="${e(file.url)}" target="_blank" rel="noopener" class="block aspect-video bg-black/20"><img src="${e(file.url)}" alt="${e(file.original_name)}" loading="lazy" class="h-full w-full object-contain"></a>
    <div class="space-y-2 p-4">
      <div class="flex items-start justify-between gap-2"><strong class="min-w-0 truncate text-sm text-white" title="${e(file.original_name)}">${e(file.original_name)}</strong><span class="rounded px-2 py-0.5 text-[10px] font-bold ${refs.length ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}">${refs.length ? 'LINKED' : 'UNLINKED'}</span></div>
      <p class="text-xs text-slate-500">${Number(file.size / 1024).toFixed(1)} KB - ${e(file.directory || '/')}</p>
      ${refs.map((ref) => `<p class="text-xs text-slate-400"><span class="font-mono text-brand">${e(ref.column)}</span> - ${e(ref.record_uid)}</p>`).join('')}
      <div class="grid grid-cols-2 gap-2"><button data-copy="${e(file.url)}" class="btn-secondary text-xs">Copy URL</button><form method="post" action="/projects/${e(project.uid)}/tables/${e(table)}/images/${e(file.uid)}/delete" data-confirm="Delete this image and clear its record references?"><button class="btn-danger w-full text-xs">Delete</button></form></div>
    </div>
  </article>`).join('')}</div>`;
}
function tableStructure(project, table, columns) {
  const rows = columns.map((col) => `<tr><td class="font-mono">${e(col.name)}</td><td>${e(col.type)}</td><td>${col.notnull ? 'Yes' : 'No'}</td><td>${col.unique ? 'Unique' : (col.indexed ? 'Indexed' : '-')}</td><td>${col.protected ? '<span class="text-xs text-slate-600">Protected</span>' : `<form method="post" data-confirm="Remove this field and all its data?" action="/projects/${e(project.uid)}/tables/${e(table)}/fields/${e(col.name)}/delete"><button class="text-xs text-rose-400">Remove</button></form>`}</td></tr>`).join('');
  return `<div class="grid gap-6 xl:grid-cols-[1.5fr_1fr]"><div class="table-wrap"><table class="data-table"><thead><tr><th>Field</th><th>Type</th><th>Required</th><th>Index</th><th></th></tr></thead><tbody>${rows}</tbody></table></div><form class="card h-fit p-5" method="post" action="/projects/${e(project.uid)}/tables/${e(table)}/fields"><h3 class="font-semibold text-white">Add field</h3><div class="mt-4 space-y-4"><label><span class="label">Name</span><input class="input" name="name" required pattern="[A-Za-z][A-Za-z0-9_]{0,62}"></label><label><span class="label">Type</span><select class="input" name="type">${['TEXT','INTEGER','REAL','BOOLEAN','DATE','DATETIME','JSON','EMAIL','PHONE','URL','FILE','IMAGE'].map((type) => `<option>${type}</option>`).join('')}</select></label><label><span class="label">Default</span><input class="input" name="default"></label><div class="grid grid-cols-3 gap-2 text-sm text-slate-400"><label><input type="checkbox" name="required" value="1"> Required</label><label><input type="checkbox" name="unique" value="1"> Unique</label><label><input type="checkbox" name="indexed" value="1"> Indexed</label></div></div><button class="btn-primary mt-5 w-full">Add field</button></form></div>`;
}

function tableApi(project, table) {
  const endpoint = `${config.appUrl}/api/${project.uid}/${table}`;
  return `<div class="grid gap-5 lg:grid-cols-2">${[['GET','List records',endpoint],['POST','Create record',endpoint],['GET','Read record',endpoint + '/{uid}'],['PUT','Update record',endpoint + '/{uid}'],['DELETE','Delete record',endpoint + '/{uid}'],['POST','Bulk insert',endpoint + '/bulk'],['POST','Upsert',endpoint + '/upsert'],['GET','Export',endpoint + '/export?format=json']].map(([method, label, url]) => `<article class="card p-5"><div class="flex items-center justify-between"><div><span class="mr-2 rounded bg-brand/10 px-2 py-1 text-xs font-bold text-brand">${method}</span><strong class="text-sm text-white">${label}</strong></div><button data-copy="${e(url)}" class="text-xs text-slate-500">Copy</button></div><code class="mt-4 block overflow-x-auto rounded-lg bg-black/20 p-3 text-xs text-slate-400">${e(url)}</code></article>`).join('')}</div>`;
}

function tableSettings(project, table) {
  return `<div class="grid gap-6 lg:grid-cols-2"><form class="card p-6" method="post" action="/projects/${e(project.uid)}/tables/${e(table)}/actions"><input type="hidden" name="_action" value="access"><h3 class="font-semibold text-white">API access</h3><p class="mt-1 text-sm text-slate-500">Controls anonymous, public-key and secret-key requests.</p><select class="input mt-5" name="access_mode">${[['public_read','Public read'],['private','Public key read / secret write'],['secret_only','Secret key only'],['blocked','Blocked']].map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select><button class="btn-primary mt-4">Save access</button></form><div class="card border-rose-500/20 p-6"><h3 class="font-semibold text-rose-300">Danger zone</h3><div class="mt-5 flex flex-wrap gap-3"><form method="post" data-confirm="Delete every record and reset IDs to 1?" action="/projects/${e(project.uid)}/tables/${e(table)}/actions"><input type="hidden" name="_action" value="truncate"><button class="btn-danger">Empty table</button></form><form method="post" data-confirm="Permanently delete this table and all data?" action="/projects/${e(project.uid)}/tables/${e(table)}/actions"><input type="hidden" name="_action" value="drop"><button class="btn-danger">Delete table</button></form></div></div></div>`;
}

function recordDialog(project, table, columns) {
  const editable = columns.filter((col) => !col.protected);
  return `<dialog id="record-dialog" class="w-full max-w-xl rounded-2xl border border-line bg-panel p-0 text-slate-200"><form class="p-6" method="post" action="/projects/${e(project.uid)}/tables/${e(table)}/records"><div class="mb-5 flex justify-between"><h3 class="font-semibold text-white">New record</h3><button type="button" data-dialog-close>Close</button></div><div class="grid gap-4 md:grid-cols-2">${editable.map((col) => `<label><span class="label">${e(col.name)}</span><input class="input" name="${e(col.name)}" ${col.notnull ? 'required' : ''}></label>`).join('')}</div><button class="btn-primary mt-6">Create record</button></form></dialog>`;
}

function editDialog(project, table, columns, row) {
  const editable = columns.filter((col) => !col.protected);
  return `<dialog id="edit-${e(row.uid)}" class="w-full max-w-xl rounded-2xl border border-line bg-panel p-0 text-slate-200"><form class="p-6" method="post" action="/projects/${e(project.uid)}/tables/${e(table)}/records/${e(row.uid)}"><div class="mb-5 flex justify-between"><h3 class="font-semibold text-white">Edit record</h3><button type="button" data-dialog-close>Close</button></div><div class="grid gap-4 md:grid-cols-2">${editable.map((col) => `<label><span class="label">${e(col.name)}</span><input class="input" name="${e(col.name)}" value="${e(row[col.name])}" ${col.notnull ? 'required' : ''}></label>`).join('')}</div><div class="mt-6 flex justify-between"><button class="btn-primary">Save changes</button><button class="btn-danger" name="_action" value="delete" onclick="return confirm('Delete this record permanently?')">Delete</button></div></form></dialog>`;
}

webRouter.post('/projects/:uid/tables/:table/fields', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await schema.addColumn(project, req.params.table, req.body);
  res.redirect(`/projects/${project.uid}/tables/${req.params.table}?tab=structure`);
}));

webRouter.post('/projects/:uid/tables/:table/images/:file/delete', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await storage.delete(project, req.params.file);
  res.redirect(`/projects/${project.uid}/tables/${req.params.table}?tab=images`);
}));

webRouter.post('/projects/:uid/tables/:table/images/bulk-delete', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  const files = Array.isArray(req.body.files) ? req.body.files : [req.body.files].filter(Boolean);
  for (const file of files) {
    try {
      await storage.delete(project, file);
    } catch {
      // Match PHP behavior: continue deleting the rest and report through page state later.
    }
  }
  res.redirect(`/projects/${project.uid}/tables/${req.params.table}?tab=images`);
}));

webRouter.post('/projects/:uid/tables/:table/fields/:column/delete', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await schema.dropColumn(project, req.params.table, req.params.column);
  res.redirect(`/projects/${project.uid}/tables/${req.params.table}?tab=structure`);
}));

webRouter.post('/projects/:uid/tables/:table/records', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  const record = await records.create(project, req.params.table, req.body);
  await webhooks.dispatch('record.created', project, req.params.table, record);
  res.redirect(`/projects/${project.uid}/tables/${req.params.table}`);
}));

webRouter.post('/projects/:uid/tables/:table/records/:record', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  if (req.body._action === 'delete') {
    const old = await records.find(project, req.params.table, req.params.record);
    await records.delete(project, req.params.table, req.params.record);
    await webhooks.dispatch('record.deleted', project, req.params.table, old);
  } else {
    const data = { ...req.body };
    delete data._action;
    const updated = await records.update(project, req.params.table, req.params.record, data);
    await webhooks.dispatch('record.updated', project, req.params.table, updated);
  }
  res.redirect(`/projects/${project.uid}/tables/${req.params.table}`);
}));

webRouter.post('/projects/:uid/tables/:table/records/bulk-delete', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  const uids = Array.isArray(req.body.uids) ? req.body.uids : [req.body.uids].filter(Boolean);
  await records.deleteBulk(project, req.params.table, uids);
  res.redirect(`/projects/${project.uid}/tables/${req.params.table}`);
}));

webRouter.post('/projects/:uid/tables/:table/import', upload.single('file'), asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  if (!req.file) throw new Error('Select a JSON or CSV file.');
  const format = req.file.originalname.toLowerCase().endsWith('.csv') ? 'csv' : 'json';
  const rows = transfer.parse(req.file.buffer.toString('utf8'), format);
  await records.bulk(project, req.params.table, rows);
  res.redirect(`/projects/${project.uid}/tables/${req.params.table}`);
}));

webRouter.get('/projects/:uid/tables/:table/export', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  const format = req.query.format === 'csv' ? 'csv' : 'json';
  const body = transfer.export(await records.all(project, req.params.table), format);
  res.setHeader('Content-Type', format === 'csv' ? 'text/csv' : 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.table}.${format}"`);
  res.send(body);
}));

webRouter.get('/projects/:uid/tables/:table/records/sync', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  res.json({
    data: await records.modified(project, req.params.table, String(req.query.from || ''), req.query.to || null),
    server_time: new Date().toISOString()
  });
}));

webRouter.get('/projects/:uid/tables/:table/:record/pdf', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  const record = await records.find(project, req.params.table, req.params.record);
  const rows = Object.entries(record)
    .filter(([key]) => key !== 'id')
    .map(([key, value]) => `<tr><td style="padding:6px 10px;border:1px solid #ddd;background:#f8f9fa;font-weight:600;color:#333;width:200px">${e(key.replaceAll('_', ' '))}</td><td style="padding:6px 10px;border:1px solid #ddd;color:#555">${e(typeof value === 'object' ? JSON.stringify(value) : value)}</td></tr>`)
    .join('');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html><html><head><meta charset="utf-8"><title>Factura ${e(record.uid)}</title></head><body style="font-family:Arial,sans-serif;font-size:12px;color:#333;margin:0;padding:30px"><div style="text-align:center;margin-bottom:30px;border-bottom:3px solid #2dd4bf;padding-bottom:15px"><h1 style="margin:0;font-size:24px;color:#111">FACTURA</h1><p>${e(project.name)}</p></div><table style="width:100%;border-collapse:collapse">${rows}</table></body></html>`);
}));

webRouter.post('/projects/:uid/tables/:table/actions', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  if (req.body._action === 'truncate') {
    await schema.truncate(project, req.params.table);
    await webhooks.dispatch('table.truncated', project, req.params.table, null);
    return res.redirect(`/projects/${project.uid}/tables/${req.params.table}`);
  }
  if (req.body._action === 'drop') {
    await schema.dropTable(project, req.params.table);
    await webhooks.dispatch('table.deleted', project, req.params.table, null);
    return res.redirect(`/projects/${project.uid}`);
  }
  if (req.body._action === 'access') {
    await schema.setAccessMode(project, req.params.table, req.body.access_mode || 'private');
    return res.redirect(`/projects/${project.uid}/tables/${req.params.table}?tab=settings`);
  }
  redirectBack(res);
}));

webRouter.post('/projects/:uid/foreign-keys', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await schema.addForeignKey(project, req.body.table || '', req.body.column || '', req.body.ref_table || '', req.body.ref_column || 'id', req.body.on_delete || 'CASCADE');
  res.redirect(`/projects/${project.uid}?tab=diagram`);
}));

webRouter.post('/projects/:uid/foreign-keys/delete', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await schema.dropForeignKey(project, req.body.table || '', req.body.column || '');
  res.redirect(`/projects/${project.uid}?tab=diagram`);
}));

function notPorted(title, message) {
  return layout(title, `<div class="card p-6 text-sm text-slate-400">${e(message)}</div>`);
}

webRouter.post('/projects/:uid/database/connections', asyncRoute(async (req, res) => {
  await databaseBridge.create(req.params.uid, req.body);
  res.redirect(`/projects/${req.params.uid}?tab=database`);
}));
webRouter.post('/projects/:uid/database/connections/:connection/test', asyncRoute(async (req, res) => {
  const result = await databaseBridge.test(req.params.uid, req.params.connection);
  res.send(layout('Connection test', `<div class="card p-6 text-sm text-slate-300">Connection result: <strong class="text-white">${e(JSON.stringify(result))}</strong></div>`));
}));
webRouter.post('/projects/:uid/database/connections/:connection/delete', asyncRoute(async (req, res) => {
  await databaseBridge.delete(req.params.uid, req.params.connection);
  res.redirect(`/projects/${req.params.uid}?tab=database`);
}));
webRouter.post('/projects/:uid/database/transfer', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  const result = await databaseBridge.transfer(project, req.body.connection_uid, req.body.table || '');
  res.send(layout('Database transfer', `<div class="card p-6 text-sm text-slate-300"><pre>${e(JSON.stringify(result, null, 2))}</pre><a class="btn-secondary mt-4 inline-block" href="/projects/${e(project.uid)}">Back to project</a></div>`));
}));
webRouter.post('/projects/:uid/sql', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  const result = await sql.execute(project, req.body.sql);
  const rows = result.rows || [];
  const table = rows.length
    ? `<div class="table-wrap mt-5"><table class="data-table"><thead><tr>${Object.keys(rows[0]).map((key) => `<th>${e(key)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${Object.values(row).map((value) => `<td>${e(typeof value === 'object' ? JSON.stringify(value) : value)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : `<pre class="mt-5 rounded-lg bg-black/20 p-4 text-sm text-slate-400">${e(JSON.stringify(result, null, 2))}</pre>`;
  res.send(layout('SQL result', `${projectSql(project)}${table}`));
}));
webRouter.post('/projects/:uid/functions', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await functions.create(project, req.body);
  res.redirect(`/projects/${project.uid}?tab=functions`);
}));
webRouter.post('/projects/:uid/functions/:function/delete', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await functions.delete(project, req.params.function);
  res.redirect(`/projects/${project.uid}?tab=functions`);
}));
webRouter.post('/projects/:uid/functions/:function/toggle', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await functions.toggle(project, req.params.function);
  res.redirect(`/projects/${project.uid}?tab=functions`);
}));
webRouter.post('/projects/:uid/migrations/migrate', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await migrations.apply(project, req.body);
  res.redirect(`/projects/${project.uid}?tab=migrations`);
}));
webRouter.post('/projects/:uid/migrations/rollback', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.uid);
  await migrations.rollback(project, req.body.uid || null);
  res.redirect(`/projects/${project.uid}?tab=migrations`);
}));

webRouter.post('/licenses', asyncRoute(async (req, res) => {
  if (!req.body.project_uid) throw new Error('Select a project.');
  const project = await projects.find(req.body.project_uid);
  await licenses.create(project.uid, {
    ...req.body,
    project_url: `${config.appUrl}/api/${project.uid}`,
    public_key: project.public_key,
    secret_key: project.secret_key
  });
  res.redirect('/licenses');
}));

webRouter.post('/licenses/:license/update', asyncRoute(async (req, res) => {
  await licenses.update(req.params.license, req.body);
  res.redirect('/licenses');
}));

webRouter.post('/licenses/:license/status', asyncRoute(async (req, res) => {
  await licenses.setStatus(req.params.license, req.body.status || 'active');
  res.redirect('/licenses');
}));

webRouter.post('/licenses/:license/reset-uses', asyncRoute(async (req, res) => {
  await licenses.resetUses(req.params.license);
  res.redirect('/licenses');
}));

webRouter.post('/licenses/:license/delete', asyncRoute(async (req, res) => {
  await licenses.delete(req.params.license);
  res.redirect('/licenses');
}));

webRouter.post('/licenses/:license/authorize-device', asyncRoute(async (req, res) => {
  await licenses.authorizeDevice(req.params.license, req.body.device_id || '');
  res.redirect('/licenses');
}));

webRouter.post('/licenses/:license/block-device', asyncRoute(async (req, res) => {
  await licenses.blockDevice(req.params.license, req.body.device_id || '');
  res.redirect('/licenses');
}));

webRouter.get('/api-docs', (req, res) => res.send(layout('API Docs', `<div class="card p-6"><h2 class="font-semibold text-white">API Docs</h2><p class="mt-2 text-sm text-slate-500">Open a project table and use the API docs tab for endpoint examples.</p></div>`)));
webRouter.get('/backups', asyncRoute(async (req, res) => res.send(layout('Backups', `<div class="card p-6 text-sm text-slate-400">Open a project to manage its SQLite backups.</div>`))));
webRouter.get('/storage', asyncRoute(async (req, res) => res.send(layout('Storage', `<div class="card p-6 text-sm text-slate-400">Open a project to manage its local SQLite-backed storage files.</div>`))));
webRouter.get('/licenses', asyncRoute(async (req, res) => res.send(layout('Licenses', `<div class="card p-6 text-sm text-slate-400">Open a project to manage its licenses.</div>`))));
