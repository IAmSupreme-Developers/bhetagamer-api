/** The two sides. Red plays first from the bottom of the board; black starts at the top. */
export type Player = 'red' | 'black';

export type PieceType = 'man' | 'king';

export interface Piece {
  player: Player;
  type: PieceType;
}

/** One board square: a piece, or null when empty. */
export type Cell = Piece | null;

/**
 * Full game state. Plain JSON only (safe to store, send and rebuild).
 * `board` has 64 entries, row-major: index = row * 8 + col, row 0 at the top, so red starts on rows 5 to 7.
 * Pieces live on the dark squares only (row + col is odd).
 */
export interface CkState {
  board: Cell[];
  turn: Player;
  /** Plies since the last capture or man move. The draw rule reads it, and it lives in state so it survives a rebuild. */
  halfmoveClock: number;
}

/**
 * One whole turn. `path` is every square the piece lands on after `from`, in order (one entry for a quiet move
 * or a single jump). `captures` are the squares of the captured pieces, in order (empty for a quiet move).
 * Two routes that end on the same square are two different moves.
 */
export interface CkMove {
  from: number;
  path: number[];
  captures: number[];
}

/** The shape older apps send and receive: no path, only the end square. See findLegacyMove / toLegacyMove. */
export interface LegacyMove {
  from: number;
  to: number;
  captures?: number[];
}

export type CkEvent =
  | { type: 'moved'; player: Player; from: number; to: number; path: number[] }
  | { type: 'captured'; player: Player; squares: number[] }
  | { type: 'promoted'; player: Player; square: number };

export type CkStatus =
  | { over: false }
  | {
      over: true;
      /** The winner, or null for a draw. */
      winner: Player | null;
      reason: 'no_moves' | 'no_pieces' | 'no_progress';
    };

export type RejectReason = 'game_over' | 'illegal_move';

export type MoveResult =
  | { ok: true; state: CkState; events: CkEvent[] }
  | { ok: false; reason: RejectReason };

export type LegacyResult =
  | { ok: true; move: CkMove }
  | { ok: false; reason: 'illegal_move' };

/**
 * What a finished match is recorded as (the server sends it to the tenant in the `game.ended` webhook, which keeps it).
 * `moves` are the whole turns played, oldest first, each with its full path and captures, whichever shape they were given in
 * (the old `{ from, to, captures? }` or the package's own). `snapshot` is the final state. Replaying `moves` from
 * `initialState()` with `applyMove` gives `snapshot` back; `buildMatchRecord` guarantees it. `rulesVersion` is the
 * RULES_VERSION of the rules that produced the record.
 */
export interface CkMatchRecord {
  moves: CkMove[];
  snapshot: CkState;
  rulesVersion: string;
}

export type MatchRecordResult =
  | { ok: true; record: CkMatchRecord }
  | { ok: false; reason: RejectReason; /** Index in `moves` of the first move that is not legal. */ at: number };
