import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { realtime } from '../realtime.js';
import { allowedColumnTypes, apiKey, csv, identifier, now, protectedColumns, quoteIdent, slug, uid } from '../utils.js';

const root = process.cwd();
const storageRoot = path.resolve(root, config.storageDir);
const centralPath = path.resolve(root, config.sqliteDatabase);
const projectConnections = new Map();

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function openSqlite(file) {
  ensureDir(path.dirname(file));
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('journal_mode = WAL');
  db.defaultSafeIntegers(false);
  return db;
}

export const centralDb = openSqlite(centralPath);

function migrateCentral(db = centralDb) {
  db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dashboard_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT UNIQUE NOT NULL,
  user_uid TEXT NOT NULL,
  csrf_token TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dashboard_sessions_user ON dashboard_sessions(user_uid);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  description TEXT,
  database_path TEXT NOT NULL,
  public_key TEXT UNIQUE NOT NULL,
  secret_key TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL,
  project_uid TEXT,
  user_uid TEXT,
  action TEXT NOT NULL,
  table_name TEXT,
  record_uid TEXT,
  old_data TEXT,
  new_data TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_project_created ON project_logs(project_uid, created_at DESC);
CREATE TABLE IF NOT EXISTS backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL,
  project_uid TEXT NOT NULL,
  file_path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS webhooks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL,
  project_uid TEXT NOT NULL,
  event TEXT NOT NULL,
  url TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_limits (
  api_key_hash TEXT NOT NULL,
  bucket TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(api_key_hash, bucket)
);
CREATE TABLE IF NOT EXISTS external_connections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL,
  project_uid TEXT NOT NULL REFERENCES projects(uid) ON DELETE CASCADE,
  name TEXT NOT NULL,
  driver TEXT NOT NULL DEFAULT 'mysql',
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 3306,
  database_name TEXT NOT NULL,
  username TEXT NOT NULL,
  password_encrypted TEXT NOT NULL,
  charset TEXT NOT NULL DEFAULT 'utf8mb4',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_external_connections_project ON external_connections(project_uid);
CREATE TABLE IF NOT EXISTS licenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL,
  project_uid TEXT NOT NULL REFERENCES projects(uid) ON DELETE CASCADE,
  system_name TEXT NOT NULL,
  license_key TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  max_uses INTEGER NOT NULL DEFAULT 0,
  current_uses INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  metadata TEXT,
  project_url TEXT,
  public_key TEXT,
  secret_key TEXT,
  almacen TEXT,
  nombre TEXT,
  link TEXT,
  token TEXT,
  tipo TEXT,
  dispositivos TEXT,
  ultimopago TEXT,
  proximopago TEXT,
  precio TEXT,
  encargado TEXT,
  telefono TEXT,
  email TEXT,
  direccion TEXT,
  usuario TEXT,
  identificadordb TEXT,
  role_key TEXT,
  equipos_no_autorizados TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_licenses_project ON licenses(project_uid);
CREATE INDEX IF NOT EXISTS idx_licenses_key ON licenses(license_key);
CREATE TABLE IF NOT EXISTS _metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_uid TEXT,
  metric TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 1,
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_metrics_project ON _metrics(project_uid, metric, recorded_at);
`);
}

function passwordHash(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(String(password), salt, 120000, 32, 'sha256').toString('hex');
  return `pbkdf2_sha256$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const [algo, salt, expected] = String(stored || '').split('$');
  if (algo !== 'pbkdf2_sha256' || !salt || !expected) return false;
  const actual = passwordHash(password, salt).split('$')[2];
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function initializeProjectDb(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS _system_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL,
  event TEXT NOT NULL,
  payload TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS _system_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  path TEXT NOT NULL,
  url TEXT NOT NULL,
  directory TEXT NOT NULL DEFAULT '/',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS _system_settings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT UNIQUE NOT NULL,
  value TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS _system_table_settings (
  table_name TEXT PRIMARY KEY,
  access_mode TEXT NOT NULL DEFAULT 'private',
  visible_columns TEXT,
  editable_columns TEXT,
  soft_delete INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS _system_foreign_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_name TEXT NOT NULL,
  column_name TEXT NOT NULL,
  ref_table TEXT NOT NULL,
  ref_column TEXT NOT NULL,
  on_delete TEXT NOT NULL DEFAULT 'CASCADE',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS _system_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  up_sql TEXT NOT NULL,
  down_sql TEXT,
  applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS _system_functions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  code TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`);
}

migrateCentral();
for (const dir of [storageRoot, path.join(storageRoot, 'projects'), path.join(storageRoot, 'uploads'), path.join(storageRoot, 'backups')]) {
  ensureDir(dir);
}

function projectDb(project) {
  const dbPath = project.database_path || project.databasePath;
  if (!projectConnections.has(dbPath)) {
    const db = openSqlite(dbPath);
    initializeProjectDb(db);
    projectConnections.set(dbPath, db);
  }
  return projectConnections.get(dbPath);
}

function normalizeRow(row) {
  if (!row) return row;
  return Object.fromEntries(Object.entries(row).map(([k, v]) => {
    if ((k === 'dispositivos' || k === 'equipos_no_autorizados' || k === 'metadata') && typeof v === 'string' && v !== '') {
      try { return [k, JSON.parse(v)]; } catch { return [k, v]; }
    }
    return [k, v];
  }));
}

export class LogService {
  async write(action, projectUid = null, tableName = null, recordUid = null, oldData = null, newData = null, meta = {}) {
    centralDb.prepare(`INSERT INTO project_logs
      (uid,project_uid,user_uid,action,table_name,record_uid,old_data,new_data,ip_address,user_agent,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      uid('log_'), projectUid, meta.userUid || null, action, tableName, recordUid,
      oldData == null ? null : JSON.stringify(oldData), newData == null ? null : JSON.stringify(newData),
      meta.ip || null, meta.userAgent || null, now()
    );
  }

  async recent(projectUid = null, limit = 50) {
    return projectUid
      ? centralDb.prepare('SELECT * FROM project_logs WHERE project_uid = ? ORDER BY created_at DESC LIMIT ?').all(projectUid, limit)
      : centralDb.prepare('SELECT * FROM project_logs ORDER BY created_at DESC LIMIT ?').all(limit);
  }

  async deletedSince(projectUid, since) {
    const rows = centralDb.prepare(`SELECT table_name, record_uid, old_data, created_at
      FROM project_logs WHERE project_uid = ? AND action = 'record.deleted' AND created_at >= ? ORDER BY created_at`).all(projectUid, since);
    return rows.reduce((acc, row) => {
      acc[row.table_name] ||= [];
      acc[row.table_name].push({ uid: row.record_uid, old_data: row.old_data ? JSON.parse(row.old_data) : null, deleted_at: row.created_at });
      return acc;
    }, {});
  }
}

export class AuthService {
  constructor() {
    this.ensureDefaultUser();
  }

  ensureDefaultUser() {
    const count = centralDb.prepare('SELECT COUNT(*) AS count FROM users').get().count;
    if (count > 0) return;
    const stamp = now();
    centralDb.prepare(`INSERT INTO users (uid,name,email,password_hash,role,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?)`).run(
      uid('usr_'),
      'Administrator',
      String(config.dashboardEmail).trim().toLowerCase(),
      passwordHash(config.dashboardPassword),
      'admin',
      stamp,
      stamp
    );
  }

  async login(email, password, meta = {}) {
    const user = centralDb.prepare('SELECT * FROM users WHERE email = ? LIMIT 1').get(String(email || '').trim().toLowerCase());
    if (!user || !verifyPassword(password, user.password_hash)) throw new HttpError(401, 'Invalid email or password.');
    const token = crypto.randomBytes(32).toString('hex');
    const csrf = crypto.randomBytes(24).toString('hex');
    const stamp = now();
    const expires = new Date(Date.now() + config.sessionDays * 24 * 60 * 60 * 1000).toISOString();
    centralDb.prepare(`INSERT INTO dashboard_sessions
      (token_hash,user_uid,csrf_token,ip_address,user_agent,expires_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(hashToken(token), user.uid, csrf, meta.ip || null, meta.userAgent || null, expires, stamp, stamp);
    return { token, csrf, user: this.publicUser(user), expires };
  }

  async session(token) {
    if (!token) return null;
    const row = centralDb.prepare(`SELECT s.*, u.name, u.email, u.role
      FROM dashboard_sessions s JOIN users u ON u.uid = s.user_uid
      WHERE s.token_hash = ? LIMIT 1`).get(hashToken(token));
    if (!row) return null;
    if (row.expires_at <= new Date().toISOString()) {
      centralDb.prepare('DELETE FROM dashboard_sessions WHERE token_hash = ?').run(hashToken(token));
      return null;
    }
    return { token, csrf: row.csrf_token, user: this.publicUser(row) };
  }

  async logout(token) {
    if (token) centralDb.prepare('DELETE FROM dashboard_sessions WHERE token_hash = ?').run(hashToken(token));
  }

  publicUser(user) {
    return { uid: user.uid || user.user_uid, name: user.name, email: user.email, role: user.role };
  }
}

export class ProjectService {
  constructor(logs) { this.logs = logs; }
  async all() { return centralDb.prepare('SELECT * FROM projects ORDER BY id DESC').all(); }
  async find(projectUid) {
    const row = centralDb.prepare('SELECT * FROM projects WHERE uid = ? LIMIT 1').get(projectUid);
    if (!row) throw new HttpError(404, 'Project not found.');
    return row;
  }
  async create(data) {
    const name = String(data.name || '').trim();
    if (!name || name.length > 100) throw new HttpError(422, 'Project name is required and must not exceed 100 characters.');
    const baseSlug = slug(data.slug || name);
    let candidate = baseSlug;
    let suffix = 1;
    while (centralDb.prepare('SELECT 1 FROM projects WHERE slug = ?').get(candidate)) candidate = `${baseSlug}-${++suffix}`;
    const projectUid = uid('prj_');
    const directory = path.join(storageRoot, 'projects', projectUid);
    ensureDir(directory);
    const dbPath = path.join(directory, 'database.sqlite');
    initializeProjectDb(openSqlite(dbPath));
    const stamp = now();
    const project = {
      uid: projectUid,
      name,
      slug: candidate,
      description: String(data.description || '').trim(),
      database_path: dbPath,
      public_key: apiKey('public'),
      secret_key: apiKey('secret'),
      status: 'active',
      created_at: stamp,
      updated_at: stamp
    };
    centralDb.prepare(`INSERT INTO projects
      (uid,name,slug,description,database_path,public_key,secret_key,status,created_at,updated_at)
      VALUES (@uid,@name,@slug,@description,@database_path,@public_key,@secret_key,@status,@created_at,@updated_at)`).run(project);
    await this.logs.write('project.created', project.uid, null, null, null, { name, slug: candidate });
    return this.find(project.uid);
  }
  async regenerateKeys(projectUid) {
    await this.find(projectUid);
    centralDb.prepare('UPDATE projects SET public_key = ?, secret_key = ?, updated_at = ? WHERE uid = ?').run(apiKey('public'), apiKey('secret'), now(), projectUid);
    await this.logs.write('project.keys_regenerated', projectUid);
    return this.find(projectUid);
  }
  async delete(projectUid) {
    const project = await this.find(projectUid);
    centralDb.transaction(() => {
      for (const table of ['webhooks', 'backups', 'project_logs', 'licenses']) centralDb.prepare(`DELETE FROM ${table} WHERE project_uid = ?`).run(projectUid);
      centralDb.prepare('DELETE FROM projects WHERE uid = ?').run(projectUid);
    })();
    const dir = path.dirname(project.database_path);
    if (dir.startsWith(path.join(storageRoot, 'projects'))) fs.rmSync(dir, { recursive: true, force: true });
  }
}

export class SchemaService {
  connection(project) { return projectDb(project); }
  async tables(project) {
    const db = projectDb(project);
    return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY name")
      .all()
      .map((row) => ({ ...row, count: db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdent(row.name)}`).get().count }));
  }
  async columns(project, table) {
    table = identifier(table, 'table name');
    const db = projectDb(project);
    const columns = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all();
    if (!columns.length) throw new HttpError(404, 'Table not found.');
    const indexes = db.prepare(`PRAGMA index_list(${quoteIdent(table)})`).all();
    const indexed = {};
    for (const idx of indexes) {
      for (const col of db.prepare(`PRAGMA index_info(${quoteIdent(idx.name)})`).all()) indexed[col.name] = { unique: !!idx.unique };
    }
    return columns.map((column) => ({
      ...column,
      indexed: !!indexed[column.name],
      unique: indexed[column.name]?.unique || false,
      protected: protectedColumns.includes(column.name)
    }));
  }
  async createTable(project, name, fields = []) {
    name = identifier(name, 'table name');
    if (name.startsWith('_')) throw new HttpError(422, 'Table names beginning with an underscore are reserved.');
    const db = projectDb(project);
    const definitions = ['"id" INTEGER PRIMARY KEY AUTOINCREMENT', '"uid" TEXT UNIQUE NOT NULL', ...fields.map((f) => this.columnDefinition(f)), '"created_at" TEXT NOT NULL', '"updated_at" TEXT NOT NULL'];
    db.transaction(() => {
      db.exec(`CREATE TABLE ${quoteIdent(name)} (${definitions.join(',')})`);
      this.createRequestedIndexes(db, name, fields);
      db.prepare('INSERT INTO _system_table_settings (table_name,access_mode,updated_at) VALUES (?,?,?)').run(name, 'private', now());
    })();
  }
  async addColumn(project, table, field) {
    const db = projectDb(project);
    db.exec(`ALTER TABLE ${quoteIdent(identifier(table, 'table name'))} ADD COLUMN ${this.columnDefinition(field)}`);
    this.createRequestedIndexes(db, table, [field]);
  }
  async dropColumn(project, table, column) {
    table = identifier(table, 'table name');
    column = identifier(column, 'column name');
    if (protectedColumns.includes(column)) throw new HttpError(422, 'Protected columns cannot be removed.');
    projectDb(project).exec(`ALTER TABLE ${quoteIdent(table)} DROP COLUMN ${quoteIdent(column)}`);
  }
  async truncate(project, table) {
    const db = projectDb(project);
    table = identifier(table, 'table name');
    db.prepare(`DELETE FROM ${quoteIdent(table)}`).run();
    db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(table);
  }
  async dropTable(project, table) {
    const db = projectDb(project);
    table = identifier(table, 'table name');
    db.exec(`DROP TABLE ${quoteIdent(table)}`);
    db.prepare('DELETE FROM _system_table_settings WHERE table_name = ?').run(table);
  }
  async accessMode(project, table) {
    return projectDb(project).prepare('SELECT access_mode FROM _system_table_settings WHERE table_name = ?').get(table)?.access_mode || 'private';
  }
  async setAccessMode(project, table, mode) {
    if (!['public_read', 'private', 'secret_only', 'blocked'].includes(mode)) throw new HttpError(422, 'Invalid access mode.');
    projectDb(project).prepare('UPDATE _system_table_settings SET access_mode = ?, updated_at = ? WHERE table_name = ?').run(mode, now(), table);
  }
  async foreignKeys(project, table) {
    return projectDb(project).prepare('SELECT * FROM _system_foreign_keys WHERE table_name = ? ORDER BY id').all(table);
  }
  async relations(project) {
    return projectDb(project).prepare('SELECT * FROM _system_foreign_keys ORDER BY table_name, id').all();
  }
  async addForeignKey(project, table, column, refTable, refColumn = 'id', onDelete = 'CASCADE') {
    projectDb(project).prepare('INSERT INTO _system_foreign_keys (table_name,column_name,ref_table,ref_column,on_delete,created_at) VALUES (?,?,?,?,?,?)')
      .run(identifier(table), identifier(column), identifier(refTable), identifier(refColumn), onDelete, now());
  }
  async dropForeignKey(project, table, column) {
    projectDb(project).prepare('DELETE FROM _system_foreign_keys WHERE table_name = ? AND column_name = ?').run(table, column);
  }
  columnDefinition(field) {
    const name = identifier(field.name, 'column name');
    if (protectedColumns.includes(name) || name.startsWith('_')) throw new HttpError(422, 'That column name is reserved.');
    const type = String(field.type || 'TEXT').toUpperCase();
    if (!allowedColumnTypes.includes(type)) throw new HttpError(422, 'Unsupported column type.');
    const sqlType = ['INTEGER', 'BOOLEAN'].includes(type) ? 'INTEGER' : type === 'REAL' ? 'REAL' : 'TEXT';
    let def = `${quoteIdent(name)} ${sqlType}`;
    if (field.required) def += ' NOT NULL';
    if (Object.hasOwn(field, 'default') && field.default !== '') def += typeof field.default === 'number' && sqlType !== 'TEXT' ? ` DEFAULT ${field.default}` : ` DEFAULT '${String(field.default).replaceAll("'", "''")}'`;
    return def;
  }
  createRequestedIndexes(db, table, fields) {
    for (const field of fields) {
      if (!field.indexed && !field.unique) continue;
      const column = identifier(field.name, 'column name');
      db.exec(`CREATE ${field.unique ? 'UNIQUE ' : ''}INDEX ${quoteIdent(identifier(`idx_${table}_${column}`, 'index name'))} ON ${quoteIdent(table)} (${quoteIdent(column)})`);
    }
  }
}

