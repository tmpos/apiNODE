import crypto from 'node:crypto';
import { pool } from '../db.js';
import { json, now, uid } from '../utils.js';
import { HttpError } from '../errors.js';

const extraFields = [
  'almacen', 'nombre', 'link', 'token', 'tipo', 'dispositivos',
  'ultimopago', 'proximopago', 'precio', 'encargado', 'telefono',
  'email', 'direccion', 'usuario', 'identificadordb', 'role_key',
  'equipos_no_autorizados'
];

export class LicenseService {
  constructor(logs) {
    this.logs = logs;
  }

  async all(projectUid) {
    const { rows } = await pool.query('SELECT * FROM licenses WHERE project_uid = $1 ORDER BY id DESC', [projectUid]);
    return rows;
  }

  async find(licenseUid) {
    const { rows } = await pool.query('SELECT * FROM licenses WHERE uid = $1 LIMIT 1', [licenseUid]);
    if (!rows[0]) throw new HttpError(404, 'License not found.');
    return rows[0];
  }

  async findByKey(licenseKey) {
    const { rows } = await pool.query(
      `SELECT l.*, p.name AS project_name
       FROM licenses l JOIN projects p ON p.uid = l.project_uid
       WHERE l.license_key = $1 LIMIT 1`,
      [licenseKey]
    );
    if (!rows[0]) throw new HttpError(404, 'License not found.');
    return rows[0];
  }

  async create(projectUid, data) {
    const systemName = String(data.system_name || '').trim();
    if (!systemName) throw new HttpError(422, 'System name is required.');
    const licenseUid = uid('lic_');
    const raw = crypto.randomBytes(8).toString('hex').toUpperCase();
    const licenseKey = String(data.license_key || '').trim() || `${raw.slice(0, 5)}-${raw.slice(5, 10)}-${raw.slice(10, 15)}`;
    const stamp = now();
    const extra = Object.fromEntries(extraFields.map((f) => [f, data[f] ?? (f === 'dispositivos' || f === 'equipos_no_autorizados' ? [] : '')]));
    const cols = [
      'uid', 'project_uid', 'system_name', 'license_key', 'status', 'max_uses', 'current_uses', 'expires_at',
      'metadata', 'project_url', 'public_key', 'secret_key', ...extraFields, 'created_at', 'updated_at'
    ];
    const vals = [
      licenseUid,
      projectUid,
      systemName,
      licenseKey,
      'active',
      Math.max(0, Number(data.max_uses || 0)),
      0,
      data.expires_at || null,
      data.metadata ? json(data.metadata) : null,
      data.project_url || '',
      data.public_key || '',
      data.secret_key || '',
      ...extraFields.map((f) => typeof extra[f] === 'object' ? json(extra[f]) : extra[f]),
      stamp,
      stamp
    ];
    await pool.query(
      `INSERT INTO licenses (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')})`,
      vals
    );
    await this.logs.write('license.created', projectUid, null, licenseUid, null, { system_name: systemName });
    return this.find(licenseUid);
  }

  async update(licenseUid, data) {
    const license = await this.find(licenseUid);
    const fields = ['system_name', 'max_uses', 'expires_at', 'metadata', ...extraFields];
    const set = [];
    const params = [];
    for (const field of fields) {
      if (!Object.prototype.hasOwnProperty.call(data, field)) continue;
      let value = data[field];
      if (field === 'max_uses') value = Math.max(0, Number(value || 0));
      if (field === 'expires_at') value = value || null;
      if (field === 'metadata' || field === 'dispositivos' || field === 'equipos_no_autorizados') {
        value = typeof value === 'string' ? value : json(value || (field === 'metadata' ? {} : []));
      }
      params.push(value);
      set.push(`${field} = $${params.length}`);
    }
    if (!set.length) return license;
    params.push(now(), licenseUid);
    await pool.query(`UPDATE licenses SET ${set.join(',')}, updated_at = $${params.length - 1} WHERE uid = $${params.length}`, params);
    await this.logs.write('license.updated', license.project_uid, null, licenseUid);
    return this.find(licenseUid);
  }

  async setStatus(licenseUid, status) {
    if (!['active', 'blocked', 'expired'].includes(status)) throw new HttpError(422, 'Invalid status. Use: active, blocked, expired.');
    const license = await this.find(licenseUid);
    await pool.query('UPDATE licenses SET status = $1, updated_at = $2 WHERE uid = $3', [status, now(), licenseUid]);
    await this.logs.write(`license.${status}`, license.project_uid, null, licenseUid);
    return this.find(licenseUid);
  }

