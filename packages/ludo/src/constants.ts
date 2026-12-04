import type { LudoColor } from './types';

/** Position of a token that has not left its base. */
export const BASE = -1;
/** Number of cells on the shared outer ring (positions 0 to 51). */
export const RING_SIZE = 52;
/** Position of the first cell of a colour's own home stretch. */
export const STRETCH_START = 52;
/** Number of cells in a home stretch (positions 52 to 56). */
export const STRETCH_LEN = 5;
/** Position of a token that has finished (the centre of the board). */
export const FINISHED = 57;
/** Side of the reference drawing grid (LAYOUT_15). */
export const GRID_SIZE = 15;

/** Colours in turn order, clockwise: red top-left, blue top-right, yellow bottom-right, green bottom-left. */
export const LUDO_COLORS: readonly LudoColor[] = ['red', 'blue', 'yellow', 'green'];

/** Ring position a token lands on when it leaves base. */
export const COLOR_START: Readonly<Record<LudoColor, number>> = {
  red: 0,
  blue: 13,
  yellow: 26,
  green: 39,
};
