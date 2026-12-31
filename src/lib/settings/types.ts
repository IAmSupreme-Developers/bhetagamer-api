/**
 * Runtime settings (docs/notes/runtime-settings.md): values the owner can change on a page, without a restart.
 * Only a setting listed in registry.ts can be read or written.
 */

export type SettingType = 'int' | 'number' | 'bool' | 'enum' | 'text' | 'range';

/** A stored value: a number, a flag, a word, or an inclusive { min, max } pair. Always plain JSON. */
export type SettingValue = number | boolean | string | { min: number; max: number };

export interface SettingDef {
  /** 'ludo.luck.mode'. Lower case words and digits joined by dots. */
  key: string;
  /** The section it is shown under. */
  group: string;
  label: string;
  help: string;
  type: SettingType;
  /** What the code does today when nothing is saved. A test compares it with the real constant where one exists. */
  default: SettingValue;
  /** int, number and range: the smallest and largest allowed value (for a range, of each end). */
  min?: number;
  max?: number;
  step?: number;
  /** enum: the allowed words. */
  options?: readonly string[];
  /** text: the longest allowed string. */
  maxLength?: number;
  unit?: 's' | 'ms' | '%' | 'x';
  /** When a saved change takes effect. Shown next to the field. */
  appliesTo: 'next-match' | 'next-read' | 'live';
  /** A change needs a written reason in the note. */
  risk?: 'money' | 'fairness';
  /** Shown as one cell of a table (rows are games, columns are the settings) instead of a row of its own. */
  table?: { name: string; row: string; col: string; about?: string };
  /** Rarely changed: the page keeps it under a collapsed 'Fine tuning'. */
  advanced?: boolean;
  /** One plain sentence about what the value does; {value} is replaced by what is typed. */
  effect?: string;
}

export interface StoredRow {
  key: string;
  value: SettingValue;
  updatedBy: string;
  /** Exactly as the store returned it. It is only ever handed back, never parsed or compared as a date. */
  updatedAt: string;
}

export interface AuditEntry {
  id: number;
  key: string;
  oldValue: SettingValue | null;
  newValue: SettingValue | null;
  changedBy: string;
  changedAt: string;
  note: string | null;
}

export interface SettingView {
  key: string;
  group: string;
  label: string;
  help: string;
  type: SettingType;
  unit?: SettingDef['unit'];
  min?: number;
  max?: number;
  step?: number;
  options?: readonly string[];
  maxLength?: number;
  appliesTo: SettingDef['appliesTo'];
  risk?: SettingDef['risk'];
  table?: SettingDef['table'];
  advanced?: boolean;
  effect?: string;
  default: SettingValue;
  value: SettingValue;
  isDefault: boolean;
  /** null while nothing is saved for the key. The page sends it back as `expectedUpdatedAt` when it saves. */
  updatedAt: string | null;
  updatedBy: string | null;
}

/** One key's change, as the store receives it. */
export interface StoreChange {
  key: string;
  /** true: remove the saved row (the value went back to the default). */
  delete: boolean;
  /** The value to save (ignored when delete is true). */
  value: SettingValue;
  /** What the setting was worth before this change (the default if nothing was saved), for the audit. */
  oldValue: SettingValue;
  /** The updatedAt the caller saw for this key, null when it saw no saved row. A different answer is a conflict. */
  expectedUpdatedAt: string | null;
}

export type StoreApplyResult = { ok: true } | { ok: false; conflicts: string[] };

/** Where the saved rows and the audit live. All three calls may throw when the store cannot be reached. */
export interface SettingsStore {
  loadAll(): Promise<StoredRow[]>;
  /** Saves every change and its audit entry together, or none of them. */
  apply(req: { changes: StoreChange[]; changedBy: string; note: string | null }): Promise<StoreApplyResult>;
  audit(opts: { limit: number; before?: number }): Promise<AuditEntry[]>;
}
