import 'dotenv/config';

export const config = {
  env: process.env.NODE_ENV || 'production',
  port: Number(process.env.PORT || 3000),
  appUrl: (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, ''),
  databaseUrl: process.env.DATABASE_URL || '',
  sqliteDatabase: process.env.SQLITE_DATABASE || 'storage/tmpbase.sqlite',
  storageDir: process.env.STORAGE_DIR || 'storage',
  rateLimitPerMinute: Number(process.env.RATE_LIMIT_PER_MINUTE || 120),
  dashboardEmail: process.env.DASHBOARD_EMAIL || 'admin@tmpbase.local',
  dashboardPassword: process.env.DASHBOARD_PASSWORD || 'admin123',
  sessionDays: Number(process.env.SESSION_DAYS || 7),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB || 10) * 1024 * 1024,
  supabase: {
    url: process.env.SUPABASE_URL || '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    storageBucket: process.env.SUPABASE_STORAGE_BUCKET || 'tmpbase'
  }
};
