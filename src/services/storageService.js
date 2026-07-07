import { pool } from '../db.js';
import { config } from '../config.js';
import { now, projectSchema, uid } from '../utils.js';
import { HttpError } from '../errors.js';
import { supabaseAdmin } from './supabaseService.js';

export class StorageService {
  constructor(schemaService, logs) {
    this.schema = schemaService;
    this.logs = logs;
    this.supabase = supabaseAdmin();
  }

  async all(project, directory = null) {
    const params = [];
    let sql = `SELECT * FROM ${projectSchema(project.schema_name)}._system_files`;
    if (directory) {
      params.push(directory);
      sql += ' WHERE directory = $1';
    }
    sql += ' ORDER BY id DESC';
    const { rows } = await pool.query(sql, params);
    return rows;
  }

  async find(project, fileUid) {
    const { rows } = await pool.query(
      `SELECT * FROM ${projectSchema(project.schema_name)}._system_files WHERE uid = $1 LIMIT 1`,
      [fileUid]
    );
    if (!rows[0]) throw new HttpError(404, 'File not found.');
    return rows[0];
  }

  async upload(project, file, directory = '/') {
    if (!file) throw new HttpError(422, 'Select a valid file.');
    if (file.size > config.maxUploadBytes) throw new HttpError(422, 'The file exceeds the configured upload limit.');
    if (!this.supabase) throw new HttpError(500, 'Supabase Storage is not configured.');
    const fileUid = uid('fil_');
    const cleanDir = String(directory || '/').replace(/^\/+|\/+$/g, '') || '/';
    const ext = file.originalname.includes('.') ? `.${file.originalname.split('.').pop().replace(/[^a-zA-Z0-9]/g, '')}` : '';
    const storedName = `${fileUid}${ext}`;
    const objectPath = cleanDir === '/' ? `${project.uid}/${storedName}` : `${project.uid}/${cleanDir}/${storedName}`;
    const { error } = await this.supabase.storage.from(config.supabase.storageBucket).upload(objectPath, file.buffer, {
      contentType: file.mimetype,
      upsert: false
    });
    if (error) throw new HttpError(400, error.message);
    const url = `${config.appUrl}/api/${project.uid}/storage/${fileUid}`;
    await pool.query(
      `INSERT INTO ${projectSchema(project.schema_name)}._system_files
       (uid,original_name,stored_name,mime_type,size,path,url,directory,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [fileUid, file.originalname, storedName, file.mimetype, file.size, objectPath, url, cleanDir, now()]
    );
    await this.logs.write('file.uploaded', project.uid, '_system_files', fileUid);
    return this.find(project, fileUid);
  }

  async delete(project, fileUid) {
    const file = await this.find(project, fileUid);
    if (this.supabase) await this.supabase.storage.from(config.supabase.storageBucket).remove([file.path]);
    await pool.query(`DELETE FROM ${projectSchema(project.schema_name)}._system_files WHERE uid = $1`, [fileUid]);
    await this.logs.write('file.deleted', project.uid, '_system_files', fileUid);
  }

  async signedOrPublicUrl(file) {
    if (!this.supabase) return null;
    const signed = await this.supabase.storage.from(config.supabase.storageBucket).createSignedUrl(file.path, 60);
    if (!signed.error) return signed.data.signedUrl;
    const pub = this.supabase.storage.from(config.supabase.storageBucket).getPublicUrl(file.path);
    return pub.data.publicUrl;
  }
}
