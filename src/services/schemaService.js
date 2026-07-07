import { pool, tx } from '../db.js';
import { allowedColumnTypes, identifier, now, projectSchema, protectedColumns, quoteIdent } from '../utils.js';
import { HttpError } from '../errors.js';

export class SchemaService {
  async tables(project) {
    const { rows } = await pool.query(
      `SELECT table_name AS name
       FROM information_schema.tables
       WHERE table_schema = $1 AND table_type = 'BASE TABLE' AND table_name NOT LIKE '\\_%'
       ORDER BY table_name`,
      [project.schema_name]
    );

    const result = [];
    for (const row of rows) {
      const count = await pool.query(`SELECT COUNT(*)::int AS count FROM ${this.tableSql(project, row.name)}`);
      result.push({ name: row.name, count: count.rows[0].count });
    }
    return result;
  }

  async columns(project, table) {
    table = identifier(table, 'table name');
    const { rows } = await pool.query(
      `SELECT column_name AS name, data_type, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = $2
       ORDER BY ordinal_position`,
      [project.schema_name, table]
    );
    if (!rows.length) throw new HttpError(404, 'Table not found.');

    const idx = await pool.query(
      `SELECT a.attname AS name, i.indisunique AS unique
       FROM pg_class t
       JOIN pg_namespace n ON n.oid = t.relnamespace
       JOIN pg_index i ON t.oid = i.indrelid
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(i.indkey)
       WHERE n.nspname = $1 AND t.relname = $2`,
      [project.schema_name, table]
    );
    const indexed = new Map(idx.rows.map((r) => [r.name, r.unique]));

    return rows.map((row) => ({
      name: row.name,
      type: this.publicType(row.data_type),
      notnull: row.is_nullable === 'NO',
      dflt_value: row.column_default,
      indexed: indexed.has(row.name),
      unique: indexed.get(row.name) || false,
      protected: protectedColumns.includes(row.name)
    }));
  }

  async createTable(project, table, fields = []) {
    table = identifier(table, 'table name');
    if (table.startsWith('_')) throw new HttpError(422, 'Table names beginning with an underscore are reserved.');
    await tx(async (client) => {
      const definitions = [
        '"id" BIGSERIAL PRIMARY KEY',
        '"uid" TEXT UNIQUE NOT NULL',
        ...fields.map((field) => this.columnDefinition(field)),
        '"created_at" TIMESTAMPTZ NOT NULL',
        '"updated_at" TIMESTAMPTZ NOT NULL'
      ];
      await client.query(`CREATE TABLE ${this.tableSql(project, table)} (${definitions.join(',')})`);
      await this.createRequestedIndexes(client, project, table, fields);
      await client.query(
        `INSERT INTO ${projectSchema(project.schema_name)}._system_table_settings (table_name, access_mode, updated_at)
         VALUES ($1, 'private', $2)`,
        [table, now()]
      );
    });
    try {
      await pool.query(`ALTER PUBLICATION supabase_realtime ADD TABLE ${this.tableSql(project, table)}`);
    } catch {
      // Local Postgres or restricted Supabase roles may not expose this publication.
    }
  }

  async addColumn(project, table, field) {
    table = identifier(table, 'table name');
    await tx(async (client) => {
      await client.query(`ALTER TABLE ${this.tableSql(project, table)} ADD COLUMN ${this.columnDefinition(field)}`);
      await this.createRequestedIndexes(client, project, table, [field]);
    });
  }

  async dropColumn(project, table, column) {
    table = identifier(table, 'table name');
    column = identifier(column, 'column name');
    if (protectedColumns.includes(column)) throw new HttpError(422, 'Protected columns cannot be removed.');
    await pool.query(`ALTER TABLE ${this.tableSql(project, table)} DROP COLUMN ${quoteIdent(column)}`);
  }

  async truncate(project, table) {
    table = identifier(table, 'table name');
    await pool.query(`TRUNCATE TABLE ${this.tableSql(project, table)} RESTART IDENTITY`);
  }

  async dropTable(project, table) {
    table = identifier(table, 'table name');
    if (table.startsWith('_')) throw new HttpError(422, 'System tables cannot be removed.');
    await tx(async (client) => {
      await client.query(`DROP TABLE ${this.tableSql(project, table)}`);
      await client.query(`DELETE FROM ${projectSchema(project.schema_name)}._system_table_settings WHERE table_name = $1`, [table]);
    });
  }

