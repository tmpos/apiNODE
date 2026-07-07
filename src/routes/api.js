import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import { backups, databaseBridge, functions, keys, licenses, logs, metrics, migrations, projects, records, schema, sql, storage, transfer, webhooks } from '../services/index.js';
import { statusFromError } from '../errors.js';
import { realtime } from '../realtime.js';

const upload = multer({ storage: multer.memoryStorage() });
export const apiRouter = express.Router();

function bearer(req) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : (req.query.apikey || req.query.api_key || null);
}

function asyncRoute(fn) {
  return (req, res) => Promise.resolve(fn(req, res)).catch((error) => {
    res.status(statusFromError(error)).json({ error: error.message });
  });
}

async function runProject(req, res, secretOnly, callback) {
  const project = await projects.find(req.params.project);
  await keys.authorizeProject(project, bearer(req), secretOnly, req.ip);
  await metrics.track('api_request', project.uid);
  return callback(project);
}

async function runTable(req, res, callback) {
  const project = await projects.find(req.params.project);
  await schema.columns(project, req.params.table);
  await keys.authorize(project, req.params.table, req.method, bearer(req), req.ip);
  await metrics.track('api_request', project.uid);
  return callback(project);
}

apiRouter.post('/license/validate', asyncRoute(async (req, res) => {
  const result = await licenses.validate(String(req.body.license_key || '').trim(), req.body.system_name || null);
  res.status(result.valid ? 200 : 403).json(result);
}));

apiRouter.post('/license/use', asyncRoute(async (req, res) => {
  const result = await licenses.use(String(req.body.license_key || '').trim());
  res.status(result.valid ? 200 : 403).json(result);
}));

apiRouter.post('/license/connect', asyncRoute(async (req, res) => {
  const key = String(req.body.license_key || '').trim();
  const device = String(req.body.device_id || '').trim();
  if (!key || !device) return res.status(422).json({ error: 'license_key and device_id are required.' });
  const check = await licenses.validate(key);
  if (!check.valid) return res.status(403).json(check);
  const result = await licenses.registerDevice(key, device);
  const license = await licenses.findByKey(key);
  res.json({
    success: result.success,
    device_id: device,
    device_registered: result.device_registered || false,
    devices: license.dispositivos || [],
    max_devices: Number(license.max_uses),
    data: license
  });
}));

apiRouter.get('/license/info', asyncRoute(async (req, res) => {
  const license = await licenses.findByKey(String(req.query.license_key || '').trim());
  res.json({ data: license });
}));

apiRouter.post('/license/info', asyncRoute(async (req, res) => {
  const license = await licenses.findByKey(String(req.body.license_key || '').trim());
  res.json({ data: license });
}));

apiRouter.post('/project/create', asyncRoute(async (req, res) => {
  const project = await projects.create(req.body);
  const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const license = await licenses.create(project.uid, {
    system_name: req.body.system_name || project.name,
    tipo: 'trial',
    expires_at: expires,
    max_uses: 1,
    nombre: req.body.nombre || req.body.name || '',
    project_url: `${req.app.locals.appUrl}/api/${project.uid}`,
    public_key: project.public_key,
    secret_key: project.secret_key
  });
  res.status(201).json({ data: { project, license } });
}));

apiRouter.get('/:project/health', asyncRoute(async (req, res) => runProject(req, res, false, async (project) => {
  res.json({ status: 'ok', data: { project_uid: project.uid, project_name: project.name, tables: (await schema.tables(project)).length } });
})));

apiRouter.delete('/:project', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  await projects.delete(project.uid);
  res.json({ data: { deleted: true, project_uid: project.uid } });
})));

apiRouter.get('/:project/schema', asyncRoute(async (req, res) => runProject(req, res, false, async (project) => {
  const tables = await schema.tables(project);
  const data = {};
  for (const table of tables) {
    data[table.name] = { count: table.count, columns: await schema.columns(project, table.name) };
  }
  res.json({ data });
})));

apiRouter.get('/:project/schema/tables', asyncRoute(async (req, res) => runProject(req, res, false, async (project) => {
  res.json({ data: await schema.tables(project) });
})));

