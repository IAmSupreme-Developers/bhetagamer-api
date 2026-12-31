import type { SettingDef, SettingValue } from './types';

export type Checked = { ok: true; value: SettingValue } | { ok: false; reason: string };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const bad = (reason: string): Checked => ({ ok: false, reason });

function inBounds(def: SettingDef, n: number): string | null {
  if (def.min !== undefined && n < def.min) return `must be at least ${def.min}`;
  if (def.max !== undefined && n > def.max) return `must be at most ${def.max}`;
  return null;
}

/** Checks one value against its definition. A good value comes back in its clean form (a range keeps only min and max). */
export function validateValue(def: SettingDef, raw: unknown): Checked {
  switch (def.type) {
    case 'int': {
      if (!isNum(raw) || !Number.isInteger(raw)) return bad('must be a whole number');
      const out = inBounds(def, raw);
      return out ? bad(out) : { ok: true, value: raw };
    }
    case 'number': {
      if (!isNum(raw)) return bad('must be a number');
      const out = inBounds(def, raw);
      return out ? bad(out) : { ok: true, value: raw };
    }
    case 'bool':
      return typeof raw === 'boolean' ? { ok: true, value: raw } : bad('must be true or false');
    case 'enum':
      return typeof raw === 'string' && !!def.options && def.options.includes(raw)
        ? { ok: true, value: raw }
        : bad(`must be one of: ${(def.options ?? []).join(', ')}`);
    case 'text': {
      if (typeof raw !== 'string') return bad('must be text');
      if (def.maxLength !== undefined && raw.length > def.maxLength) return bad(`must be at most ${def.maxLength} characters`);
      return { ok: true, value: raw };
    }
    case 'range': {
      const r = raw as { min?: unknown; max?: unknown } | null;
      if (!r || typeof r !== 'object' || !isNum(r.min) || !isNum(r.max)) return bad('must be a pair { min, max } of numbers');
      const lo = inBounds(def, r.min);
      if (lo) return bad(`min ${lo}`);
      const hi = inBounds(def, r.max);
      if (hi) return bad(`max ${hi}`);
      if (r.min > r.max) return bad('min cannot be above max');
      return { ok: true, value: { min: r.min, max: r.max } };
    }
    default:
      return bad('unknown type');
  }
}

/** Two clean values are the same setting. */
export function sameValue(a: SettingValue, b: SettingValue): boolean {
  if (typeof a === 'object' && typeof b === 'object') return a.min === b.min && a.max === b.max;
  return a === b;
}
