import crypto from 'node:crypto';
import { pool } from '../db.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';

export class ApiKeyService {
  constructor(schemaService) {
    this.schema = schemaService;
  }

  async authorize(project, table, method, key, identity = 'anonymous') {
    const mode = await this.schema.accessMode(project, table);
    if (mode === 'blocked') throw new HttpError(403, 'This table API is blocked.');
    const role = this.role(project, key);
    const read = ['GET', 'HEAD'].includes(method);
    const allowed = mode === 'public_read'
      ? read || role === 'secret'
      : mode === 'secret_only'
        ? role === 'secret'
        : role === 'secret' || (read && role === 'public');
    if (!allowed) throw new HttpError(401, 'A valid API key with sufficient permissions is required.');
    await this.rateLimit(key || identity);
    return role;
  }

  async authorizeProject(project, key, secretOnly = false, identity = 'anonymous') {
    const role = this.role(project, key);
    if (role === 'anonymous' || (secretOnly && role !== 'secret')) {
      throw new HttpError(401, secretOnly ? 'Secret key required.' : 'A valid project API key is required.');
    }
    await this.rateLimit(key || identity);
    return role;
  }

  role(project, key) {
    if (key && key.length === project.secret_key.length && crypto.timingSafeEqual(Buffer.from(project.secret_key), Buffer.from(key))) return 'secret';
    if (key && key.length === project.public_key.length && crypto.timingSafeEqual(Buffer.from(project.public_key), Buffer.from(key))) return 'public';
    return 'anonymous';
  }

  async rateLimit(identity) {
    const hash = crypto.createHash('sha256').update(String(identity)).digest('hex');
    const bucket = new Date().toISOString().slice(0, 16).replace(/\D/g, '');
    await pool.query(
      `INSERT INTO rate_limits (api_key_hash,bucket,hits)
       VALUES ($1,$2,1)
       ON CONFLICT(api_key_hash,bucket) DO UPDATE SET hits = rate_limits.hits + 1`,
      [hash, bucket]
    );
    const { rows } = await pool.query('SELECT hits FROM rate_limits WHERE api_key_hash = $1 AND bucket = $2', [hash, bucket]);
    if (Number(rows[0].hits) > config.rateLimitPerMinute) throw new HttpError(429, 'Rate limit exceeded.');
  }
}