apiRouter.get('/:project/schema/tables/:table', asyncRoute(async (req, res) => runProject(req, res, false, async (project) => {
  res.json({ data: await schema.columns(project, req.params.table) });
})));

apiRouter.post('/:project/schema/tables/batch', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  const definitions = req.body.tables || [];
  if (!Array.isArray(definitions) || definitions.length > 100) return res.status(422).json({ error: 'Provide an array containing at most 100 tables.' });
  const existing = new Set((await schema.tables(project)).map((t) => t.name));
  let created = 0;
  let skipped = 0;
  let columnsCreated = 0;
  const errors = [];
  for (const def of definitions) {
    const name = String(def.name || '');
    try {
      const fields = Array.isArray(def.columns) ? def.columns.filter((f) => !['id', 'uid', 'created_at', 'updated_at'].includes(f.name)) : [];
      if (existing.has(name)) {
        const remote = new Set((await schema.columns(project, name)).map((c) => c.name));
        for (const field of fields) {
          if (!field.name || remote.has(field.name)) continue;
          await schema.addColumn(project, name, field);
          columnsCreated += 1;
        }
        skipped += 1;
      } else {
        await schema.createTable(project, name, fields);
        await webhooks.dispatch('table.created', project, name, null);
        existing.add(name);
        created += 1;
      }
    } catch (error) {
      errors.push({ table: name, error: error.message });
    }
  }
  res.status(errors.length ? 207 : 200).json({ data: {
    created,
    skipped,
    columns_created: columnsCreated,
    failed: errors.length,
    errors,
    message: `${created} created, ${skipped} already existed, ${columnsCreated} columns added, ${errors.length} failed.`
  } });
})));

apiRouter.delete('/:project/schema/tables', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  let deleted = 0;
  for (const table of await schema.tables(project)) {
    await schema.dropTable(project, table.name);
    await webhooks.dispatch('table.deleted', project, table.name, null);
    deleted += 1;
  }
  res.json({ data: { deleted } });
})));

apiRouter.get('/:project/sync', asyncRoute(async (req, res) => runProject(req, res, false, async (project) => {
  const since = String(req.query.since || '');
  if (!since) return res.status(422).json({ error: 'since parameter is required (ISO datetime).' });
  const changes = {};
  for (const table of await schema.tables(project)) {
    const updated = await records.modified(project, table.name, since);
    if (updated.length) changes[table.name] = { updated, deleted: [] };
  }
  const deleted = await logs.deletedSince(project.uid, since);
  for (const [table, items] of Object.entries(deleted)) {
    changes[table] = changes[table] || { updated: [], deleted: [] };
    changes[table].deleted = items;
  }
  res.json({ changes, server_time: new Date().toISOString() });
})));

apiRouter.post('/:project/backups', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.status(201).json({ data: await backups.create(project) });
})));

apiRouter.get('/:project/backups', asyncRoute(async (req, res) => runProject(req, res, false, async (project) => {
  res.json({ data: await backups.all(project.uid) });
})));

apiRouter.get('/:project/backups/:uid/download', asyncRoute(async (req, res) => runProject(req, res, true, async () => {
  const project = await projects.find(req.params.project);
  const backup = (await backups.all(project.uid)).find((item) => item.uid === req.params.uid);
  if (!backup || !fs.existsSync(backup.file_path)) return res.status(404).json({ error: 'Backup not found.' });
  res.download(backup.file_path);
})));

apiRouter.delete('/:project/backups/:uid', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  await backups.delete(project, req.params.uid);
  res.json({ data: { deleted: true, uid: req.params.uid } });
})));

apiRouter.post('/:project/backups/:uid/restore', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  await backups.restore(project, req.params.uid);
  res.json({ data: { restored: true, uid: req.params.uid } });
})));

apiRouter.get('/:project/licenses', asyncRoute(async (req, res) => runProject(req, res, false, async (project) => {
  res.json({ data: await licenses.all(project.uid) });
})));

apiRouter.post('/:project/licenses', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  const license = await licenses.create(project.uid, req.body);
  await webhooks.dispatch('license.created', project, 'licenses', license);
  res.json({ data: license });
})));

