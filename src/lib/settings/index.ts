import { API_SETTINGS } from './registry';
import { SettingsService } from './service';
import { SupabaseStore } from './supabase-store';
import { MemoryStore } from './memory-store';

export { API_SETTINGS } from './registry';
export { SettingsService } from './service';
export type { SettingDef, SettingValue, SettingView } from './types';

let service: SettingsService | null = null;

/**
 * The one service for this process, on the Supabase store. Created on first use (the database client needs its env
 * values, so nothing is loaded just by importing this file). Code that only needs a value calls
 * `getSettings().get('key')`; the first call also starts the 10 s refresh.
 */
export async function getSettings(): Promise<SettingsService> {
  if (!service) {
    if (process.env.SETTINGS_STORE === 'memory' && process.env.NODE_ENV !== 'production') {
      // Development only: try the page without a database. Values vanish when the server stops. Ignored in production.
      service = new SettingsService(API_SETTINGS, new MemoryStore());
    } else {
      const { supabase } = await import('@/lib/gaas/db');
      service = new SettingsService(API_SETTINGS, new SupabaseStore(supabase));
    }
    service.start();
  }
  return service;
}
