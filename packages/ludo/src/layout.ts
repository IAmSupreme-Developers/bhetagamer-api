import { GRID_SIZE } from './constants';
import type { LudoColor } from './types';

export type Cell = readonly [row: number, col: number];

/**
 * Reference drawing: a 15 by 15 grid, cells are [row, col]. Optional. The
 * topology (position numbers) is the contract; tenants with their own board
 * art can ignore this table. scripts/gen-layout.ts rebuilds the ring from the
 * documented construction and compares it with these literals.
 */
export const LAYOUT_15 = {
  grid: GRID_SIZE,
  /** 52 cells, ring position 0 to 51: red 0-12, blue 13-25, yellow 26-38, green 39-51. */
  ring: [
    [6,1], [6,2], [6,3], [6,4], [6,5], [5,6], [4,6], [3,6], [2,6], [1,6], [0,6], [0,7], [0,8],
    [1,8], [2,8], [3,8], [4,8], [5,8], [6,9], [6,10], [6,11], [6,12], [6,13], [6,14], [7,14], [8,14],
    [8,13], [8,12], [8,11], [8,10], [8,9], [9,8], [10,8], [11,8], [12,8], [13,8], [14,8], [14,7], [14,6],
    [13,6], [12,6], [11,6], [10,6], [9,6], [8,5], [8,4], [8,3], [8,2], [8,1], [8,0], [7,0], [6,0],
  ] as ReadonlyArray<Cell>,
  /** Five cells per colour for positions 52 to 56. */
  stretch: {
    red: [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
    blue: [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],
    yellow: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]],
    green: [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
  } as Readonly<Record<LudoColor, ReadonlyArray<Cell>>>,
  /** Base slots per colour, indexed by token index 0 to 3. */
  slots: {
    red: [[2, 2], [2, 3], [3, 2], [3, 3]],
    blue: [[2, 11], [2, 12], [3, 11], [3, 12]],
    yellow: [[11, 11], [11, 12], [12, 11], [12, 12]],
    green: [[11, 2], [11, 3], [12, 2], [12, 3]],
  } as Readonly<Record<LudoColor, ReadonlyArray<Cell>>>,
  /** Cell of position 57 (finished). */
  center: [7, 7] as Cell,
  /** Top-left cell of each colour's 6 by 6 corner. */
  homeOrigin: {
    red: [0, 0],
    blue: [0, 9],
    yellow: [9, 9],
    green: [9, 0],
  } as Readonly<Record<LudoColor, Cell>>,
};

/** Ring cell for position 0 to 51, otherwise null. */
export function ringCell(position: number): [number, number] | null {
  if (!Number.isInteger(position) || position < 0 || position > 51) return null;
  const c = LAYOUT_15.ring[position];
  return [c[0], c[1]];
}

/**
 * Cell for any position from -1 (the colour's base slot for tokenIndex) to 57
 * (centre). Null for anything else, or for an unknown colour or token index.
 */
export function cellFor(color: LudoColor, position: number, tokenIndex: number = 0): [number, number] | null {
  if (!Number.isInteger(position)) return null;
  let c: Cell | undefined;
  if (position === -1) c = LAYOUT_15.slots[color] && LAYOUT_15.slots[color][tokenIndex];
  else if (position >= 0 && position <= 51) c = LAYOUT_15.ring[position];
  else if (position >= 52 && position <= 56) c = LAYOUT_15.stretch[color] && LAYOUT_15.stretch[color][position - 52];
  else if (position === 57) c = LAYOUT_15.center;
  return c ? [c[0], c[1]] : null;
}
