import type { C4State } from './types';

/** Board index of the cell at (row, col). Row 0 is the top row. */
export function cellIndex(row: number, col: number, cols: number): number {
  return row * cols + col;
}

/** The (row, col) of a board index. */
export function cellRowCol(index: number, cols: number): { row: number; col: number } {
  return { row: Math.floor(index / cols), col: index % cols };
}

/** Mirror a column left-to-right (for a left-handed layout). Applying it twice gives the original column. */
export function mirrorColumn(column: number, cols: number): number {
  return cols - 1 - column;
}

/** Mirror a board index left-to-right. Applying it twice gives the original index. */
export function mirrorIndex(index: number, cols: number): number {
  const { row, col } = cellRowCol(index, cols);
  return cellIndex(row, mirrorColumn(col, cols), cols);
}

/**
 * The row a disc dropped into `column` would land on (row 0 is the top), or -1 when the column
 * is full or `column` is not an integer inside the board. Pure geometry: it does not look at whose
 * turn it is or whether the game is over. Useful for drop animations and previews.
 */
export function landingRow(state: Pick<C4State, 'rows' | 'cols' | 'board'>, column: number): number {
  if (typeof column !== 'number' || !Number.isInteger(column) || column < 0 || column >= state.cols) return -1;
  for (let row = state.rows - 1; row >= 0; row--) {
    if (state.board[cellIndex(row, column, state.cols)] === null) return row;
  }
  return -1;
}
