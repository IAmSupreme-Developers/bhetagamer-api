/** The two discs. Red always moves first. */
export type Disc = 'red' | 'yellow';

/** One board cell: a disc, or null when empty. */
export type Cell = Disc | null;

/** Optional board settings for initialState(). Anything left out (undefined or null) uses the standard value. */
export interface C4Config {
  /** 1 to 20. Standard: 6. */
  rows?: number;
  /** 1 to 20. Standard: 7. */
  cols?: number;
  /** Discs in a line needed to win: at least 2 and no longer than the larger of rows and cols. Standard: 4. */
  winLength?: number;
}

/**
 * Full game state. Plain JSON only (safe to store, send and rebuild).
 * `board` is row-major with rows * cols entries: index = row * cols + col, row 0 at the top.
 * Gravity pulls discs toward the highest row number (the bottom).
 */
export interface C4State {
  rows: number;
  cols: number;
  winLength: number;
  board: Cell[];
  turn: Disc;
}

/** A move is the column (0 to cols - 1) the current player drops a disc into. Matches the server's game:move `column`. */
export interface C4Move {
  column: number;
}

/** Things that happened when a move was applied. `index` is the landing cell: row * cols + column. */
export type C4Event = { type: 'dropped'; disc: Disc; column: number; row: number; index: number };

export type C4Status =
  | { over: false }
  | {
      over: true;
      /** The winning disc, or null for a draw. */
      winner: Disc | null;
      reason: 'line' | 'draw';
      /** The winLength winning cell indexes, or null for a draw. */
      winningCells: number[] | null;
    };

export type RejectReason = 'game_over' | 'bad_column' | 'column_full';

export type MoveResult =
  | { ok: true; state: C4State; events: C4Event[] }
  | { ok: false; reason: RejectReason };
