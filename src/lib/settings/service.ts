import type { AuditEntry, SettingDef, SettingValue, SettingView, SettingsStore, StoreChange, StoredRow } from './types';
import { sameValue, validateValue } from './validate';

export interface Answer<T = unknown> { status: number; body: T }

const NOTE_MAX = 200;
const NAME_MAX = 80;
const AUDIT_DEFAULT = 50;
const AUDIT_MAX = 200;

/**
 * Reads and saves settings (docs/notes/runtime-settings.md).
 *  - `get` is synchronous and reads a copy kept in memory, refreshed every `refreshMs`. A store that cannot be reached
 *    leaves the last copy in place; a copy never loaded gives the default. A settings outage never stops a game.
 *  - `save` checks every value first and saves nothing unless all are good; a stale `expectedUpdatedAt` is a 409.
 */
export class SettingsService {
  private readonly byKey = new Map<string, SettingDef>();
  private cache = new Map<string, StoredRow>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly defs: readonly SettingDef[],
    private readonly store: SettingsStore,
    private readonly refreshMs = 10_000,
  ) {
    for (const d of defs) this.byKey.set(d.key, d);
  }

  // ── reading, for the code that uses a setting ──────────────────────────────

  /** The setting's current value: what is saved, else the default. Throws for a key that is not in the registry. */
  get<T extends SettingValue = SettingValue>(key: string): T {
    const def = this.byKey.get(key);
    if (!def) throw new Error(`[settings] unknown setting "${key}"`);
    const row = this.cache.get(key);
    return (row ? row.value : def.default) as T;
  }

  /** Loads the saved rows into the copy. A row that no longer passes its own rules (edited by hand) is ignored. */
  async refresh(): Promise<boolean> {
    let rows: StoredRow[];
    try {
      rows = await this.store.loadAll();
    } catch (err) {
      console.error('[settings] refresh failed, keeping the last values:', (err as Error).message);
      return false;
    }
    const next = new Map<string, StoredRow>();
    for (const r of rows) {
      const def = this.byKey.get(r.key);
      if (!def) continue;
      const ok = validateValue(def, r.value);
      if (!ok.ok) { console.warn(`[settings] ignoring saved "${r.key}": ${ok.reason}`); continue; }
      next.set(r.key, { ...r, value: ok.value });
    }
    this.cache = next;
    return true;
  }

  start(): void {
    if (this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, this.refreshMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ── the page's calls ───────────────────────────────────────────────────────

  private view(def: SettingDef, row: StoredRow | undefined): SettingView {
    const { key, group, label, help, type, unit, min, max, step, options, maxLength, appliesTo, risk, table, advanced, effect } = def;
    return {
      key, group, label, help, type, unit, min, max, step, options, maxLength, appliesTo, risk, table, advanced, effect,
      default: def.default,
      value: row ? row.value : def.default,
      isDefault: !row,
      updatedAt: row ? row.updatedAt : null,
      updatedBy: row ? row.updatedBy : null,
    };
  }

  private async loadRows(): Promise<Map<string, StoredRow>> {
    const rows = await this.store.loadAll();
    const map = new Map<string, StoredRow>();
    for (const r of rows) {
      const def = this.byKey.get(r.key);
      if (def && validateValue(def, r.value).ok) map.set(r.key, r);
    }
    return map;
  }

  private views(rows: Map<string, StoredRow>): SettingView[] {
    return this.defs.map((d) => this.view(d, rows.get(d.key)));
  }

  /** If the saved settings cannot be read (the tables are not set up yet) the page still opens, on the defaults, with a note saying why. */
  async list(): Promise<Answer> {
    try {
      return { status: 200, body: { settings: this.views(await this.loadRows()) } };
    } catch (err) {
      console.error('[settings] store unavailable:', (err as Error).message);
      return { status: 200, body: { settings: this.views(new Map()), storeError: 'The saved settings cannot be read yet, so these are the defaults. Run script/runtime-settings-schema.sql, then reload. Changes cannot be saved until then.' } };
    }
  }

  /**
   * Body: { changes: { [key]: { value, expectedUpdatedAt } }, changedBy, note? }.
   * expectedUpdatedAt is what the page saw for the key (`updatedAt`, null when nothing was saved): it must be sent.
   */
  async save(input: unknown): Promise<Answer> {
    const body = input as { changes?: unknown; changedBy?: unknown; note?: unknown } | null;
    if (!body || typeof body !== 'object') return { status: 400, body: { error: 'Invalid body' } };
    const changedBy = typeof body.changedBy === 'string' ? body.changedBy.trim() : '';
    if (!changedBy || changedBy.length > NAME_MAX) return { status: 400, body: { error: `changedBy is required (at most ${NAME_MAX} characters)` } };
    if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') return { status: 400, body: { error: 'note must be text' } };
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null;
    if (note && note.length > NOTE_MAX) return { status: 400, body: { error: `note is at most ${NOTE_MAX} characters` } };
    const asked = body.changes;
    if (!asked || typeof asked !== 'object' || Array.isArray(asked) || Object.keys(asked).length === 0) {
      return { status: 400, body: { error: 'changes must name at least one setting' } };
    }

    let rows: Map<string, StoredRow>;
    try {
      rows = await this.loadRows();
    } catch (err) {
      return unavailable(err);
    }

    const fields: Record<string, string> = {};
    const changes: StoreChange[] = [];
    for (const [key, raw] of Object.entries(asked as Record<string, unknown>)) {
      const def = this.byKey.get(key);
      if (!def) { fields[key] = 'unknown setting'; continue; }
      const item = raw as { value?: unknown; expectedUpdatedAt?: unknown } | null;
      if (!item || typeof item !== 'object' || !('value' in item)) { fields[key] = 'send { value, expectedUpdatedAt }'; continue; }
      const exp = item.expectedUpdatedAt;
      if (exp !== null && typeof exp !== 'string') { fields[key] = 'expectedUpdatedAt must be the updatedAt you saw, or null'; continue; }
      const checked = validateValue(def, item.value);
      if (!checked.ok) { fields[key] = checked.reason; continue; }
      const row = rows.get(key);
      const current = row ? row.value : def.default;
      if (sameValue(checked.value, current)) continue; // nothing to change: no row, no audit entry
      if (def.risk && !note) { fields[key] = 'a note is required for this setting'; continue; }
      changes.push({
        key, delete: sameValue(checked.value, def.default), value: checked.value, oldValue: current, expectedUpdatedAt: exp as string | null,
      });
    }
    if (Object.keys(fields).length) return { status: 422, body: { error: 'Some values are not valid; nothing was saved', fields } };
    if (!changes.length) return { status: 200, body: { ok: true, changed: [], settings: this.views(rows) } };

    try {
      const out = await this.store.apply({ changes, changedBy, note });
      if (!out.ok) {
        return { status: 409, body: { error: 'These settings were changed by someone else; nothing was saved', conflicts: out.conflicts, settings: this.views(await this.loadRows()) } };
      }
      await this.refresh(); // this process sees its own save at once
      return { status: 200, body: { ok: true, changed: changes.map((c) => c.key), settings: this.views(await this.loadRows()) } };
    } catch (err) {
      return unavailable(err);
    }
  }

  async audit(query: { limit?: unknown; before?: unknown }): Promise<Answer<{ entries: AuditEntry[] } | { error: string }>> {
    const limit = query.limit === undefined || query.limit === '' ? AUDIT_DEFAULT : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > AUDIT_MAX) return { status: 400, body: { error: `limit must be a whole number from 1 to ${AUDIT_MAX}` } };
    let before: number | undefined;
    if (query.before !== undefined && query.before !== '') {
      before = Number(query.before);
      if (!Number.isInteger(before) || before < 1) return { status: 400, body: { error: 'before must be an entry id' } };
    }
    try {
      return { status: 200, body: { entries: await this.store.audit({ limit, before }) } };
    } catch (err) {
      return unavailable(err) as Answer<{ error: string }>;
    }
  }
}

function unavailable(err: unknown): Answer<{ error: string }> {
  console.error('[settings] store unavailable:', (err as Error).message);
  return { status: 503, body: { error: 'The settings store is not reachable; nothing was changed' } };
}
