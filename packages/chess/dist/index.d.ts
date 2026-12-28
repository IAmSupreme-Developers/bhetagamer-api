import { Chess } from 'chess.js';

type Color = 'white' | 'black';
/** Everything a tenant (or the server's own default) can set for one chess match. See resolveChessConfig. */
interface ChessConfig {
    /** Each side's clock at the start, ms. */
    initialMs: number;
    /** Added to the mover's clock after each move that does not flag, ms. 0 = no increment (today's behaviour). */
    incrementMs: number;
    /** How long a player may sit on their turn before the AFK warning, ms. */
    afkWarnMs: number;
    /** How long before the AFK action (forfeit, or an automatic move when maxAutoMoves > 0), ms. */
    afkTimeoutMs: number;
    /**
     * Automatic moves played for a player who ran out the AFK timeout, in a row, before they forfeit.
     * 0 = no automatic move: the AFK timeout forfeits at once (today's behaviour).
     */
    maxAutoMoves: number;
    /**
     * Draw by threefold repetition (the third time the same position, with the same side to move and rights, has occurred). Default true since
     * 0.2.0 (28 Dec 2026, owner's decision); false = never, which is how chess was served before: the server rebuilt the game from the FEN
     * each move, so repetition could not be seen. Needs the earlier moves: see `tryMove`'s `earlier`.
     */
    repetition: boolean;
}
type MoveInput = string | {
    from: string;
    to: string;
    promotion?: string;
};
/** The move chess.js reports, plus the SAN the package keeps in its move list. */
interface ChessMove {
    from: string;
    to: string;
    san: string;
    piece: string;
    color: 'w' | 'b';
    flags: string;
    captured?: string;
    promotion?: string;
    lan: string;
    before: string;
    after: string;
}
type EndReason = 'checkmate' | 'stalemate' | 'draw' | 'game over' | 'timeout' | 'resignation' | 'draw by agreement' | 'afk_timeout' | 'disconnect';
/** `winner: null` is a draw. */
interface ChessResult {
    winner: Color | null;
    reason: EndReason;
}
type Clocks = {
    white: number;
    black: number;
};
type MoveRejection = 'invalid_move' | 'bad_fen' | 'game_over';
type MoveOutcome = {
    ok: true;
    move: ChessMove;
    fen: string;
    /** The moves so far, SAN, from the opening (only when the caller passed the earlier moves). */
    moves: string[];
    isCheck: boolean;
    isCheckmate: boolean;
    isStalemate: boolean;
    isDraw: boolean;
    /** Set when this move ended the game on the board (checkmate, stalemate, draw). Clock and AFK endings are not decided here. */
    result: ChessResult | null;
} | {
    ok: false;
    reason: MoveRejection;
};

/** What a match gets when nobody asks for anything else. These are the numbers the server has always used. */
declare const DEFAULT_CONFIG: ChessConfig;
/** Shortest and longest a tenant can set. The server cuts anything outside these. */
declare const CONFIG_BOUNDS: {
    readonly initialMs: readonly [10000, 10800000];
    readonly incrementMs: readonly [0, 300000];
    readonly afkTimeoutMs: readonly [5000, 600000];
    readonly maxAutoMoves: readonly [0, 10];
    /** The warning needs room on both sides: at least this long after the turn starts and before the timeout. */
    readonly warnMarginMs: 1000;
};
/**
 * The config of one match. Never throws: a value that is missing, not a number or not finite is ignored on its own and the rest
 * still apply; numbers are rounded and cut to CONFIG_BOUNDS.
 *
 *   gameRules = {
 *     initialMs?, incrementMs?,            // the clock
 *     maxAutoMoves?,                        // automatic moves in a row before a forfeit (0 = forfeit at the AFK timeout)
 *     repetition?,                          // threefold repetition is a draw (default true; false = never)
 *     afk?: { warnMs?, timeoutMs? },        // the AFK warning and timeout
 *   }
 *
 * `shared` is the session's platform-wide afkConfig ({ timeoutMs, warnMs }): it is used for the AFK numbers when `gameRules.afk`
 * does not say, so a tenant that already sets it keeps working. Precedence: gameRules.afk, then shared, then the defaults.
 */
declare function resolveChessConfig(gameRules?: unknown, shared?: {
    timeoutMs?: unknown;
    warnMs?: unknown;
} | null): ChessConfig;

declare const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
declare const colorOf: (turn: "w" | "b") => Color;
declare const other: (c: Color) => Color;
/** A chess.js game rebuilt by playing `moves` (SAN) from the opening, or null when one of them is not legal there. */
declare function replay(moves: ReadonlyArray<string>): Chess | null;
/**
 * How the board ends the game after the move that was just made, in the words the server has always used. Threefold repetition only
 * counts when `repetition` is true (chess.js would count it whenever the game has history, which the server's own way of reading the
 * position from the FEN never has).
 */