export class RecordService {
  constructor(schema, logs) { this.schema = schema; this.logs = logs; }
  async columnNames(project, table) { return (await this.schema.columns(project, table)).map((c) => c.name); }
  async paginate(project, table, query) {
    const db = projectDb(project);
    const columns = await this.columnNames(project, table);
    table = identifier(table, 'table name');
    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(query.limit || 25)));
    const where = [];
    const params = [];
    const search = String(query.search || '').trim();
    if (search) {
      const searchable = columns.filter((c) => c !== 'id');
      where.push(`(${searchable.map((c) => `CAST(${quoteIdent(c)} AS TEXT) LIKE ?`).join(' OR ')})`);
      params.push(...searchable.map(() => `%${search}%`));
    }
    for (const [key, value] of Object.entries(query)) {
      if (key.startsWith('filter_') && columns.includes(key.slice(7))) {
        where.push(`${quoteIdent(key.slice(7))} = ?`);
        params.push(value);
      }
    }
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const orderBy = columns.includes(query.order_by) ? query.order_by : 'id';
    const dir = String(query.order_dir || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const total = db.prepare(`SELECT COUNT(*) AS total FROM ${quoteIdent(table)}${whereSql}`).get(...params).total;
    const data = db.prepare(`SELECT * FROM ${quoteIdent(table)}${whereSql} ORDER BY ${quoteIdent(orderBy)} ${dir} LIMIT ? OFFSET ?`).all(...params, limit, (page - 1) * limit);
    return { data, meta: { page, limit, total, pages: Math.ceil(total / limit) } };
  }
  async find(project, table, recordUid) {
    const row = projectDb(project).prepare(`SELECT * FROM ${quoteIdent(identifier(table, 'table name'))} WHERE uid = ? LIMIT 1`).get(recordUid);
    if (!row) throw new HttpError(404, 'Record not found.');
    return row;
  }
  async all(project, table) {
    await this.schema.columns(project, table);
    return projectDb(project).prepare(`SELECT * FROM ${quoteIdent(identifier(table, 'table name'))} ORDER BY id ASC`).all();
  }
  async sanitize(project, table, data, creating) {
    const columns = await this.columnNames(project, table);
    const allowed = new Set(creating ? columns.filter((c) => c !== 'id') : columns.filter((c) => !['id', 'uid', 'created_at'].includes(c)));
    const clean = {};
    for (const [key, value] of Object.entries(data || {})) {
      if (key.startsWith('_')) continue;
      if (!allowed.has(key)) throw new HttpError(422, `Unknown fields: ${key}`);
      clean[key] = typeof value === 'object' && value !== null ? JSON.stringify(value) : value;
    }
    return clean;
  }
  async create(project, table, data) {
    const db = projectDb(project);
    table = identifier(table, 'table name');
    data = await this.sanitize(project, table, data, true);
    const stamp = now();
    data.uid ||= uid('rec_');
    data.created_at ||= stamp;
    data.updated_at ||= stamp;
    const cols = Object.keys(data);
    db.prepare(`INSERT INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(data));
    const record = await this.find(project, table, data.uid);
    await this.logs.write('record.created', project.uid, table, data.uid, null, record);
    realtime.emit({ eventType: 'INSERT', project_uid: project.uid, table, new: record });
    return record;
  }
  async update(project, table, recordUid, data) {
    const old = await this.find(project, table, recordUid);
    table = identifier(table, 'table name');
    data = await this.sanitize(project, table, data, false);
    data.updated_at ||= now();
    const cols = Object.keys(data);
    if (cols.length) projectDb(project).prepare(`UPDATE ${quoteIdent(table)} SET ${cols.map((c) => `${quoteIdent(c)} = ?`).join(',')} WHERE uid = ?`).run(...Object.values(data), recordUid);
    const record = await this.find(project, table, recordUid);
    await this.logs.write('record.updated', project.uid, table, recordUid, old, record);
    realtime.emit({ eventType: 'UPDATE', project_uid: project.uid, table, old, new: record });
    return record;
  }
  async delete(project, table, recordUid) {
    const old = await this.find(project, table, recordUid);
    projectDb(project).prepare(`DELETE FROM ${quoteIdent(identifier(table, 'table name'))} WHERE uid = ?`).run(recordUid);
    await this.logs.write('record.deleted', project.uid, table, recordUid, old, null);
    realtime.emit({ eventType: 'DELETE', project_uid: project.uid, table, old });
  }
  async bulk(project, table, rows) {
    if (!Array.isArray(rows) || rows.length > 1000) throw new HttpError(422, 'A bulk request may contain at most 1000 rows.');
    let inserted = 0; const errors = [];
    for (const [index, row] of rows.entries()) { try { await this.create(project, table, row); inserted++; } catch (e) { errors.push({ row: index, error: e.message }); } }
    return { inserted, failed: errors.length, errors };
  }
  async upsert(project, table, rows) {
    if (!Array.isArray(rows) || rows.length > 1000) throw new HttpError(422, 'An upsert request may contain at most 1000 rows.');
    let inserted = 0; let updated = 0; const errors = [];
    for (const [index, row] of rows.entries()) {
      try {
        if (!row.uid) throw new HttpError(422, 'Each row must contain a uid.');
        try { await this.find(project, table, row.uid); await this.update(project, table, row.uid, row); updated++; }
        catch (e) { if (e.status !== 404) throw e; await this.create(project, table, row); inserted++; }
      } catch (e) { errors.push({ row: index, error: e.message }); }
    }
    return { inserted, updated, failed: errors.length, errors };
  }
  async modified(project, table, from, to = null) {
    const params = [from || '2000-01-01 00:00:00'];
    let sql = `SELECT * FROM ${quoteIdent(identifier(table, 'table name'))} WHERE updated_at >= ?`;
    if (to) { sql += ' AND updated_at <= ?'; params.push(to); }
    return projectDb(project).prepare(`${sql} ORDER BY updated_at ASC`).all(...params);
  }
  async deleteBulk(project, table, uids) {
    let deleted = 0; const errors = [];
    for (const recordUid of uids) { try { await this.delete(project, table, recordUid); deleted++; } catch (e) { errors.push({ uid: recordUid, error: e.message }); } }
    return { deleted, failed: errors.length, errors };
  }
}

export class ApiKeyService {
  constructor(schema) { this.schema = schema; }
  rateLimit(key) {
    const keyHash = hashToken(key || 'anonymous');
    const bucket = new Date().toISOString().slice(0, 16);
    const current = centralDb.prepare('SELECT hits FROM rate_limits WHERE api_key_hash = ? AND bucket = ?').get(keyHash, bucket);
    if (current?.hits >= config.rateLimitPerMinute) throw new HttpError(429, 'Rate limit exceeded.');
    centralDb.prepare(`INSERT INTO rate_limits (api_key_hash,bucket,hits) VALUES (?,?,1)
      ON CONFLICT(api_key_hash,bucket) DO UPDATE SET hits = hits + 1`).run(keyHash, bucket);
  }
  async authorize(project, table, method, key) {
    this.rateLimit(key);
    const mode = await this.schema.accessMode(project, table);
    if (mode === 'blocked') throw new HttpError(403, 'This table API is blocked.');
    const role = key === project.secret_key ? 'secret' : key === project.public_key ? 'public' : 'anonymous';
    const read = ['GET', 'HEAD'].includes(method);
    const allowed = mode === 'public_read' ? read || role === 'secret' : mode === 'secret_only' ? role === 'secret' : role === 'secret' || (read && role === 'public');
    if (!allowed) throw new HttpError(401, 'A valid API key with sufficient permissions is required.');
    return role;
  }
  async authorizeProject(project, key, secretOnly = false) {
    this.rateLimit(key);
    const role = key === project.secret_key ? 'secret' : key === project.public_key ? 'public' : 'anonymous';
    if (role === 'anonymous' || (secretOnly && role !== 'secret')) throw new HttpError(401, secretOnly ? 'Secret key required.' : 'A valid project API key is required.');
    return role;
  }
}

const licenseExtra = ['almacen','nombre','link','token','tipo','dispositivos','ultimopago','proximopago','precio','encargado','telefono','email','direccion','usuario','identificadordb','role_key','equipos_no_autorizados'];

export class LicenseService {
  constructor(logs) { this.logs = logs; }
  async all(projectUid) { return centralDb.prepare('SELECT * FROM licenses WHERE project_uid = ? ORDER BY id DESC').all(projectUid).map(normalizeRow); }
  async find(licenseUid) {
    const row = centralDb.prepare('SELECT * FROM licenses WHERE uid = ? LIMIT 1').get(licenseUid);
    if (!row) throw new HttpError(404, 'License not found.');
    return normalizeRow(row);
  }
  async findByKey(key) {
    const row = centralDb.prepare('SELECT l.*, p.name AS project_name FROM licenses l JOIN projects p ON p.uid = l.project_uid WHERE l.license_key = ? LIMIT 1').get(key);
    if (!row) throw new HttpError(404, 'License not found.');
    return normalizeRow(row);
  }
  async create(projectUid, data) {
    const systemName = String(data.system_name || '').trim();
    if (!systemName) throw new HttpError(422, 'System name is required.');
    const raw = crypto.randomBytes(8).toString('hex').toUpperCase();
    const licenseKey = String(data.license_key || '').trim() || `${raw.slice(0,5)}-${raw.slice(5,10)}-${raw.slice(10,15)}`;
    const stamp = now();
    const row = {
      uid: uid('lic_'), project_uid: projectUid, system_name: systemName, license_key: licenseKey, status: 'active',
      max_uses: Math.max(0, Number(data.max_uses || 0)), current_uses: 0, expires_at: data.expires_at || null,
      metadata: data.metadata ? JSON.stringify(data.metadata) : null, project_url: data.project_url || '', public_key: data.public_key || '', secret_key: data.secret_key || '',
      created_at: stamp, updated_at: stamp
    };
    for (const f of licenseExtra) row[f] = typeof data[f] === 'object' ? JSON.stringify(data[f]) : String(data[f] ?? (['dispositivos','equipos_no_autorizados'].includes(f) ? '[]' : ''));
    const cols = Object.keys(row);
    centralDb.prepare(`INSERT INTO licenses (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(row));
    return this.find(row.uid);
  }
  async update(licenseUid, data) {
    await this.find(licenseUid);
    const fields = ['system_name','max_uses','expires_at','metadata',...licenseExtra].filter((f) => Object.hasOwn(data, f));
    if (!fields.length) return this.find(licenseUid);
    const values = fields.map((f) => typeof data[f] === 'object' ? JSON.stringify(data[f]) : data[f]);
    centralDb.prepare(`UPDATE licenses SET ${fields.map((f) => `${f} = ?`).join(',')}, updated_at = ? WHERE uid = ?`).run(...values, now(), licenseUid);
    return this.find(licenseUid);
  }
  async setStatus(licenseUid, status) {
    if (!['active', 'blocked', 'cancelled', 'expired', 'suspended'].includes(status)) throw new HttpError(422, 'Invalid license status.');
    centralDb.prepare('UPDATE licenses SET status = ?, updated_at = ? WHERE uid = ?').run(status, now(), licenseUid);
    return this.find(licenseUid);
  }
  async delete(licenseUid) { centralDb.prepare('DELETE FROM licenses WHERE uid = ?').run(licenseUid); }
  async resetUses(licenseUid) {
    centralDb.prepare("UPDATE licenses SET current_uses = 0, dispositivos = '[]', equipos_no_autorizados = '[]', updated_at = ? WHERE uid = ?").run(now(), licenseUid);
    return this.find(licenseUid);
  }
  async validate(key, systemName = null) {
    let lic; try { lic = await this.findByKey(key); } catch { return { valid: false, error: 'License key not found.' }; }
    if (lic.status === 'blocked') return { valid: false, error: 'License is blocked.', license: lic };
    if (lic.status === 'cancelled') return { valid: false, error: 'License is cancelled.', license: lic };
    if (lic.status === 'suspended') return { valid: false, error: 'License is suspended.', license: lic };
    if (lic.status === 'expired') return { valid: false, error: 'License has expired.', license: lic };
    if (lic.expires_at && lic.expires_at < now()) return { valid: false, error: 'License has expired.', license: await this.setStatus(lic.uid, 'expired') };
    if (lic.max_uses > 0 && lic.current_uses >= lic.max_uses) return { valid: false, error: 'License usage limit reached.', license: lic };
    if (systemName && lic.system_name !== systemName) return { valid: false, error: 'License is not valid for this system.', license: lic };
    return { valid: true, license: lic, project_url: lic.project_url, public_key: lic.public_key, secret_key: lic.secret_key };
  }
  async use(key) { const r = await this.validate(key); if (r.valid) { centralDb.prepare('UPDATE licenses SET current_uses = current_uses + 1, updated_at = ? WHERE license_key = ?').run(now(), key); r.license = await this.find(r.license.uid); } return r; }
  async registerDevice(key, deviceId) {
    const lic = await this.findByKey(key);
    const devices = Array.isArray(lic.dispositivos) ? lic.dispositivos : [];
    const blocked = Array.isArray(lic.equipos_no_autorizados) ? lic.equipos_no_autorizados : [];
    if (blocked.includes(deviceId)) return { success: false, error: 'Device is not authorized.', device_blocked: true };
    if (devices.includes(deviceId)) return { success: true, device_registered: true, device_id: deviceId };
    if (lic.max_uses > 0 && devices.length >= lic.max_uses) { blocked.push(deviceId); await this.update(lic.uid, { equipos_no_autorizados: blocked }); return { success: false, error: 'Maximum devices reached. Device has been blocked.', device_blocked: true }; }
    devices.push(deviceId); centralDb.prepare('UPDATE licenses SET dispositivos = ?, current_uses = current_uses + 1, updated_at = ? WHERE license_key = ?').run(JSON.stringify(devices), now(), key);
    return { success: true, device_registered: true, device_id: deviceId, devices_count: devices.length, max_devices: lic.max_uses, license: await this.find(lic.uid) };
  }
  async authorizeDevice(licenseUid, deviceId) { const lic = await this.find(licenseUid); const devices = Array.isArray(lic.dispositivos) ? lic.dispositivos : []; if (!devices.includes(deviceId)) devices.push(deviceId); await this.update(licenseUid, { dispositivos: devices, equipos_no_autorizados: (lic.equipos_no_autorizados || []).filter((d) => d !== deviceId) }); return this.find(licenseUid); }
  async blockDevice(licenseUid, deviceId) { const lic = await this.find(licenseUid); const devices = (Array.isArray(lic.dispositivos) ? lic.dispositivos : []).filter((d) => d !== deviceId); const blocked = Array.isArray(lic.equipos_no_autorizados) ? lic.equipos_no_autorizados : []; if (!blocked.includes(deviceId)) blocked.push(deviceId); await this.update(licenseUid, { dispositivos: devices, equipos_no_autorizados: blocked }); return this.find(licenseUid); }
}

