/** The two marks. X always moves first. */
export type Mark = 'X' | 'O';

/** One board cell: a mark, or null when empty. */
export type Cell = Mark | null;

/**
 * Full game state. Plain JSON only (safe to store, send and rebuild).
 * `board` is row-major with 9 entries: index = row * 3 + col, row 0 at the top.
 */
export interface TttState {
  board: Cell[];
  turn: Mark;
}

/** A move is the cell index (0 to 8) the current player marks. */
export interface TttMove {
  cell: number;
}

/** Things that happened when a move was applied. */
export type TttEvent = { type: 'placed'; mark: Mark; cell: number };

export type TttStatus =
  | { over: false }
  | {
      over: true;
      /** The winning mark, or null for a draw. */
      winner: Mark | null;
      reason: 'line' | 'draw';
      /** The three winning cell indexes, or null for a draw. */
      winningLine: number[] | null;
    };

export type RejectReason = 'game_over' | 'bad_cell' | 'occupied';

export type MoveResult =
  | { ok: true; state: TttState; events: TttEvent[] }
  | { ok: false; reason: RejectReason };
