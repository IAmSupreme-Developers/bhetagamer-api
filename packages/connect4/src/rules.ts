import type { Disc } from './types';

export const DEFAULT_ROWS = 6;
export const DEFAULT_COLS = 7;
export const DEFAULT_WIN_LENGTH = 4;
export const MIN_WIN_LENGTH = 2;
export const MAX_DIMENSION = 20;
export const FIRST_DISC: Disc = 'red';

/** Human-readable rules. The README must contain every line, so docs cannot drift from code (a test checks it). */
export const RULES = Object.freeze({
  defaultRows: DEFAULT_ROWS,
  defaultCols: DEFAULT_COLS,
  defaultWinLength: DEFAULT_WIN_LENGTH,
  firstDisc: FIRST_DISC,
  maxDimension: MAX_DIMENSION,
  description: Object.freeze([
    'Two players, red and yellow, take turns dropping a disc into a column of the board. Red moves first.',
    'A disc falls to the lowest empty cell of its column.',
    `The standard board is ${DEFAULT_ROWS} rows by ${DEFAULT_COLS} columns, and a player needs ${DEFAULT_WIN_LENGTH} discs in a row, column or diagonal to win.`,
    `Other sizes are allowed: rows and columns from 1 to ${MAX_DIMENSION}, and a win length of at least ${MIN_WIN_LENGTH} that is no longer than the larger of rows and columns.`,
    'If the board is full and nobody has a line, the game is a draw.',
    'A full column cannot be chosen, and no moves are accepted after the game is over.',
    'When a line is longer than the win length, or a move makes several lines, the reported winningCells are the first line found when scanning rows, then columns, then down-right diagonals, then down-left diagonals.',
  ]),
});