export class StorageService {
  async all(project, directory = null) {
    return directory
      ? projectDb(project).prepare('SELECT * FROM _system_files WHERE directory = ? ORDER BY id DESC').all(directory)
      : projectDb(project).prepare('SELECT * FROM _system_files ORDER BY id DESC').all();
  }
  async find(project, fileUid) {
    const row = projectDb(project).prepare('SELECT * FROM _system_files WHERE uid = ? LIMIT 1').get(fileUid);
    if (!row) throw new HttpError(404, 'File not found.');
    return row;
  }
  async upload(project, file, directory = '/') {
    if (!file) throw new HttpError(422, 'Select a valid file.');
    if (file.size > config.maxUploadBytes) throw new HttpError(413, `File exceeds the ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB upload limit.`);
    const fileUid = uid('fil_');
    const ext = path.extname(file.originalname).replace(/[^.a-zA-Z0-9]/g, '');
    const stored = `${fileUid}${ext}`;
    const cleanDir = String(directory || '/').replaceAll('\\', '/').split('/').filter((part) => part && part !== '.' && part !== '..').join('/') || '/';
    const dir = cleanDir === '/' ? path.join(storageRoot, 'uploads', project.uid) : path.join(storageRoot, 'uploads', project.uid, cleanDir);
    ensureDir(dir);
    const fullPath = path.join(dir, stored);
    fs.writeFileSync(fullPath, file.buffer);
    const url = `${config.appUrl}/api/${project.uid}/storage/${fileUid}`;
    projectDb(project).prepare('INSERT INTO _system_files (uid,original_name,stored_name,mime_type,size,path,url,directory,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(fileUid, file.originalname, stored, file.mimetype || 'application/octet-stream', file.size, fullPath, url, cleanDir, now());
    return this.find(project, fileUid);
  }
  async clearReferences(project, file) {
    const db = projectDb(project);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\'").all();
    for (const table of tables) {
      const columns = db.prepare(`PRAGMA table_info(${quoteIdent(table.name)})`).all().filter((column) => !protectedColumns.includes(column.name));
      for (const column of columns) {
        db.prepare(`UPDATE ${quoteIdent(table.name)} SET ${quoteIdent(column.name)} = NULL, updated_at = ? WHERE ${quoteIdent(column.name)} IN (?, ?)`).run(now(), file.uid, file.url);
      }
    }
  }
  async delete(project, fileUid) {
    const f = await this.find(project, fileUid);
    await this.clearReferences(project, f);
    if (fs.existsSync(f.path)) fs.unlinkSync(f.path);
    projectDb(project).prepare('DELETE FROM _system_files WHERE uid = ?').run(fileUid);
  }
  async signedOrPublicUrl(file) { return file.url; }
}

export class BackupService {
  async all(projectUid) { return centralDb.prepare('SELECT * FROM backups WHERE project_uid = ? ORDER BY id DESC').all(projectUid); }
  async create(project) {
    const dir = path.join(storageRoot, 'backups', project.uid); ensureDir(dir);
    const backupUid = uid('bak_');
    const target = path.join(dir, `${new Date().toISOString().replace(/[-:T.]/g, '').slice(0,14)}_${backupUid}.sqlite`);
    projectDb(project).prepare(`VACUUM INTO ?`).run(target);
    const size = fs.statSync(target).size;
    centralDb.prepare('INSERT INTO backups (uid,project_uid,file_path,size,created_at) VALUES (?,?,?,?,?)').run(backupUid, project.uid, target, size, now());
    return { uid: backupUid, project_uid: project.uid, file_path: target, size };
  }
  async delete(project, backupUid) { const b = centralDb.prepare('SELECT * FROM backups WHERE uid = ? AND project_uid = ?').get(backupUid, project.uid); if (b?.file_path && fs.existsSync(b.file_path)) fs.unlinkSync(b.file_path); centralDb.prepare('DELETE FROM backups WHERE uid = ? AND project_uid = ?').run(backupUid, project.uid); }
  async restore(project, backupUid) { const b = centralDb.prepare('SELECT * FROM backups WHERE uid = ? AND project_uid = ?').get(backupUid, project.uid); if (!b) throw new HttpError(404, 'Backup not found.'); fs.copyFileSync(b.file_path, project.database_path); }
}

export class WebhookService {
  async all(projectUid) { return centralDb.prepare('SELECT * FROM webhooks WHERE project_uid = ? ORDER BY id DESC').all(projectUid); }
  async create(projectUid, event, url) { centralDb.prepare('INSERT INTO webhooks (uid,project_uid,event,url,is_active,created_at,updated_at) VALUES (?,?,?,?,1,?,?)').run(uid('whk_'), projectUid, event, url, now(), now()); }
  async dispatch(event, project, table, record) {
    const payload = JSON.stringify({ event, project_uid: project.uid, table, record, created_at: now() });
    for (const hook of centralDb.prepare('SELECT url FROM webhooks WHERE project_uid = ? AND event = ? AND is_active = 1').all(project.uid, event)) {
      fetch(hook.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, signal: AbortSignal.timeout(3000) }).catch(() => {});
    }
  }
}

