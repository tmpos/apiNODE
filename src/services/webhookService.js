import { pool } from '../db.js';
import { json, now, uid } from '../utils.js';
import { HttpError } from '../errors.js';
import { supabaseAdmin } from './supabaseService.js';

const events = ['record.created', 'record.updated', 'record.deleted', 'table.created', 'table.updated', 'table.truncated', 'table.deleted', 'license.created', 'license.updated', 'license.status_changed', 'license.deleted'];

export class WebhookService {
  constructor(functions = null) {
    this.functions = functions;
    this.supabase = supabaseAdmin();
  }

  async all(projectUid) {
    const { rows } = await pool.query('SELECT * FROM webhooks WHERE project_uid = $1 ORDER BY id DESC', [projectUid]);
    return rows;
  }

  async create(projectUid, event, url) {
    if (!events.includes(event)) throw new HttpError(422, 'Invalid webhook event.');
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new HttpError(422, 'Webhook URLs must use HTTP or HTTPS.');
    const stamp = now();
    await pool.query(
      'INSERT INTO webhooks (uid,project_uid,event,url,is_active,created_at,updated_at) VALUES ($1,$2,$3,$4,TRUE,$5,$5)',
      [uid('whk_'), projectUid, event, url, stamp]
    );
  }

  async dispatch(event, project, table, record) {
    const payload = { event, project_uid: project.uid, table, record, created_at: now() };
    const { rows } = await pool.query('SELECT url FROM webhooks WHERE project_uid = $1 AND event = $2 AND is_active = TRUE', [project.uid, event]);
    await Promise.allSettled(rows.map((w) => fetch(w.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: json(payload),
      signal: AbortSignal.timeout(3000)
    })));

    if (this.supabase) {
      const channel = this.supabase.channel(`project:${project.uid}`);
      await channel.subscribe();
      await channel.send({ type: 'broadcast', event, payload });
      await this.supabase.removeChannel(channel);
    }
  }
}
