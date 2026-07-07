import { pool, tx } from '../db.js';
import { identifier, now, quoteIdent, uid } from '../utils.js';
import { HttpError } from '../errors.js';

export class RecordService {
  constructor(schemaService, logs) {
    this.schema = schemaService;
    this.logs = logs;
  }

  async paginate(project, table, query) {
    table = identifier(table, 'table name');
    const columns = (await this.schema.columns(project, table)).map((c) => c.name);
    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(query.limit || 25)));
    const params = [];
    const where = [];

    const search = String(query.search || '').trim();
    if (search) {
      const searchable = columns.filter((c) => c !== 'id');
      params.push(...searchable.map(() => `%${search}%`));
      where.push(`(${searchable.map((c, i) => `${quoteIdent(c)}::text ILIKE $${params.length - searchable.length + i + 1}`).join(' OR ')})`);
    }

    for (const [key, value] of Object.entries(query)) {
      if (!key.startsWith('filter_')) continue;
      const column = key.slice(7);
      if (columns.includes(column)) {
        params.push(value);
        where.push(`${quoteIdent(column)} = $${params.length}`);
      }
    }

    if (query.flt && typeof query.flt === 'object') {
      for (const [column, value] of Object.entries(query.flt)) {
        if (columns.includes(column) && value !== '') {
          params.push(`%${value}%`);
          where.push(`${quoteIdent(column)}::text ILIKE $${params.length}`);
        }
      }
    }

    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const orderBy = columns.includes(query.order_by) ? query.order_by : 'id';
    const direction = String(query.order_dir || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    const count = await pool.query(`SELECT COUNT(*)::int AS total FROM ${this.schema.tableSql(project, table)}${whereSql}`, params);
    const total = count.rows[0].total;
    const rows = await pool.query(
      `SELECT * FROM ${this.schema.tableSql(project, table)}${whereSql}
       ORDER BY ${quoteIdent(orderBy)} ${direction} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit]
    );
    return { data: rows.rows, meta: { page, limit, total, pages: Math.ceil(total / limit) } };
  }

  async find(project, table, recordUid) {
    const { rows } = await pool.query(
      `SELECT * FROM ${this.schema.tableSql(project, identifier(table, 'table name'))} WHERE uid = $1 LIMIT 1`,
      [recordUid]
    );
    if (!rows[0]) throw new HttpError(404, 'Record not found.');
    return rows[0];
  }

  async all(project, table) {
    await this.schema.columns(project, table);
    const { rows } = await pool.query(`SELECT * FROM ${this.schema.tableSql(project, identifier(table, 'table name'))} ORDER BY id ASC`);
    return rows;
  }

  async create(project, table, data) {
    table = identifier(table, 'table name');
    data = await this.sanitize(project, table, data, true);
    const stamp = now();
    data.uid = String(data.uid || '').trim() || uid('rec_');
    data.created_at = data.created_at || stamp;
    data.updated_at = data.updated_at || stamp;
    const columns = Object.keys(data);
    const params = Object.values(data);
    await pool.query(
      `INSERT INTO ${this.schema.tableSql(project, table)}
       (${columns.map(quoteIdent).join(',')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')})`,
      params
    );
    const record = await this.find(project, table, data.uid);
    await this.logs.write('record.created', project.uid, table, data.uid, null, record);
    return record;
  }

  async update(project, table, recordUid, data) {
    table = identifier(table, 'table name');
    const old = await this.find(project, table, recordUid);
    data = await this.sanitize(project, table, data, false);
    delete data.uid;
    delete data.created_at;
    data.updated_at = data.updated_at || now();
    const columns = Object.keys(data);
    if (!columns.length) return old;
    await pool.query(
      `UPDATE ${this.schema.tableSql(project, table)}
       SET ${columns.map((c, i) => `${quoteIdent(c)} = $${i + 1}`).join(',')}
       WHERE uid = $${columns.length + 1}`,
      [...Object.values(data), recordUid]
    );
    const record = await this.find(project, table, recordUid);
    await this.logs.write('record.updated', project.uid, table, recordUid, old, record);
    return record;
  }

  async delete(project, table, recordUid) {
    table = identifier(table, 'table name');
    const old = await this.find(project, table, recordUid);
    await pool.query(`DELETE FROM ${this.schema.tableSql(project, table)} WHERE uid = $1`, [recordUid]);
    await this.logs.write('record.deleted', project.uid, table, recordUid, old, null);
  }

  async bulk(project, table, rows) {
    if (!Array.isArray(rows)) throw new HttpError(422, 'Body must be an array.');
    if (rows.length > 1000) throw new HttpError(422, 'A bulk request may contain at most 1000 rows.');
    let inserted = 0;
    const errors = [];
    await tx(async () => {
      for (const [index, row] of rows.entries()) {
        try {
          await this.create(project, table, row);
          inserted += 1;
        } catch (error) {
          errors.push({ row: index, error: error.message });
        }
      }
    });
    return { inserted, failed: errors.length, errors };
  }

  async upsert(project, table, rows) {
    if (!Array.isArray(rows)) throw new HttpError(422, 'Rows must be an array.');
    if (rows.length > 1000) throw new HttpError(422, 'An upsert request may contain at most 1000 rows.');
    let inserted = 0;
    let updated = 0;
    const errors = [];
    for (const [index, row] of rows.entries()) {
      try {
        if (!row?.uid) throw new HttpError(422, 'Each row must contain a uid.');
        try {
          await this.find(project, table, row.uid);
          const copy = { ...row };
          delete copy.uid;
          delete copy.created_at;
          await this.update(project, table, row.uid, copy);
          updated += 1;
        } catch (error) {
          if (error.status !== 404) throw error;
          await this.create(project, table, row);
          inserted += 1;
        }
      } catch (error) {
        errors.push({ row: index, error: error.message });
      }
    }
    return { inserted, updated, failed: errors.length, errors };
  }

  async modified(project, table, from, to = null) {
    const params = [from || '2000-01-01T00:00:00.000Z'];
    let sql = `SELECT * FROM ${this.schema.tableSql(project, identifier(table, 'table name'))} WHERE updated_at >= $1`;
    if (to) {
      params.push(to);
      sql += ' AND updated_at <= $2';
    }
    sql += ' ORDER BY updated_at ASC';
    const { rows } = await pool.query(sql, params);
    return rows;
  }

  async deleteBulk(project, table, uids) {
    if (!Array.isArray(uids) || !uids.length) throw new HttpError(422, 'Select at least one record.');
    if (uids.length > 1000) throw new HttpError(422, 'Cannot delete more than 1000 records at once.');
    let deleted = 0;
    const errors = [];
    for (const recordUid of uids) {
      try {
        await this.delete(project, table, String(recordUid));
        deleted += 1;
      } catch (error) {
        errors.push({ uid: recordUid, error: error.message });
      }
    }
    return { deleted, failed: errors.length, errors };
  }

  async sanitize(project, table, data, creating) {
    const columns = (await this.schema.columns(project, table)).map((c) => c.name);
    const allowed = new Set(creating ? columns.filter((c) => c !== 'id') : columns.filter((c) => !['id', 'uid', 'created_at'].includes(c)));
    const clean = {};
    for (const [key, value] of Object.entries(data || {})) {
      if (!allowed.has(key)) throw new HttpError(422, `Unknown fields: ${key}`);
      clean[key] = typeof value === 'object' && value !== null ? JSON.stringify(value) : value;
    }
    return clean;
  }
}