export class MetricsService {
  async track(metric, projectUid = null, value = 1) { centralDb.prepare('INSERT INTO _metrics (project_uid,metric,value,recorded_at) VALUES (?,?,?,?)').run(projectUid, metric, value, now()); }
  async summary(projectUid = null) {
    return projectUid
      ? centralDb.prepare("SELECT metric, SUM(value) AS total FROM _metrics WHERE recorded_at >= datetime('now','-1 day') AND project_uid = ? GROUP BY metric").all(projectUid)
      : centralDb.prepare("SELECT metric, SUM(value) AS total FROM _metrics WHERE recorded_at >= datetime('now','-1 day') GROUP BY metric").all();
  }
}

export class SqlService {
  forbidden(sql) {
    return /\b(ATTACH|DETACH|VACUUM\s+INTO|PRAGMA\s+writable_schema|load_extension)\b/i.test(sql);
  }

  async execute(project, sql) {
    sql = String(sql || '').trim();
    if (!sql) throw new HttpError(422, 'SQL is required.');
    if (this.forbidden(sql)) throw new HttpError(403, 'This SQL statement is not allowed.');
    const db = projectDb(project);
    const read = /^(SELECT|WITH|PRAGMA\s+(?!writable_schema))/i.test(sql);
    if (read) return { type: 'rows', rows: db.prepare(sql).all() };
    const info = db.transaction(() => db.exec(sql))();
    return { type: 'statement', changed: info?.changes || 0 };
  }
}

