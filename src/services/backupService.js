import { pool } from '../db.js';
import { now, uid } from '../utils.js';
import { HttpError } from '../errors.js';

export class BackupService {
  async all(projectUid) {
    const { rows } = await pool.query('SELECT * FROM backups WHERE project_uid = $1 ORDER BY id DESC', [projectUid]);
    return rows;
  }

  async create(project) {
    const backup = {
      uid: uid('bak_'),
      project_uid: project.uid,
      file_path: `postgres-schema:${project.schema_name}`,
      size: 0,
      created_at: now()
    };
    await pool.query(
      'INSERT INTO backups (uid,project_uid,file_path,size,created_at) VALUES ($1,$2,$3,$4,$5)',
      [backup.uid, backup.project_uid, backup.file_path, backup.size, backup.created_at]
    );
    return backup;
  }

  async delete(project, backupUid) {
    const result = await pool.query('DELETE FROM backups WHERE project_uid = $1 AND uid = $2', [project.uid, backupUid]);
    if (!result.rowCount) throw new HttpError(404, 'Backup not found.');
  }

  async restore() {
    throw new HttpError(501, 'Postgres restore must be handled with pg_restore or Supabase backups.');
  }
}
