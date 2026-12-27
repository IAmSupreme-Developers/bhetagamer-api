/** The two marks. X always moves first. */
type Mark = 'X' | 'O';
/** One board cell: a mark, or null when empty. */
type Cell = Mark | null;
/**
 * Full game state. Plain JSON only (safe to store, send and rebuild).
 * `board` is row-major with 9 entries: index = row * 3 + col, row 0 at the top.
 */
interface TttState {
    board: Cell[];
    turn: Mark;
}
/** A move is the cell index (0 to 8) the current player marks. */
interface TttMove {
    cell: number;
}
/** Things that happened when a move was applied. */
type TttEvent = {
    type: 'placed';
    mark: Mark;
    cell: number;
};
type TttStatus = {
    over: false;
} | {
    over: true;
    /** The winning mark, or null for a draw. */
    winner: Mark | null;
    reason: 'line' | 'draw';
    /** The three winning cell indexes, or null for a draw. */
    winningLine: number[] | null;
};
type RejectReason = 'game_over' | 'bad_cell' | 'occupied';
type MoveResult = {
    ok: true;
    state: TttState;
    events: TttEvent[];
} | {
    ok: false;
    reason: RejectReason;
};
/**
 * What a finished match is recorded as (the server sends it to the tenant in the `game.ended` webhook, which keeps it).
 * `moves` are the cells marked, oldest first. `snapshot` is the final state. Replaying `moves` from `initialState()`
 * with `applyMove` gives `snapshot` back; `buildMatchRecord` guarantees it.
 */
interface TttMatchRecord {
    /** Cell indexes 0 to 8 in the order they were marked. X made the first move, so odd positions are O. */
    moves: number[];
    /** The state after the last move: the final board, and whose turn it would be next. */
    snapshot: TttState;
    /** RULES_VERSION of the rules that produced the record. */
    rulesVersion: string;
}
type MatchRecordResult = {
    ok: true;
    record: TttMatchRecord;
} | {
    ok: false;
    reason: RejectReason; /** Index in `moves` of the first move that is not legal. */
    at: number;
};

/** A fresh game: empty board, X to move. */
declare function initialState(): TttState;
declare function otherMark(mark: Mark): Mark;
/** Shape check for state that came from storage or the network. Does not check move counts. */
declare function isTttState(value: unknown): value is TttState;
/** Win, draw or still going. */
declare function status(state: TttState): TttStatus;
/** Every legal move for the player to move (empty once the game is over). */
declare function legalMoves(state: TttState): TttMove[];
/**
 * Apply a move. Never mutates `state`. Accepts untrusted input: anything that is
 * not an integer cell 0 to 8 is rejected with 'bad_cell'.
 */
declare function applyMove(state: TttState, move: TttMove): MoveResult;
/**
 * The record of a finished (or abandoned) match, built by replaying `moves` from a fresh game, so the snapshot always
 * agrees with the moves. A move that is not legal at its turn gives `{ ok: false, at }` instead of a record.
 */
declare function buildMatchRecord(moves: readonly number[]): MatchRecordResult;

/**
 * chess.js-style wrapper around the pure functions. The class is a convenience only:
 * never store it in game state or send it over a socket; use state() for that.
 */
declare class TicTacToe {
    private current;
    constructor(state?: TttState);
    /** Legal moves for the player to move. */
    moves(): TttMove[];
    /** Play a move (a { cell } object or a bare cell number). Returns the result and updates the game on success. */
    move(move: TttMove | number): MoveResult;
    turn(): Mark;
    board(): Cell[];
    status(): TttStatus;
    isGameOver(): boolean;
    /** A plain-JSON copy of the state, safe to store or send. */
    state(): TttState;
    load(state: TttState): void;
    reset(): void;
}

declare const BOARD_SIZE = 9;
declare const FIRST_MARK: Mark;
/**
 * The eight winning lines (rows, columns, diagonals) as cell indexes.
 * UIs should highlight the `winningLine` from status(); this table is exported
 * so a client can also draw or test lines without re-deriving them.
 */
declare const WINNING_LINES: ReadonlyArray<readonly [number, number, number]>;
/** Human-readable rules. The README is generated from this so docs cannot drift. */
declare const RULES: Readonly<{
    boardSize: 9;
    firstMark: "X";
    description: readonly string[];
}>;

declare const RULES_VERSION = "0.1.2";

export { BOARD_SIZE, type Cell, FIRST_MARK, type Mark, type MatchRecordResult, type MoveResult, RULES, RULES_VERSION, type RejectReason, TicTacToe, type TttEvent, type TttMatchRecord, type TttMove, type TttState, type TttStatus, WINNING_LINES, applyMove, buildMatchRecord, initialState, isTttState, legalMoves, otherMark, status };