apiRouter.get('/:project/licenses/:uid', asyncRoute(async (req, res) => runProject(req, res, false, async () => {
  res.json({ data: await licenses.find(req.params.uid) });
})));

apiRouter.put('/:project/licenses/:uid', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  const license = await licenses.update(req.params.uid, req.body);
  await webhooks.dispatch('license.updated', project, 'licenses', license);
  res.json({ data: license });
})));

apiRouter.get('/:project/licenses/:uid/devices', asyncRoute(async (req, res) => runProject(req, res, false, async () => {
  const license = await licenses.find(req.params.uid);
  const devices = Array.isArray(license.dispositivos) ? license.dispositivos : [];
  res.json({ data: { devices, count: devices.length, max_devices: Number(license.max_uses) } });
})));

apiRouter.post('/:project/licenses/:uid/authorize-device', asyncRoute(async (req, res) => runProject(req, res, true, async () => {
  res.json({ data: { devices: (await licenses.authorizeDevice(req.params.uid, String(req.body.device_id || ''))).dispositivos || [] } });
})));

apiRouter.post('/:project/licenses/:uid/block-device', asyncRoute(async (req, res) => runProject(req, res, true, async () => {
  const license = await licenses.blockDevice(req.params.uid, String(req.body.device_id || ''));
  res.json({ data: { devices: license.dispositivos || [], blocked: license.equipos_no_autorizados || [] } });
})));

apiRouter.post('/:project/licenses/:uid/status', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  const license = await licenses.setStatus(req.params.uid, req.body.status || 'active');
  await webhooks.dispatch('license.status_changed', project, 'licenses', license);
  res.json({ data: license });
})));

apiRouter.delete('/:project/licenses/:uid', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  const license = await licenses.find(req.params.uid);
  await licenses.delete(req.params.uid);
  await webhooks.dispatch('license.deleted', project, 'licenses', license);
  res.json({ data: { deleted: true } });
})));

apiRouter.post('/:project/storage/upload', upload.single('file'), asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.status(201).json({ data: await storage.upload(project, req.file, req.body.directory || req.query.directory || '/') });
})));

apiRouter.get('/:project/storage/files', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.json({ data: await storage.all(project, req.query.directory || null) });
})));

apiRouter.get('/:project/storage/:uid', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.project);
  const file = await storage.find(project, req.params.uid);
  if (!fs.existsSync(file.path)) return res.status(404).json({ error: 'File not found.' });
  res.setHeader('Content-Type', file.mime_type);
  res.setHeader('Content-Length', file.size);
  res.setHeader('Content-Disposition', `inline; filename="${String(file.original_name).replaceAll('"', '')}"`);
  fs.createReadStream(file.path).pipe(res);
}));

apiRouter.delete('/:project/storage/:uid', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  await storage.delete(project, req.params.uid);
  res.json({ message: 'File deleted.' });
})));

apiRouter.get('/:project/realtime', asyncRoute(async (req, res) => {
  const project = await projects.find(req.params.project);
  await keys.authorizeProject(project, bearer(req), false, req.ip);
  await metrics.track('realtime_connection', project.uid);
  const eventType = String(req.query.event || req.query.eventType || '').toUpperCase();
  const fullPayload = ['1', 'true', 'yes'].includes(String(req.query.full || '').toLowerCase()) || String(req.query.payload || '').toLowerCase() === 'full';
  realtime.subscribe(req, res, project.uid, req.query.table || null, {
    eventType: ['INSERT', 'UPDATE', 'DELETE'].includes(eventType) ? eventType : null,
    changesOnly: !fullPayload
  });
}));

apiRouter.post('/:project/sql', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.json({ data: await sql.execute(project, req.body.sql) });
})));

apiRouter.get('/:project/migrations', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.json({ data: await migrations.all(project) });
})));

apiRouter.post('/:project/migrations', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.status(201).json({ data: await migrations.apply(project, req.body) });
})));

apiRouter.post('/:project/migrations/rollback', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.json({ data: await migrations.rollback(project, req.body.uid || null) });
})));

