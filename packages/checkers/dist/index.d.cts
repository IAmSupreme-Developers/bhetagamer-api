/** The two sides. Red plays first from the bottom of the board; black starts at the top. */
type Player = 'red' | 'black';
type PieceType = 'man' | 'king';
interface Piece {
    player: Player;
    type: PieceType;
}
/** One board square: a piece, or null when empty. */
type Cell = Piece | null;
/**
 * Full game state. Plain JSON only (safe to store, send and rebuild).
 * `board` has 64 entries, row-major: index = row * 8 + col, row 0 at the top, so red starts on rows 5 to 7.
 * Pieces live on the dark squares only (row + col is odd).
 */
interface CkState {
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
interface CkMove {
    from: number;
    path: number[];
    captures: number[];
}
/** The shape older apps send and receive: no path, only the end square. See findLegacyMove / toLegacyMove. */
interface LegacyMove {
    from: number;
    to: number;
    captures?: number[];
}
type CkEvent = {
    type: 'moved';
    player: Player;
    from: number;
    to: number;
    path: number[];
} | {
    type: 'captured';
    player: Player;
    squares: number[];
} | {
    type: 'promoted';
    player: Player;
    square: number;
};
type CkStatus = {
    over: false;
} | {
    over: true;
    /** The winner, or null for a draw. */
    winner: Player | null;
    reason: 'no_moves' | 'no_pieces' | 'no_progress';
};
type RejectReason = 'game_over' | 'illegal_move';
type MoveResult = {
    ok: true;
    state: CkState;
    events: CkEvent[];
} | {
    ok: false;
    reason: RejectReason;
};
type LegacyResult = {
    ok: true;
    move: CkMove;
} | {
    ok: false;
    reason: 'illegal_move';
};
/**
 * What a finished match is recorded as (the server sends it to the tenant in the `game.ended` webhook, which keeps it).
 * `moves` are the whole turns played, oldest first, each with its full path and captures, whichever shape they were given in
 * (the old `{ from, to, captures? }` or the package's own). `snapshot` is the final state. Replaying `moves` from
 * `initialState()` with `applyMove` gives `snapshot` back; `buildMatchRecord` guarantees it. `rulesVersion` is the
 * RULES_VERSION of the rules that produced the record.
 */
interface CkMatchRecord {
    moves: CkMove[];
    snapshot: CkState;
    rulesVersion: string;
}
type MatchRecordResult = {
    ok: true;
    record: CkMatchRecord;
} | {
    ok: false;
    reason: RejectReason; /** Index in `moves` of the first move that is not legal. */
    at: number;
};

declare function otherPlayer(player: Player): Player;
/** The standard opening: 12 men each on the dark squares, red (bottom) to move. */
declare function initialState(): CkState;
/** Shape check for state that came from storage or the network. Pieces must sit on dark squares. */
declare function isCkState(value: unknown): value is CkState;
/**
 * Win, draw or still going. The side to move loses when it has no legal move (this covers having no pieces);
 * 'no_pieces' is the same win reported when the side that just moved has taken every opposing piece in a loaded position;
 * 'no_progress' is the draw by NO_PROGRESS_PLIES.
 */
declare function status(state: CkState): CkStatus;
/**
 * Every legal move for the side to move, already filtered for the forced-capture rule (empty once the game is over).
 * Pass `from` to keep only the moves of the piece on that square.
 */
declare function legalMoves(state: CkState, from?: number): CkMove[];
/**
 * Apply a move. Never mutates `state`. Accepts untrusted input: the move is matched against the legal moves by
 * `from`, `path` and `captures`, and the matched legal move is what gets applied, so a client can never choose what
 * is captured. Anything that is not exactly one legal move is rejected with 'illegal_move'.
 */
declare function applyMove(state: CkState, move: CkMove): MoveResult;

/** Board index of the square at (row, col). Row 0 is the top row. */
declare function cellIndex(row: number, col: number): number;
/** The (row, col) of a board index. */
declare function cellRowCol(index: number): {
    row: number;
    col: number;
};
/** True for the dark squares, the only ones pieces use (row + col is odd). */
declare function isDarkSquare(index: number): boolean;
/** The row where a man of this player is crowned. */
declare function crowningRow(player: Player): number;
/**
 * Where a board index appears when the board is drawn from `perspective`'s side. Red is canonical (red at the bottom),
 * so red sees the index unchanged and black sees the board turned half a circle: 63 - index. It is its own inverse.
 * Rules code never uses it; it is only for drawing.
 */
declare function toView(index: number, perspective: Player): number;
/** The inverse of toView (the same function: turning half a circle twice is no turn). */
declare function fromView(viewIndex: number, perspective: Player): number;

/**
 * Wire compatibility with apps built before moves had paths. The old move was { from, to, captures? } (captures left
 * out for a quiet move). New code should use CkMove; these two helpers exist so a server can accept and send both.
 */
declare function toLegacyMove(move: CkMove): LegacyMove;
/**
 * Turn an old { from, to, captures? } into the one legal move it means. The captures list is only used to choose
 * between legal moves (as a set, a missing list meaning none) and is never applied, so it cannot delete anything.
 * No match gives 'illegal_move'. If two routes end on the same square and take the same pieces (a king going round a
 * ring either way) they leave exactly the same position, so the first one is used.
 */
declare function findLegacyMove(state: CkState, legacy: LegacyMove): LegacyResult;
/** The old server wording for how a game ended, so older apps keep seeing the strings they know. */
declare const LEGACY_REASON_TEXT: Readonly<{
    readonly no_moves: "No valid moves";
    readonly no_pieces: "All pieces captured";
    readonly no_progress: "Move limit reached";
}>;

/**
 * The record of a played match, built by replaying its turns from the standard opening. Each move may be in the package's
 * own shape (`{ from, path, captures }`) or the old one (`{ from, to, captures? }`, what the server has always stored): an old
 * move is matched against the legal moves first, exactly as the server does when a client sends one. A turn that is not legal
 * at its point gives `{ ok: false, reason, at }` instead of a record, `at` being the index of the first such turn.
 *
 * Routes that end on the same square and take the same pieces leave the same position, so an old-shape move that fits two of
 * them is read as the first, and the snapshot is the same either way.
 */
declare function buildMatchRecord(moves: ReadonlyArray<CkMove | LegacyMove>): MatchRecordResult;

/**
 * chess.js-style wrapper around the pure functions. The class is a convenience only:
 * never store it in game state or send it over a socket; use state() for that.
 *
 *   new Checkers()               the standard opening
 *   new Checkers(savedState)     rebuild from state() output
 */
declare class Checkers {
    private current;
    constructor(state?: CkState);
    /** Legal moves for the side to move; pass a square to get only that piece's moves. */
    moves(from?: number): CkMove[];
    /** Play a move (a CkMove). Returns the result and updates the game on success. */
    move(move: CkMove): MoveResult;
    turn(): Player;
    board(): Cell[];
    status(): CkStatus;
    isGameOver(): boolean;
    /** A plain-JSON copy of the state, safe to store or send. */
    state(): CkState;
    load(state: CkState): void;
    reset(): void;
}

declare const BOARD_SIZE = 8;
declare const SQUARES = 64;
declare const FIRST_PLAYER: Player;
declare const PIECES_PER_SIDE = 12;
/** A draw is declared after this many plies with no capture and no man move. */
declare const NO_PROGRESS_PLIES = 80;
/** Human-readable rules. The README must contain every line, so docs cannot drift from code (a test checks it). */
declare const RULES: Readonly<{
    boardSize: 8;
    firstPlayer: "red";
    piecesPerSide: 12;
    noProgressPlies: 80;
    description: readonly string[];
}>;

declare const RULES_VERSION = "0.1.0";

export { BOARD_SIZE, type Cell, Checkers, type CkEvent, type CkMatchRecord, type CkMove, type CkState, type CkStatus, FIRST_PLAYER, LEGACY_REASON_TEXT, type LegacyMove, type LegacyResult, type MatchRecordResult, type MoveResult, NO_PROGRESS_PLIES, PIECES_PER_SIDE, type Piece, type PieceType, type Player, RULES, RULES_VERSION, type RejectReason, SQUARES, applyMove, buildMatchRecord, cellIndex, cellRowCol, crowningRow, findLegacyMove, fromView, initialState, isCkState, isDarkSquare, legalMoves, otherPlayer, status, toLegacyMove, toView };
