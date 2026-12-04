import type { C4State, Cell, Disc } from '../src/index';

/** Build a state from rows of 'R' (red), 'Y' (yellow) and '.' (empty), top row first. */
export function fromRows(rows: string[], turn: Disc, winLength = 4): C4State {
  const cols = rows[0]!.length;
  const board: Cell[] = [];
  for (const row of rows) {
    if (row.length !== cols) throw new Error('ragged rows');
    for (const ch of row) board.push(ch === 'R' ? 'red' : ch === 'Y' ? 'yellow' : null);
  }
  return { rows: rows.length, cols, winLength, board, turn };
}

/** Swap every red and yellow in a rows picture. */
export function swapColors(rows: string[]): string[] {
  return rows.map((r) => r.replace(/[RY]/g, (c) => (c === 'R' ? 'Y' : 'R')));
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
