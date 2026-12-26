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

/**
 * What a finished match is recorded as (the server sends it to the tenant in the `game.ended` webhook, which keeps it).
 * `moves` are the cells marked, oldest first. `snapshot` is the final state. Replaying `moves` from `initialState()`
 * with `applyMove` gives `snapshot` back; `buildMatchRecord` guarantees it.
 */
export interface TttMatchRecord {
  /** Cell indexes 0 to 8 in the order they were marked. X made the first move, so odd positions are O. */
  moves: number[];
  /** The state after the last move: the final board, and whose turn it would be next. */
  snapshot: TttState;
  /** RULES_VERSION of the rules that produced the record. */
  rulesVersion: string;
}

export type MatchRecordResult =
  | { ok: true; record: TttMatchRecord }
  | { ok: false; reason: RejectReason; /** Index in `moves` of the first move that is not legal. */ at: number };
