import { SQUARES } from './rules';
import type { Player } from './types';

/** Board index of the square at (row, col). Row 0 is the top row. */
export function cellIndex(row: number, col: number): number {
  return row * 8 + col;
}

/** The (row, col) of a board index. */
export function cellRowCol(index: number): { row: number; col: number } {
  return { row: Math.floor(index / 8), col: index % 8 };
}

/** True for the dark squares, the only ones pieces use (row + col is odd). */
export function isDarkSquare(index: number): boolean {
  if (!Number.isInteger(index) || index < 0 || index >= SQUARES) return false;
  const { row, col } = cellRowCol(index);
  return (row + col) % 2 === 1;
}

/** The row where a man of this player is crowned. */
export function crowningRow(player: Player): number {
  return player === 'red' ? 0 : 7;
}

/**
 * Where a board index appears when the board is drawn from `perspective`'s side. Red is canonical (red at the bottom),
 * so red sees the index unchanged and black sees the board turned half a circle: 63 - index. It is its own inverse.
 * Rules code never uses it; it is only for drawing.
 */
export function toView(index: number, perspective: Player): number {
  return perspective === 'red' ? index : SQUARES - 1 - index;
}

/** The inverse of toView (the same function: turning half a circle twice is no turn). */
export function fromView(viewIndex: number, perspective: Player): number {
  return toView(viewIndex, perspective);
}
