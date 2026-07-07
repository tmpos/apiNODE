import {
  ApiKeyService,
  AuthService,
  BackupService,
  DatabaseBridgeService,
  FunctionService,
  ImportExportService,
  LicenseService,
  LogService,
  MigrationService,
  MetricsService,
  ProjectService,
  RecordService,
  SchemaService,
  SqlService,
  StorageService,
  WebhookService
} from './sqliteServices.js';

export const auth = new AuthService();
export const logs = new LogService();
export const projects = new ProjectService(logs);
export const schema = new SchemaService();
export const records = new RecordService(schema, logs);
export const keys = new ApiKeyService(schema);
export const licenses = new LicenseService(logs);
export const storage = new StorageService(schema, logs);
export const transfer = new ImportExportService();
export const backups = new BackupService();
export const webhooks = new WebhookService();
export const metrics = new MetricsService();
export const sql = new SqlService();
export const migrations = new MigrationService();
export const functions = new FunctionService();
export const databaseBridge = new DatabaseBridgeService();
