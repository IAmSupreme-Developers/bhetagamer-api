import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuditEntry, SettingValue, SettingsStore, StoreApplyResult, StoreChange, StoredRow } from './types';

/**
 * The saved settings in Supabase (script/runtime-settings-schema.sql, NOT applied to any database yet).
 * `apply` calls the database function save_runtime_settings so the rows and their audit entries are written in one
 * transaction, and a stale expectedUpdatedAt is caught under a lock.
 */
export class SupabaseStore implements SettingsStore {
  constructor(private readonly db: SupabaseClient) {}

  async loadAll(): Promise<StoredRow[]> {
    const { data, error } = await this.db.from('runtime_settings').select('key, value, updated_by, updated_at');
    if (error) throw new Error(`runtime_settings: ${error.message}`);
    return (data ?? []).map((r) => ({
      key: r.key as string, value: r.value as SettingValue, updatedBy: String(r.updated_by ?? ''), updatedAt: String(r.updated_at),
    }));
  }

  async apply(req: { changes: StoreChange[]; changedBy: string; note: string | null }): Promise<StoreApplyResult> {
    const { data, error } = await this.db.rpc('save_runtime_settings', {
      p_changes: req.changes.map((c) => ({
        key: c.key, delete: c.delete, value: c.value, oldValue: c.oldValue, expectedUpdatedAt: c.expectedUpdatedAt,
      })),
      p_changed_by: req.changedBy,
      p_note: req.note,
    });
    if (error) throw new Error(`save_runtime_settings: ${error.message}`);
    const out = data as { ok?: boolean; conflicts?: string[] } | null;
    if (out?.ok === true) return { ok: true };
    if (out?.ok === false && Array.isArray(out.conflicts)) return { ok: false, conflicts: out.conflicts };
    throw new Error('save_runtime_settings: unexpected answer');
  }

  async audit(opts: { limit: number; before?: number }): Promise<AuditEntry[]> {
    let q = this.db.from('runtime_settings_audit')
      .select('id, key, old_value, new_value, changed_by, changed_at, note')
      .order('id', { ascending: false })
      .limit(opts.limit);
    if (opts.before !== undefined) q = q.lt('id', opts.before);
    const { data, error } = await q;
    if (error) throw new Error(`runtime_settings_audit: ${error.message}`);
    return (data ?? []).map((r) => ({
      id: Number(r.id), key: r.key as string, oldValue: (r.old_value ?? null) as SettingValue | null,
      newValue: (r.new_value ?? null) as SettingValue | null, changedBy: String(r.changed_by),
      changedAt: String(r.changed_at), note: (r.note ?? null) as string | null,
    }));
  }
}