export class MigrationService {
  async all(project) {
    return projectDb(project).prepare('SELECT * FROM _system_migrations ORDER BY id DESC').all();
  }

  async apply(project, data) {
    const name = String(data.name || '').trim() || `migration_${Date.now()}`;
    const upSql = String(data.up_sql || data.sql || '').trim();
    const downSql = String(data.down_sql || '').trim();
    if (!upSql) throw new HttpError(422, 'Migration SQL is required.');
    const db = projectDb(project);
    db.transaction(() => {
      db.exec(upSql);
      db.prepare('INSERT INTO _system_migrations (uid,name,up_sql,down_sql,applied_at) VALUES (?,?,?,?,?)')
        .run(uid('mig_'), name, upSql, downSql || null, now());
    })();
    return this.all(project);
  }

  async rollback(project, migrationUid = null) {
    const db = projectDb(project);
    const migration = migrationUid
      ? db.prepare('SELECT * FROM _system_migrations WHERE uid = ? LIMIT 1').get(migrationUid)
      : db.prepare('SELECT * FROM _system_migrations ORDER BY id DESC LIMIT 1').get();
    if (!migration) throw new HttpError(404, 'Migration not found.');
    if (!migration.down_sql) throw new HttpError(422, 'This migration does not define down_sql.');
    db.transaction(() => {
      db.exec(migration.down_sql);
      db.prepare('DELETE FROM _system_migrations WHERE uid = ?').run(migration.uid);
    })();
    return this.all(project);
  }
}

