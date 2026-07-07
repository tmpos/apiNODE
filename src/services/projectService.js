import { pool, tx } from '../db.js';
import { apiKey, now, projectSchema, slug, uid } from '../utils.js';
import { HttpError } from '../errors.js';

export class ProjectService {
  constructor(logs) {
    this.logs = logs;
  }

  async all() {
    const { rows } = await pool.query('SELECT * FROM projects ORDER BY id DESC');
    return rows;
  }

  async find(projectUid) {
    const { rows } = await pool.query('SELECT * FROM projects WHERE uid = $1 LIMIT 1', [projectUid]);
    if (!rows[0]) throw new HttpError(404, 'Project not found.');
    return rows[0];
  }

  async create(data) {
    const name = String(data.name || '').trim();
    if (!name || name.length > 100) throw new HttpError(422, 'Project name is required and must not exceed 100 characters.');

    const baseSlug = slug(data.slug || name);
    const createdAt = now();
    const projectUid = uid('prj_');
    const schemaName = projectUid;

    const project = await tx(async (client) => {
      let candidate = baseSlug;
      let suffix = 1;
      while (true) {
        const check = await client.query('SELECT 1 FROM projects WHERE slug = $1', [candidate]);
        if (!check.rowCount) break;
        suffix += 1;
        candidate = `${baseSlug}-${suffix}`;
      }

      await client.query(`CREATE SCHEMA ${projectSchema(schemaName)}`);
      await this.initializeProjectSchema(client, schemaName);

      const { rows } = await client.query(
        `INSERT INTO projects
         (uid,name,slug,description,schema_name,public_key,secret_key,status,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'active',$8,$8)
         RETURNING *`,
        [
          projectUid,
          name,
          candidate,
          String(data.description || '').trim(),
          schemaName,
          apiKey('public'),
          apiKey('secret'),
          createdAt
        ]
      );
      return rows[0];
    });

    await this.logs.write('project.created', project.uid, null, null, null, { name: project.name, slug: project.slug });
    return project;
  }

  async regenerateKeys(projectUid) {
    await this.find(projectUid);
    const { rows } = await pool.query(
      'UPDATE projects SET public_key = $1, secret_key = $2, updated_at = $3 WHERE uid = $4 RETURNING *',
      [apiKey('public'), apiKey('secret'), now(), projectUid]
    );
    await this.logs.write('project.keys_regenerated', projectUid);
    return rows[0];
  }

  async delete(projectUid) {
    const project = await this.find(projectUid);
    await tx(async (client) => {
      await client.query('DELETE FROM webhooks WHERE project_uid = $1', [projectUid]);
      await client.query('DELETE FROM backups WHERE project_uid = $1', [projectUid]);
      await client.query('DELETE FROM project_logs WHERE project_uid = $1', [projectUid]);
      await client.query('DELETE FROM licenses WHERE project_uid = $1', [projectUid]);
      await client.query('DELETE FROM projects WHERE uid = $1', [projectUid]);
      await client.query(`DROP SCHEMA IF EXISTS ${projectSchema(project.schema_name)} CASCADE`);
    });
    await this.logs.write('project.deleted', projectUid, null, null, project, null);
  }

  async initializeProjectSchema(client, schemaName) {
    const s = projectSchema(schemaName);
    await client.query(`
      CREATE TABLE ${s}._system_files (
        id BIGSERIAL PRIMARY KEY,
        uid TEXT UNIQUE NOT NULL,
        original_name TEXT NOT NULL,
        stored_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size BIGINT NOT NULL,
        path TEXT NOT NULL,
        url TEXT NOT NULL,
        directory TEXT NOT NULL DEFAULT '/',
        created_at TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE ${s}._system_settings (
        id BIGSERIAL PRIMARY KEY,
        key TEXT UNIQUE NOT NULL,
        value TEXT,
        updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE ${s}._system_table_settings (
        table_name TEXT PRIMARY KEY,
        access_mode TEXT NOT NULL DEFAULT 'private',
        visible_columns JSONB,
        editable_columns JSONB,
        soft_delete BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE ${s}._system_foreign_keys (
        id BIGSERIAL PRIMARY KEY,
        table_name TEXT NOT NULL,
        column_name TEXT NOT NULL,
        ref_table TEXT NOT NULL,
        ref_column TEXT NOT NULL DEFAULT 'id',
        on_delete TEXT NOT NULL DEFAULT 'CASCADE',
        created_at TIMESTAMPTZ NOT NULL
      );
    `);
  }
}