declare function boardResult(g: Chess, mover: Color, repetition?: boolean): ChessResult | null;
/**
 * Play one move on a position.
 *
 * `fen` is the position. `input` is what the client sent: SAN ("Nf3"), or { from, to, promotion }. `earlier` is the moves played so
 * far (SAN), needed ONLY for threefold repetition: when it is given AND `repetition` is true the game is rebuilt from the opening so
 * repetitions can be counted. Without it (the server's long-standing way) the position is read from the FEN alone, history is empty,
 * and repetition is never seen. The result is the same either way for every other rule.
 */
declare function tryMove(fen: string, input: MoveInput, opts?: {
    earlier?: ReadonlyArray<string>;
    repetition?: boolean;
}): MoveOutcome;
/** The legal moves of a position, optionally only those from one square. */
declare function legalMoves(fen: string, from?: string): ChessMove[];
/**
 * The move played for a player who ran out the AFK timeout when the match allows automatic moves. Deterministic: the legal moves are
 * put in a fixed order (SAN, alphabetical) and one is picked from `ply` alone, so a recorded match replays the same way. It is a plain,
 * unhelpful move on purpose (like archery's dud shot): it keeps the game moving, it does not play for the player.
 */
declare function autoMove(fen: string, ply: number): string | null;
/** The mirror of a square, for drawing the board from black's side ('a1' to 'h8'). */
declare function flipSquare(square: string): string;

declare function startClocks(config: Pick<ChessConfig, 'initialMs'>): Clocks;
/**
 * The mover's clock after they took `elapsedMs` over a move. The time is passed in (the package never reads a clock). A move that
 * leaves the clock at zero or below FLAGS: the mover loses on time even though the move was legal and is on the board. A move that
 * does not flag gets the increment.
 */
declare function afterMove(clocks: Clocks, mover: Color, elapsedMs: number, config: Pick<ChessConfig, 'incrementMs'>): {
    clocks: Clocks;
    flagged: boolean;
};

/**
 * One thing that happened in a match, in the order it happened. A move carries the time the player took (`elapsedMs`, measured by the
 * server) because the clock is part of the result. `auto` marks a move the server played for an AFK player (see maxAutoMoves).
 * `timeout`: the side to move ran out of time. `afk`: the side to move forfeited for sitting out the AFK timeout.
 */
type ChessAction = {
    type: 'move';
    move: MoveInput;
    elapsedMs: number;
    auto?: boolean;
} | {
    type: 'timeout';
} | {
    type: 'afk';
} | {
    type: 'resign';
    color: Color;
} | {
    type: 'draw';
} | {
    type: 'leave';
    color: Color;
};
/** How the match started. `config` is the tenant's gameRules (or an already resolved config); it is resolved and bounded here. */
interface ChessMatchSetup {
    config?: unknown;
}
interface ChessSnapshot {
    fen: string;
    /** The whole game from the opening. (The server's `pgn` field is the same whole game since 28 Dec 2026: see STATUS.md.) */
    pgn: string;
    /** SAN, in order. */
    moves: string[];
    clocks: Clocks;
    result: ChessResult | null;
}
interface ChessMatchRecord {
    setup: {
        config: ChessConfig;
    };
    moves: ChessAction[];
    snapshot: ChessSnapshot;
    rulesVersion: string;
}
type ChessRecordRejection = 'invalid_move' | 'game_over' | 'bad_action';
type MatchRecordResult = {
    ok: true;
    record: ChessMatchRecord;
} | {
    ok: false;
    reason: ChessRecordRejection; /** Index in `moves` of the first action that is not legal. */
    at: number;
};
/**
 * The record of a played match, built by replaying its actions from the opening with chess.js. An action that is not legal at its
 * point (an illegal move, anything after the game ended, an unknown kind) gives `{ ok: false, reason, at }` instead of a record, `at`
 * being the index of the first such action. A move that flags the mover's clock ends the game by timeout even though the move itself
 * is on the board, and that is checked BEFORE the board result (a flagged checkmating move loses on time): both are how the server
 * has always judged it.
 */
declare function buildMatchRecord(setup: ChessMatchSetup | undefined, moves: ReadonlyArray<ChessAction>): MatchRecordResult;

declare const RULES_VERSION = "0.2.0";

export { CONFIG_BOUNDS, type ChessAction, type ChessConfig, type ChessMatchRecord, type ChessMatchSetup, type ChessMove, type ChessRecordRejection, type ChessResult, type ChessSnapshot, type Clocks, type Color, DEFAULT_CONFIG, type EndReason, type MatchRecordResult, type MoveInput, type MoveOutcome, type MoveRejection, RULES_VERSION, START_FEN, afterMove, autoMove, boardResult, buildMatchRecord, colorOf, flipSquare, legalMoves, other, replay, resolveChessConfig, startClocks, tryMove };
