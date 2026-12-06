import type { Cell, CkState, Player } from '../src/index';

/**
 * Build a state from 8 rows of 8 characters, top row first:
 *   r red man, R red king, b black man, B black king, . empty.
 * Pieces must be on dark squares (row + col odd).
 */
export function fromPicture(rows: string[], turn: Player, halfmoveClock = 0): CkState {
  if (rows.length !== 8) throw new Error('need 8 rows');
  const board: Cell[] = [];
  rows.forEach((row, r) => {
    if (row.length !== 8) throw new Error(`row ${r} needs 8 characters`);
    [...row].forEach((ch, c) => {
      if (ch === '.') return board.push(null);
      if ((r + c) % 2 !== 1) throw new Error(`piece on a light square at row ${r}, col ${c}`);
      if (ch === 'r') return board.push({ player: 'red', type: 'man' });
      if (ch === 'R') return board.push({ player: 'red', type: 'king' });
      if (ch === 'b') return board.push({ player: 'black', type: 'man' });
      if (ch === 'B') return board.push({ player: 'black', type: 'king' });
      throw new Error(`bad character ${ch}`);
    });
  });
  return { board, turn, halfmoveClock };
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
