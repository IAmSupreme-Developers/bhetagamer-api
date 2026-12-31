/**
 * What the settings page does with values, kept free of React so it can be tested: turning a setting into an editable
 * draft, a draft back into a typed value, which settings changed, and what to send.
 */
import type { SettingValue, SettingView } from '@/lib/settings/types';
import { sameValue } from '@/lib/settings/validate';

/** What an input holds: text for numbers, words and text, a flag for a checkbox, two texts for a range. */
export type Draft = string | boolean | { min: string; max: string };
export type Drafts = Record<string, Draft>;
export type Parsed = { ok: true; value: SettingValue } | { ok: false; reason: string };

export function draftOf(s: SettingView, value: SettingValue = s.value): Draft {
  if (typeof value === 'object') return { min: String(value.min), max: String(value.max) };
  if (typeof value === 'boolean') return value;
  return String(value);
}

export const makeDrafts = (list: SettingView[]): Drafts => Object.fromEntries(list.map((s) => [s.key, draftOf(s)]));

function num(text: string): number | null {
  if (text.trim() === '') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** The typed value a draft stands for. Only reads the draft: the server still checks every rule. */
export function parseDraft(s: SettingView, d: Draft | undefined): Parsed {
  if (d === undefined) return { ok: false, reason: 'no value' };
  switch (s.type) {
    case 'int':
    case 'number': {
      const n = typeof d === 'string' ? num(d) : null;
      return n === null ? { ok: false, reason: 'enter a number' } : { ok: true, value: n };
    }
    case 'range': {
      if (typeof d !== 'object') return { ok: false, reason: 'enter two numbers' };
      const lo = num(d.min), hi = num(d.max);
      return lo === null || hi === null ? { ok: false, reason: 'enter two numbers' } : { ok: true, value: { min: lo, max: hi } };
    }
    case 'bool':
      return typeof d === 'boolean' ? { ok: true, value: d } : { ok: false, reason: 'no value' };
    default:
      return typeof d === 'string' ? { ok: true, value: d } : { ok: false, reason: 'no value' };
  }
}

/** A draft that cannot be read counts as changed, so the page points at it when the owner tries to save. */
export function isChanged(s: SettingView, d: Draft | undefined): boolean {
  const p = parseDraft(s, d);
  return !p.ok || !sameValue(p.value, s.value);
}

export const changedKeys = (list: SettingView[], drafts: Drafts): string[] => list.filter((s) => isChanged(s, drafts[s.key])).map((s) => s.key);

export interface Built {
  changes: Record<string, { value: SettingValue; expectedUpdatedAt: string | null }>;
  /** Drafts that could not be read, by key. Nothing is sent while there are any. */
  errors: Record<string, string>;
}

/** The PATCH body's `changes`: each changed setting with the updatedAt the page saw for it. */
export function buildChanges(list: SettingView[], drafts: Drafts): Built {
  const out: Built = { changes: {}, errors: {} };
  for (const s of list) {
    if (!isChanged(s, drafts[s.key])) continue;
    const p = parseDraft(s, drafts[s.key]);
    if (!p.ok) out.errors[s.key] = p.reason;
    else out.changes[s.key] = { value: p.value, expectedUpdatedAt: s.updatedAt };
  }
  return out;
}

export const noteNeeded = (list: SettingView[], keys: string[]): boolean => list.some((s) => keys.includes(s.key) && !!s.risk);

export function groupsOf(list: SettingView[]): { name: string; items: SettingView[] }[] {
  const out: { name: string; items: SettingView[] }[] = [];
  for (const s of list) {
    let g = out.find((x) => x.name === s.group);
    if (!g) { g = { name: s.group, items: [] }; out.push(g); }
    g.items.push(s);
  }
  return out;
}

const UNIT = { '%': '%', x: '×', ms: ' ms', s: ' s' } as const;
export function formatValue(v: SettingValue | null, unit?: SettingView['unit']): string {
  if (v === null) return 'default';
  const u = unit ? UNIT[unit] : '';
  if (typeof v === 'object') return `${v.min} to ${v.max}${u}`;
  if (typeof v === 'string') return v === '' ? '(empty)' : v;
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  return `${v}${u}`;
}

/** A sentence for a failed call, from the status and body the server sent. */
export function describeError(status: number, body: unknown): string {
  const msg = (body as { error?: string } | null)?.error;
  if (status === 0) return 'Cannot reach the server. Check the connection and try again.';
  if (status === 401) return 'That key was not accepted.';
  if (status === 403) {
    return msg && /origin/i.test(msg)
      ? 'The server refused this page\'s address. Add it to ALLOWED_ORIGINS on the server, or open the page on the server\'s own address.'
      : (msg ?? 'This key is not allowed to change settings. Use the live key.');
  }
  if (status === 503) return 'The settings store is not reachable, so nothing was changed. Try again in a moment.';
  return msg ?? `The request failed (${status}).`;
}