  async accessMode(project, table) {
    const { rows } = await pool.query(
      `SELECT access_mode FROM ${projectSchema(project.schema_name)}._system_table_settings WHERE table_name = $1`,
      [table]
    );
    return rows[0]?.access_mode || 'private';
  }

  async setAccessMode(project, table, mode) {
    if (!['public_read', 'private', 'secret_only', 'blocked'].includes(mode)) throw new HttpError(422, 'Invalid access mode.');
    await pool.query(
      `UPDATE ${projectSchema(project.schema_name)}._system_table_settings SET access_mode = $1, updated_at = $2 WHERE table_name = $3`,
      [mode, now(), table]
    );
  }

  async foreignKeys(project, table) {
    const { rows } = await pool.query(
      `SELECT * FROM ${projectSchema(project.schema_name)}._system_foreign_keys WHERE table_name = $1 ORDER BY id`,
      [table]
    );
    return rows;
  }

  async addForeignKey(project, table, column, refTable, refColumn = 'id', onDelete = 'CASCADE') {
    await pool.query(
      `INSERT INTO ${projectSchema(project.schema_name)}._system_foreign_keys
       (table_name,column_name,ref_table,ref_column,on_delete,created_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [identifier(table), identifier(column), identifier(refTable), identifier(refColumn), onDelete, now()]
    );
  }

  async dropForeignKey(project, table, column) {
    await pool.query(
      `DELETE FROM ${projectSchema(project.schema_name)}._system_foreign_keys WHERE table_name = $1 AND column_name = $2`,
      [table, column]
    );
  }

  tableSql(project, table) {
    return `${projectSchema(project.schema_name)}.${quoteIdent(table)}`;
  }

  columnDefinition(field) {
    const name = identifier(field.name, 'column name');
    if (protectedColumns.includes(name) || name.startsWith('_')) throw new HttpError(422, 'That column name is reserved.');
    const type = String(field.type || 'TEXT').toUpperCase();
    if (!allowedColumnTypes.includes(type)) throw new HttpError(422, 'Unsupported column type.');
    const sqlType = this.sqlType(type);
    let definition = `${quoteIdent(name)} ${sqlType}`;
    if (field.required) definition += ' NOT NULL';
    if (Object.prototype.hasOwnProperty.call(field, 'default') && field.default !== '') {
      definition += ` DEFAULT ${this.defaultLiteral(field.default, sqlType)}`;
    }
    return definition;
  }

  async createRequestedIndexes(client, project, table, fields) {
    for (const field of fields) {
      if (!field.indexed && !field.unique) continue;
      const column = identifier(field.name, 'column name');
      const index = identifier(`idx_${table}_${column}`, 'index name');
      const unique = field.unique ? 'UNIQUE ' : '';
      await client.query(`CREATE ${unique}INDEX ${quoteIdent(index)} ON ${this.tableSql(project, table)} (${quoteIdent(column)})`);
    }
  }

  sqlType(type) {
    if (type === 'INTEGER' || type === 'BOOLEAN') return type === 'BOOLEAN' ? 'BOOLEAN' : 'BIGINT';
    if (type === 'REAL') return 'DOUBLE PRECISION';
    if (type === 'DATE') return 'DATE';
    if (type === 'DATETIME') return 'TIMESTAMPTZ';
    if (type === 'JSON') return 'JSONB';
    return 'TEXT';
  }

  publicType(dataType) {
    if (['bigint', 'integer', 'smallint'].includes(dataType)) return 'INTEGER';
    if (['real', 'double precision', 'numeric'].includes(dataType)) return 'REAL';
    if (dataType === 'boolean') return 'BOOLEAN';
    if (dataType === 'date') return 'DATE';
    if (dataType.includes('timestamp')) return 'DATETIME';
    if (dataType === 'jsonb' || dataType === 'json') return 'JSON';
    return 'TEXT';
  }

  defaultLiteral(value, sqlType) {
    if (sqlType === 'BIGINT' || sqlType === 'DOUBLE PRECISION') return Number(value);
    if (sqlType === 'BOOLEAN') return ['1', 'true', 'TRUE', true].includes(value) ? 'TRUE' : 'FALSE';
    return `'${String(value).replaceAll("'", "''")}'`;
  }
}
