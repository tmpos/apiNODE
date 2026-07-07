import { pool } from '../db.js';
import { now } from '../utils.js';

export class MetricsService {
  async track(metric, projectUid = null, value = 1) {
    await pool.query(
      'INSERT INTO metrics (metric, project_uid, value, created_at) VALUES ($1,$2,$3,$4)',
      [metric, projectUid, value, now()]
    );
  }

  async summary(projectUid = null, period = '24h') {
    const since = this.since(period);
    const params = [since];
    let where = 'created_at >= $1';
    if (projectUid) {
      params.push(projectUid);
      where += ' AND project_uid = $2';
    }
    const { rows } = await pool.query(
      `SELECT metric, SUM(value)::int AS total FROM metrics WHERE ${where} GROUP BY metric ORDER BY total DESC`,
      params
    );
    return rows;
  }

  async timeline(metric, projectUid = null, period = '24h') {
    const since = this.since(period);
    const params = [metric, since];
    let where = 'metric = $1 AND created_at >= $2';
    if (projectUid) {
      params.push(projectUid);
      where += ' AND project_uid = $3';
    }
    const bucket = period === '1h' ? 'HH24:MI' : period === '24h' ? 'HH24:00' : 'YYYY-MM-DD';
    const { rows } = await pool.query(
      `SELECT to_char(created_at, '${bucket}') AS bucket, SUM(value)::int AS total
       FROM metrics WHERE ${where} GROUP BY bucket ORDER BY bucket ASC`,
      params
    );
    return rows;
  }

  since(period) {
    const ms = period === '1h' ? 3600e3 : period === '7d' ? 604800e3 : period === '30d' ? 2592000e3 : 86400e3;
    return new Date(Date.now() - ms).toISOString();
  }
}