apiRouter.get('/:project/functions', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.json({ data: await functions.all(project) });
})));

apiRouter.post('/:project/functions', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.status(201).json({ data: await functions.create(project, req.body) });
})));

apiRouter.post('/:project/functions/:name/invoke', asyncRoute(async (req, res) => runProject(req, res, false, async (project) => {
  res.json({ data: await functions.run(project, req.params.name, req.body) });
})));

apiRouter.get('/:project/database/connections', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.json({ data: await databaseBridge.all(project.uid) });
})));

apiRouter.post('/:project/database/connections', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.status(201).json({ data: await databaseBridge.create(project.uid, req.body) });
})));

apiRouter.post('/:project/database/connections/:connection/test', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.json({ data: await databaseBridge.test(project.uid, req.params.connection) });
})));

apiRouter.delete('/:project/database/connections/:connection', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  await databaseBridge.delete(project.uid, req.params.connection);
  res.json({ data: { deleted: true } });
})));

apiRouter.post('/:project/database/transfer', asyncRoute(async (req, res) => runProject(req, res, true, async (project) => {
  res.json({ data: await databaseBridge.transfer(project, req.body.connection_uid, req.body.table || '') });
})));

apiRouter.post('/:project/:table/upsert', asyncRoute(async (req, res) => runTable(req, res, async (project) => {
  res.json({ data: await records.upsert(project, req.params.table, req.body.rows || req.body) });
})));

apiRouter.get('/:project/:table/export', asyncRoute(async (req, res) => runTable(req, res, async (project) => {
  const format = req.query.format === 'csv' ? 'csv' : 'json';
  const body = transfer.export(await records.all(project, req.params.table), format);
  res.setHeader('Content-Type', format === 'csv' ? 'text/csv' : 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.table}.${format}"`);
  res.send(body);
})));

apiRouter.get('/:project/:table/sync', asyncRoute(async (req, res) => runTable(req, res, async (project) => {
  res.json({ data: await records.modified(project, req.params.table, String(req.query.from || ''), req.query.to || null) });
})));

apiRouter.get('/:project/:table/modified-since', asyncRoute(async (req, res) => runTable(req, res, async (project) => {
  res.json({ data: await records.modified(project, req.params.table, String(req.query.since || '')) });
})));

apiRouter.post('/:project/:table/bulk', asyncRoute(async (req, res) => runTable(req, res, async (project) => {
  res.status(201).json(await records.bulk(project, req.params.table, req.body));
})));

apiRouter.get('/:project/:table', asyncRoute(async (req, res) => runTable(req, res, async (project) => {
  res.json(await records.paginate(project, req.params.table, req.query));
})));

apiRouter.post('/:project/:table', asyncRoute(async (req, res) => runTable(req, res, async (project) => {
  const record = await records.create(project, req.params.table, req.body);
  await webhooks.dispatch('record.created', project, req.params.table, record);
  res.status(201).json({ data: record });
})));

apiRouter.delete('/:project/:table', asyncRoute(async (req, res) => runTable(req, res, async (project) => {
  await schema.truncate(project, req.params.table);
  await webhooks.dispatch('table.truncated', project, req.params.table, null);
  res.json({ message: 'Table emptied.', images_deleted: 0 });
})));

apiRouter.get('/:project/:table/:uid', asyncRoute(async (req, res) => runTable(req, res, async (project) => {
  res.json({ data: await records.find(project, req.params.table, req.params.uid) });
})));

apiRouter.put('/:project/:table/:uid', asyncRoute(async (req, res) => runTable(req, res, async (project) => {
  const record = await records.update(project, req.params.table, req.params.uid, req.body);
  await webhooks.dispatch('record.updated', project, req.params.table, record);
  res.json({ data: record });
})));

apiRouter.delete('/:project/:table/:uid', asyncRoute(async (req, res) => runTable(req, res, async (project) => {
  const record = await records.find(project, req.params.table, req.params.uid);
  await records.delete(project, req.params.table, req.params.uid);
  await webhooks.dispatch('record.deleted', project, req.params.table, record);
  res.json({ message: 'Record deleted.', images_deleted: 0 });
})));