  async delete(licenseUid) {
    const license = await this.find(licenseUid);
    await pool.query('DELETE FROM licenses WHERE uid = $1', [licenseUid]);
    await this.logs.write('license.deleted', license.project_uid, null, licenseUid);
  }

  async validate(licenseKey, systemName = null) {
    let license;
    try {
      license = await this.findByKey(licenseKey);
    } catch {
      return { valid: false, error: 'License key not found.' };
    }
    if (license.status === 'blocked') return { valid: false, error: 'License is blocked.', license };
    if (license.status === 'expired') return { valid: false, error: 'License has expired.', license };
    if (license.expires_at && new Date(license.expires_at) < new Date()) {
      const expired = await this.setStatus(license.uid, 'expired');
      return { valid: false, error: 'License has expired.', license: expired };
    }
    if (license.max_uses > 0 && license.current_uses >= license.max_uses) {
      return { valid: false, error: 'License usage limit reached.', license };
    }
    if (systemName && license.system_name !== systemName) {
      return { valid: false, error: 'License is not valid for this system.', license };
    }
    return { valid: true, license, project_url: license.project_url, public_key: license.public_key, secret_key: license.secret_key };
  }

  async use(licenseKey) {
    const result = await this.validate(licenseKey);
    if (!result.valid) return result;
    await pool.query('UPDATE licenses SET current_uses = current_uses + 1, updated_at = $1 WHERE license_key = $2', [now(), licenseKey]);
    result.license = await this.find(result.license.uid);
    return result;
  }

  async registerDevice(licenseKey, deviceId) {
    const license = await this.findByKey(licenseKey);
    if (license.status !== 'active') return { success: false, error: 'License is not active.' };
    if (license.expires_at && new Date(license.expires_at) < new Date()) return { success: false, error: 'License has expired.' };
    const devices = Array.isArray(license.dispositivos) ? license.dispositivos : [];
    const blocked = Array.isArray(license.equipos_no_autorizados) ? license.equipos_no_autorizados : [];
    const maxDevices = Math.max(0, Number(license.max_uses || 0));
    if (blocked.includes(deviceId)) return { success: false, error: 'Device is not authorized.', device_blocked: true };
    if (devices.includes(deviceId)) return { success: true, device_registered: true, device_id: deviceId };
    if (maxDevices > 0 && devices.length >= maxDevices) {
      blocked.push(deviceId);
      await pool.query('UPDATE licenses SET equipos_no_autorizados = $1, updated_at = $2 WHERE license_key = $3', [json(blocked), now(), licenseKey]);
      return { success: false, error: 'Maximum devices reached. Device has been blocked.', device_blocked: true };
    }
    devices.push(deviceId);
    await pool.query(
      'UPDATE licenses SET dispositivos = $1, current_uses = current_uses + 1, updated_at = $2 WHERE license_key = $3',
      [json(devices), now(), licenseKey]
    );
    return { success: true, device_registered: true, device_id: deviceId, devices_count: devices.length, max_devices: maxDevices, license: await this.find(license.uid) };
  }

  async authorizeDevice(licenseUid, deviceId) {
    const license = await this.find(licenseUid);
    const devices = Array.isArray(license.dispositivos) ? license.dispositivos : [];
    const blocked = (Array.isArray(license.equipos_no_autorizados) ? license.equipos_no_autorizados : []).filter((d) => d !== deviceId);
    if (!devices.includes(deviceId)) devices.push(deviceId);
    await pool.query('UPDATE licenses SET dispositivos = $1, equipos_no_autorizados = $2, updated_at = $3 WHERE uid = $4', [json(devices), json(blocked), now(), licenseUid]);
    return this.find(licenseUid);
  }

  async blockDevice(licenseUid, deviceId) {
    const license = await this.find(licenseUid);
    const devices = (Array.isArray(license.dispositivos) ? license.dispositivos : []).filter((d) => d !== deviceId);
    const blocked = Array.isArray(license.equipos_no_autorizados) ? license.equipos_no_autorizados : [];
    if (!blocked.includes(deviceId)) blocked.push(deviceId);
    await pool.query('UPDATE licenses SET dispositivos = $1, equipos_no_autorizados = $2, updated_at = $3 WHERE uid = $4', [json(devices), json(blocked), now(), licenseUid]);
    return this.find(licenseUid);
  }
}
