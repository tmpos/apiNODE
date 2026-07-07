import { createClient } from '@supabase/supabase-js';
import { config } from '../config.js';

export function supabaseAdmin() {
  if (!config.supabase.url || !config.supabase.serviceRoleKey) return null;
  return createClient(config.supabase.url, config.supabase.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}
