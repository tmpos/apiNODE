import crypto from 'node:crypto';

export const protectedColumns = ['id', 'uid', 'created_at', 'updated_at'];
export const allowedColumnTypes = ['TEXT', 'INTEGER', 'REAL', 'BOOLEAN', 'DATE', 'DATETIME', 'JSON', 'EMAIL', 'PHONE', 'URL', 'FILE', 'IMAGE'];

export function now() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

export function uid(prefix = '') {
  return `${prefix}${crypto.randomBytes(9).toString('hex')}`;
}

export function apiKey(type) {
  return `tmp_${type}_${crypto.randomBytes(24).toString('base64url')}`;
}

export function slug(value) {
  const clean = String(value || '')
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, '-');
  return clean || `project-${crypto.randomBytes(3).toString('hex')}`;
}

export function identifier(value, label = 'identifier') {
  const text = String(value || '').trim();
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(text)) {
    const error = new Error(`Invalid ${label}. Use letters, numbers and underscore; it must start with a letter.`);
    error.status = 422;
    throw error;
  }
  return text;
}

export function quoteIdent(value) {
  return `"${identifier(value).replaceAll('"', '""')}"`;
}

export function projectSchema(projectUid) {
  return quoteIdent(identifier(projectUid, 'project uid'));
}

export function json(value) {
  return JSON.stringify(value);
}

export function csv(rows) {
  if (!rows.length) return '';
  const columns = Object.keys(rows[0]);
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [columns.join(','), ...rows.map((row) => columns.map((col) => esc(row[col])).join(','))].join('\n');
}
