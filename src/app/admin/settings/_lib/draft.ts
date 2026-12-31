/**
 * What the settings page does with values, kept free of React so it can be tested: turning a setting into an editable
 * draft, a draft back into a typed value, which settings changed, how the blocks of the page are laid out, and what to send.
 * Times are saved in milliseconds but shown and typed in seconds.
 */
import type { SettingValue, SettingView } from '@/lib/settings/types';
import { sameValue } from '@/lib/settings/validate';

/** What an input holds: text for numbers, words and text, a flag for a checkbox, two texts for a range. */
export type Draft = string | boolean | { min: string; max: string };
export type Drafts = Record<string, Draft>;
export type Parsed = { ok: true; value: SettingValue } | { ok: false; reason: string };

/** How many saved units make one shown unit: milliseconds are shown as seconds. */
export const scaleOf = (s: SettingView): number => (s.unit === 'ms' ? 1000 : 1);
export const unitLabel = (s: SettingView): string => (s.unit === 'ms' ? 's' : s.unit === 'x' ? '×' : s.unit === '%' ? '%' : s.unit === 's' ? 's' : '');
const trim = (n: number): string => String(Math.round(n * 1000) / 1000);

export function draftOf(s: SettingView, value: SettingValue = s.value): Draft {
  const k = scaleOf(s);
  if (typeof value === 'object') return { min: trim(value.min / k), max: trim(value.max / k) };
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return trim(value / k);
  return String(value);
}

export const makeDrafts = (list: SettingView[]): Drafts => Object.fromEntries(list.map((s) => [s.key, draftOf(s)]));

function num(text: unknown): number | null {
  if (typeof text !== 'string' || text.trim() === '') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** The typed value a draft stands for. Only reads the draft: the server still checks every rule. */
export function parseDraft(s: SettingView, d: Draft | undefined): Parsed {
  if (d === undefined) return { ok: false, reason: 'no value' };
  const k = scaleOf(s);
  switch (s.type) {
    case 'int':
    case 'number': {
      const n = typeof d === 'string' ? num(d) : null;
      return n === null ? { ok: false, reason: 'enter a number' } : { ok: true, value: s.type === 'int' ? Math.round(n * k) : n * k };
    }
    case 'range': {
      if (typeof d !== 'object') return { ok: false, reason: 'enter two numbers' };
      const lo = num(d.min), hi = num(d.max);
      return lo === null || hi === null ? { ok: false, reason: 'enter two numbers' } : { ok: true, value: { min: lo * k, max: hi * k } };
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

/** A value as people read it: "8 s", "1 to 5×", "catchup". */
export function formatValue(v: SettingValue | null, s?: SettingView): string {
  if (v === null) return 'default';
  const k = s ? scaleOf(s) : 1;
  const u = s ? unitLabel(s) : '';
  const withUnit = (n: number) => `${trim(n / k)}${u ? (u === '×' || u === '%' ? u : ` ${u}`) : ''}`;
  if (typeof v === 'object') return `${trim(v.min / k)} to ${withUnit(v.max)}`;
  if (typeof v === 'string') return v === '' ? '(empty)' : v;
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  return withUnit(v);
}

/** What the box shows right now, with its unit, for the plain sentence under a setting. */
export function shownDraft(s: SettingView, d: Draft | undefined): string {
  const u = unitLabel(s);
  const tail = u === '×' || u === '%' ? u : u ? ` ${u}` : '';
  if (d && typeof d === 'object') return `${d.min} to ${d.max}${tail}`;
  if (typeof d === 'boolean') return d ? 'on' : 'off';
  return `${d === '' || d === undefined ? '…' : d}${tail}`;
}

export interface TableBlock { name: string; about?: string; cols: string[]; games: { game: string; cells: Record<string, SettingView> }[] }
export interface GroupBlock { name: string; rows: SettingView[]; fine: SettingView[]; tables: TableBlock[] }

/**
 * The page's blocks, in the order the server listed them: single settings stay rows; settings that carry a `table` are pivoted
 * into one table per `table.name` (rows are games, columns are the settings); `advanced` ones go under "Fine tuning".
 */
export function blocksOf(list: SettingView[]): GroupBlock[] {
  const groups: GroupBlock[] = [];
  for (const s of list) {
    let g = groups.find((x) => x.name === s.group);
    if (!g) { g = { name: s.group, rows: [], fine: [], tables: [] }; groups.push(g); }
    if (s.table) {
      let t = g.tables.find((x) => x.name === s.table!.name);
      if (!t) { t = { name: s.table.name, about: s.table.about, cols: [], games: [] }; g.tables.push(t); }
      if (!t.cols.includes(s.table.col)) t.cols.push(s.table.col);
      let r = t.games.find((x) => x.game === s.table!.row);
      if (!r) { r = { game: s.table.row, cells: {} }; t.games.push(r); }
      r.cells[s.table.col] = s;
    } else if (s.advanced) g.fine.push(s);
    else g.rows.push(s);
  }
  return groups;
}

/** One line for a closed table: "all at the default: 15 s ... · 10 s ...", or how many differ. */
export function tableSummary(t: TableBlock): { games: number; away: number; allSame: boolean; line: string } {
  const cells = t.games.flatMap((r) => Object.values(r.cells));
  const first = t.games[0];
  const line = first ? t.cols.map((c) => `${c}: ${formatValue(first.cells[c].value, first.cells[c])}`).join(' · ') : '';
  return {
    games: t.games.length,
    away: cells.filter((s) => !s.isDefault).length,
    allSame: t.cols.every((c) => new Set(t.games.map((r) => JSON.stringify(r.cells[c].value))).size === 1),
    line,
  };
}

const NAMES: Record<string, string> = { tictactoe: 'Tic-tac-toe', connect4: 'Connect 4' };
export const gameName = (g: string): string => NAMES[g] ?? g.charAt(0).toUpperCase() + g.slice(1);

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
