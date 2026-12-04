import type { Mark } from './types';

export const BOARD_SIZE = 9;
export const FIRST_MARK: Mark = 'X';

/**
 * The eight winning lines (rows, columns, diagonals) as cell indexes.
 * UIs should highlight the `winningLine` from status(); this table is exported
 * so a client can also draw or test lines without re-deriving them.
 */
export const WINNING_LINES: ReadonlyArray<readonly [number, number, number]> = Object.freeze([
  Object.freeze([0, 1, 2] as const),
  Object.freeze([3, 4, 5] as const),
  Object.freeze([6, 7, 8] as const),
  Object.freeze([0, 3, 6] as const),
  Object.freeze([1, 4, 7] as const),
  Object.freeze([2, 5, 8] as const),
  Object.freeze([0, 4, 8] as const),
  Object.freeze([2, 4, 6] as const),
]);

/** Human-readable rules. The README is generated from this so docs cannot drift. */
export const RULES = Object.freeze({
  boardSize: BOARD_SIZE,
  firstMark: FIRST_MARK,
  description: Object.freeze([
    'Two players, X and O, take turns marking an empty cell of a 3x3 board. X moves first.',
    'The first player to mark three cells in a row, column or diagonal wins.',
    'If all nine cells are marked and nobody has a line, the game is a draw.',
    'No moves are accepted after the game is over.',
  ]),
});