export class FunctionService {
  async all(project) {
    return projectDb(project).prepare('SELECT uid,name,is_active,created_at,updated_at FROM _system_functions ORDER BY id DESC').all();
  }

  async create(project, data) {
    const name = identifier(data.name || '', 'function name');
    const code = String(data.code || '').trim();
    if (!code) throw new HttpError(422, 'Function code is required.');
    const stamp = now();
    projectDb(project).prepare(`INSERT INTO _system_functions (uid,name,code,is_active,created_at,updated_at)
      VALUES (?,?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET code=excluded.code,is_active=1,updated_at=excluded.updated_at`)
      .run(uid('fn_'), name, code, data.is_active === '0' ? 0 : 1, stamp, stamp);
    return this.all(project);
  }

  async find(project, name) {
    const row = projectDb(project).prepare('SELECT * FROM _system_functions WHERE name = ? LIMIT 1').get(identifier(name, 'function name'));
    if (!row) throw new HttpError(404, 'Function not found.');
    if (!row.is_active) throw new HttpError(403, 'Function is disabled.');
    return row;
  }

  async delete(project, functionUid) {
    projectDb(project).prepare('DELETE FROM _system_functions WHERE uid = ?').run(functionUid);
  }

  async toggle(project, functionUid) {
    const db = projectDb(project);
    const item = db.prepare('SELECT * FROM _system_functions WHERE uid = ? LIMIT 1').get(functionUid);
    if (!item) throw new HttpError(404, 'Function not found.');
    db.prepare('UPDATE _system_functions SET is_active = ?, updated_at = ? WHERE uid = ?').run(item.is_active ? 0 : 1, now(), functionUid);
  }

