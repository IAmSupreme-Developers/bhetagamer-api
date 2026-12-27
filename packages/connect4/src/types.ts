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

/**
 * What a finished match is recorded as (the server sends it to the tenant in the `game.ended` webhook, which keeps it).
 * `moves` are the columns dropped into, oldest first (red made the first move, so odd positions are yellow). `snapshot` is
 * the final state. Replaying `moves` from `initialState(config)` with `applyMove` gives `snapshot` back; `buildMatchRecord`
 * guarantees it. The board settings are inside `snapshot` (`rows`, `cols`, `winLength`).
 */
export interface C4MatchRecord {
  moves: number[];
  snapshot: C4State;
  /** RULES_VERSION of the rules that produced the record. */
  rulesVersion: string;
}

export type MatchRecordResult =
  | { ok: true; record: C4MatchRecord }
  | { ok: false; reason: RejectReason; /** Index in `moves` of the first move that is not legal. */ at: number };
