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

/**
 * Move ratings, the way a game review shows them: every move is compared with the best move in its position and called best, excellent,
 * good, an inaccuracy, a mistake or a blunder, and each player gets an accuracy, an average centipawn loss, a grade and a performance rating.
 *
 * The package does the arithmetic only. An ENGINE (Stockfish, in the bots service) supplies one evaluation per position; this file turns the
 * list of evaluations into ratings. It has no engine, no clock and no randomness, so the same evaluations always give the same report.
 * It uses Math.exp/Math.log, which are not bit-identical across JS engines: reports are computed once on a server and stored, never
 * replayed on a client to agree with it, so that is fine here (it is NOT fine for rules, which is why the other files avoid them).
 */
/** One position's evaluation, from WHITE's point of view. Give `cp` (centipawns, + is good for White) or `mate` (+n White mates in n, -n Black mates in n). `best` is the engine's best move there, in SAN. */
interface EvalInput {
    cp?: number;
    mate?: number;
    best?: string;
}
type MoveLabel = 'best' | 'excellent' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';
interface PositionToEvaluate {
    /** The position before move `ply` (0-based); the last entry is the position after the final move. */
    fen: string;
    ply: number;
    /** Set when the game is over on the board here (checkmate, stalemate, a drawn position): no engine needed, use this evaluation. */
    terminal?: {
        cp: number;
    };
}
interface RatedMove {
    ply: number;
    color: Color;
    san: string;
    /** Evaluation (centipawns, White's view, clamped to +-1000) before and after the move. */
    evalBefore: number;
    evalAfter: number;
    /** Centipawns the mover gave up (0 or more, a mate counts as 1000). */
    lossCp: number;
    /** The mover's winning chance (0 to 100) before and after, and what the move cost. */
    winBefore: number;
    winAfter: number;
    lossPct: number;
    label: MoveLabel;
    /** 0 to 100, the move's accuracy. */
    accuracy: number;
    /** The engine's best move there (SAN), when it was given. */
    best?: string;
}
interface PlayerReport {
    color: Color;
    moves: number;
    /** Average centipawn loss per move. */
    acpl: number;
    /** 0 to 100. */
    accuracy: number;
    counts: Record<MoveLabel, number>;
    /** 1 (beginner) to 5 (expert), the same scale the server's PlayerGrader uses. */
    grade: number;
    /** Elo-style number estimated from acpl. A rough, UNCALIBRATED curve (see performanceFromAcpl): fine to compare players, not to quote as a real rating. */
    performanceRating: number;
    /** The move that cost the most winning chance, if any move cost anything. */
    worst?: {
        ply: number;
        san: string;
        lossPct: number;
    };
    /** Mean time per move in ms (only from a match record). */
    avgMoveMs?: number;
}
interface GameReport {
    moves: RatedMove[];
    white: PlayerReport;
    black: PlayerReport;
    plies: number;
    /** Only from a match record. */
    result?: ChessResult | null;
    /** The ply after which the evaluation changed most (the turning point), if the game had any change. */
    biggestSwing?: {
        ply: number;
        san: string;
        swingCp: number;
    };
}
type RateRejection = 'bad_moves' | 'bad_evals' | 'illegal_move';
type RateOutcome = {
    ok: true;
    report: GameReport;
} | {
    ok: false;
    reason: RateRejection;
    at?: number;
};
/** Evaluations are cut to this many centipawns, so one mate or one huge swing cannot drown the rest of a game's average. */
declare const CP_CLAMP = 1000;
/** One evaluation as centipawns from White's view, clamped; null when it is not a usable evaluation. */
declare function toCp(e: EvalInput | null | undefined): number | null;
/** The chance (0 to 100) for the side the centipawn value favours, with the logistic curve Lichess uses (0 cp is 50). */
declare function winChance(cp: number): number;
/** Accuracy of one move from the winning chance it cost, on Lichess's curve: no loss is 100, and it falls quickly as the loss grows. */
declare function moveAccuracy(lossPct: number): number;
/** The label for a move that cost `lossPct` winning chance, unless it was the engine's own best move. */
declare function labelFor(lossPct: number): MoveLabel;
/** 1 to 5 from accuracy. */
declare function gradeFromAccuracy(accuracy: number): number;
/** Elo-style estimate from average centipawn loss: 3100 * e^(-0.01 * acpl), kept between 100 and 3000. A rough curve, not calibrated against real ratings. */
declare function performanceFromAcpl(acpl: number): number;
/**
 * The positions an engine has to evaluate for a game: one before every move plus the final one (`moves.length + 1`). A position where the
 * game is already over on the board carries its own evaluation (`terminal`), so the engine never has to be asked about it.
 * Returns null if a move is not legal from the opening.
 */
declare function analysisPositions(moves: ReadonlyArray<string>): PositionToEvaluate[] | null;
/**
 * Rates a whole game. `moves` is the SAN list from the opening, `evals` one evaluation per position (`moves.length + 1`, in the order of
 * analysisPositions; use each position's `terminal` where it has one). The first move that is not legal, or an evaluation that is missing or
 * not a number, gives a rejection instead of a report.
 */
declare function rateGame(moves: ReadonlyArray<string>, evals: ReadonlyArray<EvalInput>, extra?: {
    result?: ChessResult | null;
    avgMoveMs?: {
        white?: number;
        black?: number;
    };
}): RateOutcome;
/**
 * Rates a finished match from its record (what buildMatchRecord returns): the moves come from the record's snapshot, the result and each
 * side's mean time per move come with it. `evals` is as for rateGame.
 */
declare function rateMatchRecord(record: Pick<ChessMatchRecord, 'moves' | 'snapshot' | 'setup'>, evals: ReadonlyArray<EvalInput>): RateOutcome;

declare const RULES_VERSION = "0.3.0";

export { CONFIG_BOUNDS, CP_CLAMP, type ChessAction, type ChessConfig, type ChessMatchRecord, type ChessMatchSetup, type ChessMove, type ChessRecordRejection, type ChessResult, type ChessSnapshot, type Clocks, type Color, DEFAULT_CONFIG, type EndReason, type EvalInput, type GameReport, type MatchRecordResult, type MoveInput, type MoveLabel, type MoveOutcome, type MoveRejection, type PlayerReport, type PositionToEvaluate, RULES_VERSION, type RateOutcome, type RateRejection, type RatedMove, START_FEN, afterMove, analysisPositions, autoMove, boardResult, buildMatchRecord, colorOf, flipSquare, gradeFromAccuracy, labelFor, legalMoves, moveAccuracy, other, performanceFromAcpl, rateGame, rateMatchRecord, replay, resolveChessConfig, startClocks, toCp, tryMove, winChance };