  async run(project, name, payload = {}) {
    const fn = await this.find(project, name);
    const sandbox = {
      payload,
      request: payload,
      response: null,
      console: { log() {} },
      JSON,
      Math,
      Date
    };
    vm.createContext(sandbox);
    const source = `"use strict"; const handler = ${fn.code}; response = handler(payload);`;
    vm.runInContext(source, sandbox, { timeout: 1000 });
    return sandbox.response;
  }
}

export class DatabaseBridgeService {
  async all(projectUid) {
    return centralDb.prepare('SELECT uid,project_uid,name,driver,host,port,database_name,username,charset,created_at,updated_at FROM external_connections WHERE project_uid = ? ORDER BY id DESC').all(projectUid);
  }

  async create(projectUid, data) {
    const stamp = now();
    centralDb.prepare(`INSERT INTO external_connections
      (uid,project_uid,name,driver,host,port,database_name,username,password_encrypted,charset,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      uid('dbc_'),
      projectUid,
      String(data.name || data.database_name || 'MySQL').trim(),
      'mysql',
      String(data.host || '127.0.0.1').trim(),
      Number(data.port || 3306),
      String(data.database_name || data.database || '').trim(),
      String(data.username || '').trim(),
      String(data.password || ''),
      String(data.charset || 'utf8mb4').trim(),
      stamp,
      stamp
    );
    return this.all(projectUid);
  }

  async find(projectUid, connectionUid) {
    const row = centralDb.prepare('SELECT * FROM external_connections WHERE project_uid = ? AND uid = ? LIMIT 1').get(projectUid, connectionUid);
    if (!row) throw new HttpError(404, 'Connection not found.');
    return row;
  }

  async mysql() {
    try {
      return await import('mysql2/promise');
    } catch {
      throw new HttpError(500, 'mysql2 is not installed. Run npm install inside node-port.');
    }
  }

  async connect(connection) {
    const mysql = await this.mysql();
    return mysql.createConnection({
      host: connection.host,
      port: Number(connection.port || 3306),
      user: connection.username,
      password: connection.password_encrypted,
      database: connection.database_name,
      charset: connection.charset || 'utf8mb4'
    });
  }

  async test(projectUid, connectionUid) {
    const connection = await this.find(projectUid, connectionUid);
    const db = await this.connect(connection);
    try {
      const [rows] = await db.query('SELECT 1 AS ok');
      return { ok: rows?.[0]?.ok === 1 };
    } finally {
      await db.end();
    }
  }

  async delete(projectUid, connectionUid) {
    centralDb.prepare('DELETE FROM external_connections WHERE project_uid = ? AND uid = ?').run(projectUid, connectionUid);
  }

  sqliteType(mysqlType) {
    const type = String(mysqlType || '').toLowerCase();
    if (/(int|bool)/.test(type)) return 'INTEGER';
    if (/(decimal|double|float|real)/.test(type)) return 'REAL';
    return 'TEXT';
  }

  async transfer(project, connectionUid, onlyTable = '') {
    const connection = await this.find(project.uid, connectionUid);
    const mysql = await this.connect(connection);
    const db = projectDb(project);
    let importedTables = 0;
    let importedRows = 0;
    try {
      const [tableRows] = await mysql.query('SHOW TABLES');
      const tableNames = tableRows.map((row) => Object.values(row)[0]).filter((name) => !onlyTable || name === onlyTable);
      for (const tableName of tableNames) {
        const table = identifier(tableName, 'table name');
        const [columns] = await mysql.query(`SHOW COLUMNS FROM \`${tableName.replaceAll('`', '``')}\``);
        const fields = columns.filter((col) => !protectedColumns.includes(col.Field)).map((col) => `${quoteIdent(identifier(col.Field, 'column name'))} ${this.sqliteType(col.Type)}`);
        const definitions = ['"id" INTEGER PRIMARY KEY AUTOINCREMENT', '"uid" TEXT UNIQUE NOT NULL', ...fields, '"created_at" TEXT NOT NULL', '"updated_at" TEXT NOT NULL'];
        db.exec(`CREATE TABLE IF NOT EXISTS ${quoteIdent(table)} (${definitions.join(',')})`);
        const [rows] = await mysql.query(`SELECT * FROM \`${tableName.replaceAll('`', '``')}\``);
        for (const row of rows) {
          const stamp = now();
          const clean = Object.fromEntries(Object.entries(row).filter(([key]) => !['id','uid','created_at','updated_at'].includes(key)));
          clean.uid = row.uid || uid('rec_');
          clean.created_at = row.created_at || stamp;
          clean.updated_at = row.updated_at || stamp;
          const cols = Object.keys(clean).map((key) => identifier(key, 'column name'));
          db.prepare(`INSERT OR REPLACE INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(clean));
          importedRows += 1;
        }
        importedTables += 1;
      }
      return { imported_tables: importedTables, imported_rows: importedRows };
    } finally {
      await mysql.end();
    }
  }
}

export class ImportExportService {
  parse(content, format) {
    if (format === 'json') { const rows = JSON.parse(content); if (!Array.isArray(rows)) throw new Error('JSON import must be an array of objects.'); return rows; }
    const lines = String(content).replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
    if (!lines.length) return [];
    const headers = lines[0].split(',');
    return lines.slice(1).map((line) => Object.fromEntries(line.split(',').map((v, i) => [headers[i], v])));
  }
  export(rows, format) { return format === 'csv' ? csv(rows) : JSON.stringify(rows, null, 2); }
}
