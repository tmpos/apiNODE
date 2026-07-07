import { pool } from '../db.js';
import { json, now, uid } from '../utils.js';

export class LogService {
  async write(action, projectUid = null, tableName = null, recordUid = null, oldData = null, newData = null, meta = {}) {
    await pool.query(
      `INSERT INTO project_logs
       (uid, project_uid, user_uid, action, table_name, record_uid, old_data, new_data, ip_address, user_agent, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        uid('log_'),
        projectUid,
        meta.userUid || null,
        action,
        tableName,
        recordUid,
        oldData == null ? null : json(oldData),
        newData == null ? null : json(newData),
        meta.ip || null,
        meta.userAgent || null,
        now()
      ]
    );
  }

  async deletedSince(projectUid, since) {
    const { rows } = await pool.query(
      `SELECT table_name, record_uid, old_data, created_at
       FROM project_logs
       WHERE project_uid = $1 AND action = 'record.deleted' AND created_at >= $2
       ORDER BY created_at ASC`,
      [projectUid, since]
    );
    return rows.reduce((acc, row) => {
      if (!acc[row.table_name]) acc[row.table_name] = [];
      acc[row.table_name].push({
        uid: row.record_uid,
        old_data: row.old_data,
        deleted_at: row.created_at
      });
      return acc;
    }, {});
  }

  async recent(projectUid = null, limit = 50) {
    const params = [];
    let sql = 'SELECT * FROM project_logs';
    if (projectUid) {
      params.push(projectUid);
      sql += ' WHERE project_uid = $1';
    }
    params.push(limit);
    sql += ` ORDER BY created_at DESC LIMIT $${params.length}`;
    const { rows } = await pool.query(sql, params);
    return rows;
  }
}
