/** The two discs. Red always moves first. */
type Disc = 'red' | 'yellow';
/** One board cell: a disc, or null when empty. */
type Cell = Disc | null;
/** Optional board settings for initialState(). Anything left out (undefined or null) uses the standard value. */
interface C4Config {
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
interface C4State {
    rows: number;
    cols: number;
    winLength: number;
    board: Cell[];
    turn: Disc;
}
/** A move is the column (0 to cols - 1) the current player drops a disc into. Matches the server's game:move `column`. */
interface C4Move {
    column: number;
}
/** Things that happened when a move was applied. `index` is the landing cell: row * cols + column. */
type C4Event = {
    type: 'dropped';
    disc: Disc;
    column: number;
    row: number;
    index: number;
};
type C4Status = {
    over: false;
} | {
    over: true;
    /** The winning disc, or null for a draw. */
    winner: Disc | null;
    reason: 'line' | 'draw';
    /** The winLength winning cell indexes, or null for a draw. */
    winningCells: number[] | null;
};
type RejectReason = 'game_over' | 'bad_column' | 'column_full';
type MoveResult = {
    ok: true;
    state: C4State;
    events: C4Event[];
} | {
    ok: false;
    reason: RejectReason;
};
/**
 * What a finished match is recorded as (the server sends it to the tenant in the `game.ended` webhook, which keeps it).
 * `moves` are the columns dropped into, oldest first (red made the first move, so odd positions are yellow). `snapshot` is
 * the final state. Replaying `moves` from `initialState(config)` with `applyMove` gives `snapshot` back; `buildMatchRecord`
 * guarantees it. The board settings are inside `snapshot` (`rows`, `cols`, `winLength`).
 */
interface C4MatchRecord {
    moves: number[];
    snapshot: C4State;
    /** RULES_VERSION of the rules that produced the record. */
    rulesVersion: string;
}
type MatchRecordResult = {
    ok: true;
    record: C4MatchRecord;
} | {
    ok: false;
    reason: RejectReason; /** Index in `moves` of the first move that is not legal. */
    at: number;
};

/**
 * A fresh game: empty board, red to move. With no argument it is the standard 6 x 7 board with a
 * win length of 4. Throws a RangeError for settings that make no sense (this is a programming error,
 * not player input).
 */
declare function initialState(config?: C4Config): C4State;
declare function otherDisc(disc: Disc): Disc;
/** Shape check for state that came from storage or the network. Does not check disc counts or gravity. */
declare function isC4State(value: unknown): value is C4State;
/**
 * Win, draw or still going. The first line found wins the report: rows (top to bottom, left to right),
 * then columns, then down-right diagonals, then down-left diagonals. This is the scan order the server
 * has always used, so `winningCells` is identical on both sides even for a line longer than winLength.
 */
declare function status(state: C4State): C4Status;
/** The columns that can still take a disc (empty once the game is over). */
declare function legalColumns(state: C4State): number[];
/** Every legal move for the player to move (empty once the game is over). */
declare function legalMoves(state: C4State): C4Move[];
/**
 * Apply a move. Never mutates `state`. Accepts untrusted input: anything that is not an integer
 * column inside the board is rejected with 'bad_column'; a full column gives 'column_full'.
 */
declare function applyMove(state: C4State, move: C4Move): MoveResult;
/** Shorthand for applyMove(state, { column }). */
declare function drop(state: C4State, column: number): MoveResult;
/**
 * The record of a played match, built by replaying its columns from a fresh game (same board settings as the match; the
 * standard 6 x 7, four in a row, when `config` is left out). The tenant keeps what this returns, so it must agree with the
 * rules: a move that is not legal at its turn gives `{ ok: false, reason, at }` instead of a record, with `at` the index of
 * the first such move. Throws RangeError for impossible board settings, like `initialState`.
 */
declare function buildMatchRecord(moves: readonly number[], config?: C4Config): MatchRecordResult;

/** Board index of the cell at (row, col). Row 0 is the top row. */
declare function cellIndex(row: number, col: number, cols: number): number;
/** The (row, col) of a board index. */
declare function cellRowCol(index: number, cols: number): {
    row: number;
    col: number;
};
/** Mirror a column left-to-right (for a left-handed layout). Applying it twice gives the original column. */
declare function mirrorColumn(column: number, cols: number): number;
/** Mirror a board index left-to-right. Applying it twice gives the original index. */
declare function mirrorIndex(index: number, cols: number): number;
/**
 * The row a disc dropped into `column` would land on (row 0 is the top), or -1 when the column
 * is full or `column` is not an integer inside the board. Pure geometry: it does not look at whose
 * turn it is or whether the game is over. Useful for drop animations and previews.
 */
declare function landingRow(state: Pick<C4State, 'rows' | 'cols' | 'board'>, column: number): number;

/**
 * chess.js-style wrapper around the pure functions. The class is a convenience only:
 * never store it in game state or send it over a socket; use state() for that.
 *
 *   new Connect4()                       standard 6 x 7 board
 *   new Connect4({ rows: 5, cols: 5 })   a variant (see C4Config)
 *   new Connect4(savedState)             rebuild from state() output
 */
declare class Connect4 {
    private current;
    constructor(stateOrConfig?: C4State | C4Config);
    /** Legal moves for the player to move. */
    moves(): C4Move[];
    /** Columns that can still take a disc. */
    columns(): number[];
    /** Drop a disc (a { column } object or a bare column number). Returns the result and updates the game on success. */
    move(move: C4Move | number): MoveResult;
    turn(): Disc;
    rows(): number;
    cols(): number;
    winLength(): number;
    board(): Cell[];
    status(): C4Status;
    isGameOver(): boolean;
    /** A plain-JSON copy of the state, safe to store or send. */
    state(): C4State;
    load(state: C4State): void;
    /** Back to an empty board of the same size and win length. */
    reset(): void;
}

declare const DEFAULT_ROWS = 6;
declare const DEFAULT_COLS = 7;
declare const DEFAULT_WIN_LENGTH = 4;
declare const MIN_WIN_LENGTH = 2;
declare const MAX_DIMENSION = 20;
declare const FIRST_DISC: Disc;
/** Human-readable rules. The README must contain every line, so docs cannot drift from code (a test checks it). */
declare const RULES: Readonly<{
    defaultRows: 6;
    defaultCols: 7;
    defaultWinLength: 4;
    firstDisc: "red";
    maxDimension: 20;
    description: readonly string[];
}>;

declare const RULES_VERSION = "0.1.0";

export { type C4Config, type C4Event, type C4MatchRecord, type C4Move, type C4State, type C4Status, type Cell, Connect4, DEFAULT_COLS, DEFAULT_ROWS, DEFAULT_WIN_LENGTH, type Disc, FIRST_DISC, MAX_DIMENSION, MIN_WIN_LENGTH, type MatchRecordResult, type MoveResult, RULES, RULES_VERSION, type RejectReason, applyMove, buildMatchRecord, cellIndex, cellRowCol, drop, initialState, isC4State, landingRow, legalColumns, legalMoves, mirrorColumn, mirrorIndex, otherDisc, status };
