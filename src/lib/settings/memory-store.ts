import type { AuditEntry, SettingsStore, StoreApplyResult, StoreChange, StoredRow } from './types';

/**
 * A store that lives in memory. It follows the same rules as the database function save_runtime_settings (all or
 * nothing, a stale expectedUpdatedAt is a conflict) so the service's tests exercise real behaviour. Tests also use
 * `failNext` to simulate a store that cannot be reached.
 */
export class MemoryStore implements SettingsStore {
  rows = new Map<string, StoredRow>();
  entries: AuditEntry[] = [];
  failNext = false;
  private nextId = 1;
  constructor(private readonly clock: () => string = () => new Date().toISOString()) {}

  private check() {
    if (this.failNext) { this.failNext = false; throw new Error('store unreachable'); }
  }

  async loadAll(): Promise<StoredRow[]> {
    this.check();
    return [...this.rows.values()].map((r) => ({ ...r }));
  }

  async apply(req: { changes: StoreChange[]; changedBy: string; note: string | null }): Promise<StoreApplyResult> {
    this.check();
    const conflicts = req.changes
      .filter((c) => (this.rows.get(c.key)?.updatedAt ?? null) !== c.expectedUpdatedAt)
      .map((c) => c.key);
    if (conflicts.length) return { ok: false, conflicts };
    const at = this.clock();
    for (const c of req.changes) {
      if (c.delete) this.rows.delete(c.key);
      else this.rows.set(c.key, { key: c.key, value: c.value, updatedBy: req.changedBy, updatedAt: at });
      this.entries.push({
        id: this.nextId++, key: c.key, oldValue: c.oldValue, newValue: c.delete ? null : c.value,
        changedBy: req.changedBy, changedAt: at, note: req.note,
      });
    }
    return { ok: true };
  }

  async audit(opts: { limit: number; before?: number }): Promise<AuditEntry[]> {
    this.check();
    return this.entries
      .filter((e) => opts.before === undefined || e.id < opts.before)
      .sort((a, b) => b.id - a.id)
      .slice(0, opts.limit)
      .map((e) => ({ ...e }));
  }
}
