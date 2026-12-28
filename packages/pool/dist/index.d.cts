declare const RULES_VERSION = "0.1.0";

declare const GAME_W = 1500;
declare const GAME_H = 825;
declare const DELTA: number;
declare const BALL_RADIUS = 19;
declare const BALL_SIZE = 38;
declare const BORDER = 57;
declare const HOLE_RADIUS = 46;
/** Strongest shot the server accepts (matches the stick's maximum power). */
declare const MAX_SHOT_POWER = 75;
/** Safety stop for one shot's simulation, in ticks (200 seconds of table time). */
declare const MAX_SHOT_TICKS = 20000;
type BallColor = 'white' | 'yellow' | 'red' | 'black';
/** The fixed rack, in the one canonical order: 0-6 yellow (y1..y7), 7-13 red (r1..r7), 14 black (b), 15 cue ball (w). */
declare const RACK: ReadonlyArray<{
    id: string;
    color: BallColor;
    x: number;
    y: number;
}>;
declare const CUE_INDEX = 15;
declare const BLACK_INDEX = 14;
declare const POCKETS: ReadonlyArray<{
    x: number;
    y: number;
}>;

/** One ball. `index` and `color` are the wire fields the apps already use; `id` is the fixed name (y1..y7, r1..r7, b, w). */
interface PoolBall {
    id: string;
    index: number;
    color: BallColor;
    x: number;
    y: number;
    inHole: boolean;
    /** Always `!inHole`. Kept because apps already read it. */
    visible: boolean;
}
type Group = 'red' | 'yellow';
interface PoolPlayer {
    /** The group this player must pot, null until the first coloured ball goes in. */
    group: Group | null;
    /** Balls potted in the match (a wrong-colour pot counts for the opponent). */
    score: number;
}
/** The whole state of a match. Plain JSON, never mutated. `balls` is always in the canonical order (index 0..15). */
interface PoolState {
    balls: PoolBall[];
    /** Whose shot it is: 0 or 1. */
    turn: 0 | 1;
    players: [PoolPlayer, PoolPlayer];
    /** The player to shoot may place the cue ball. */
    ballInHand: boolean;
    /** The last shot was a foul. */
    foul: boolean;
    gameOver: boolean;
    winner: 0 | 1 | null;
}
interface PoolConfig {
    /** Seconds-in-ms the player to shoot has before the AFK timeout. */
    afkTimeoutMs: number;
    /** When the AFK warning is sent (ms after the turn starts). */
    afkWarnMs: number;
    /** Automatic shots played for an AFK player in a row before the match is forfeited (0 = forfeit at the first timeout). */
    maxAutoShots: number;
}
interface Shot {
    power: number;
    /** Radians, 0 = towards +x, counter-clockwise on a y-down table as Math.cos/sin give it. */
    rotation: number;
    /** Where to put the cue ball first. Used only when the state has ball in hand and the spot is legal. */
    cue?: {
        x: number;
        y: number;
    };
}
/** One recorded instant of a shot, for replays. */
interface TrajectoryFrame {
    t: number;
    balls: {
        index: number;
        x: number;
        y: number;
    }[];
    pocketed?: number[];
}
type PoolEvent = {
    type: 'first_hit';
    color: BallColor;
} | {
    type: 'pot';
    id: string;
    index: number;
    color: BallColor;
} | {
    type: 'group_assigned';
    player: 0 | 1;
    group: Group;
} | {
    type: 'foul';
} | {
    type: 'game_over';
    winner: 0 | 1;
};
interface ShotOutcome {
    foul: boolean;
    gameWon: boolean;
    winner: 0 | 1 | null;
    switchTurn: boolean;
}

/** A fresh match: the rack, player 0 to break, nobody has a group. Deep-copy safe: all plain JSON. */
declare function initialState(): PoolState;
/** `index` of the winning player or null; a short summary of the position for logs. */
declare function status(state: PoolState): {
    gameOver: boolean;
    winner: 0 | 1 | null;
    turn: 0 | 1;
    ballInHand: boolean;
    remaining: {
        red: number;
        yellow: number;
    };
};

type ShotRejection = 'game_over' | 'bad_power' | 'bad_rotation';
interface ShotResult {
    ok: true;
    state: PoolState;
    outcome: ShotOutcome;
    events: PoolEvent[];
    /** The cue ball was moved to `shot.cue` before the shot. False when it was not asked for, or not allowed. */
    placed: boolean;
    /** Ticks the shot took (100 per second). */
    steps: number;
    /** Position frames for replays. Only when asked for (`recordEvery`). */
    trajectory?: TrajectoryFrame[];
}
type SimulateResult = ShotResult | {
    ok: false;
    reason: ShotRejection;
};
interface SimulateOptions {
    /** Record a frame every N ticks (and on every pot). Omit for no trajectory. The server uses 3 (about 33 frames a second). */
    recordEvery?: number;
}
/** Clamp a shot the way the server judges it: power must be positive, at most MAX_SHOT_POWER. `null` = not a shot. */
declare function checkShot(shot: unknown): {
    ok: true;
    power: number;
    rotation: number;
} | {
    ok: false;
    reason: 'bad_power' | 'bad_rotation';
};
/** May the player to shoot put the cue ball here? (Ball in hand only. Same test the server uses.) */
declare function canPlaceCue(state: PoolState, pos: {
    x: number;
    y: number;
}): boolean;
/**
 * Play one shot for the player whose turn it is and return the new state. Pure: the same state and shot give the same result on
 * every device. The caller checks who is shooting. With ball in hand, `shot.cue` (if legal) is where the cue ball starts; an illegal
 * or missing spot is ignored and the cue ball is shot from where it is.
 */
declare function simulateShot(state: PoolState, shot: Shot, opts?: SimulateOptions): SimulateResult;

interface Vec2 {
    x: number;
    y: number;
}
declare function dist(a: Vec2, b: Vec2): number;
declare function isInPocket(pos: Vec2): boolean;
declare function isOutsideBorder(pos: Vec2): boolean;
/** Can the cue ball be put at `pos`? Not in a pocket, not on the cushion, not touching a ball that is still on the table. */
declare function isValidPlacement(pos: Vec2, balls: ReadonlyArray<{
    x: number;
    y: number;
    inHole: boolean;
    isWhite: boolean;
}>): boolean;

/** What a match gets when nobody asks for anything else: the numbers the server has always used (90 s to shoot, warning at 60 s, no auto-shots). */
declare const DEFAULT_CONFIG: PoolConfig;
/** Shortest and longest a tenant can set. The server cuts anything outside these. */
declare const CONFIG_BOUNDS: {
    readonly afkTimeoutMs: readonly [5000, 600000];
    readonly maxAutoShots: readonly [0, 10];
    readonly warnMarginMs: 1000;
};
/**
 * The config of one match. Never throws: a value that is missing, not a number or not finite is ignored on its own and the rest still
 * apply; numbers are rounded and cut to CONFIG_BOUNDS.
 *
 *   gameRules = {
 *     maxAutoShots?,                // automatic shots in a row before a forfeit (0 = forfeit at the first AFK timeout)
 *     afk?: { warnMs?, timeoutMs? } // the AFK warning and timeout
 *   }
 *
 * `shared` is the session's platform-wide afkConfig ({ timeoutMs, warnMs }); it fills the AFK numbers when `gameRules.afk` does not
 * say. Precedence: gameRules.afk, then shared, then the defaults. Resolving an already resolved config changes nothing.
 */
declare function resolvePoolConfig(gameRules?: unknown, shared?: {
    timeoutMs?: unknown;
    warnMs?: unknown;
} | null): PoolConfig;

/** Power of an automatic shot: a firm, ordinary tap, nowhere near the maximum. */
declare const AUTO_SHOT_POWER = 25;
/**
 * The shot the server plays for a player who ran out of time (config.maxAutoShots). Deterministic and deliberately plain: it aims
 * straight at the nearest ball the player may legally hit first and taps it. It does not look for pots, so it keeps the player in the
 * match without playing it for them. With ball in hand the cue ball goes to the first free spot on a fixed scan of the table.
 */
declare function autoShot(state: PoolState): Shot;

/**
 * One thing that happened in a match, in the order it happened. `shot` carries exactly the player's input (power, rotation, and where the
 * cue ball was placed under ball in hand); `auto` marks a shot the server played for an AFK player (see maxAutoShots). `afk`: the player
 * to shoot forfeited for sitting out the AFK timeout. `leave`: that player disconnected and did not come back.
 */
type PoolAction = {
    type: 'shot';
    player: 0 | 1;
    power: number;
    rotation: number;
    cue?: {
        x: number;
        y: number;
    };
    auto?: boolean;
} | {
    type: 'afk';
} | {
    type: 'resign';
    player: 0 | 1;
} | {
    type: 'leave';
    player: 0 | 1;
};
interface PoolMatchSetup {
    /** The tenant's gameRules (or an already resolved config); resolved and bounded here. */
    config?: unknown;
}
interface PoolResult {
    winner: 0 | 1 | null;
    reason: 'victory' | 'afk_timeout' | 'resignation' | 'disconnect';
}
/** What one shot did. `after` is the board after it (every ball `[x, y, inHole]`, positions to 2 decimals), only when boards are asked for. */
interface PoolShotSummary {
    player: 0 | 1;
    firstHit: string | null;
    potted: string[];
    foul: boolean;
    auto?: boolean;
    after?: Array<[number, number, 0 | 1]>;
}
interface PoolSnapshot {
    state: PoolState;
    shots: PoolShotSummary[];
    result: PoolResult | null;
}
interface PoolMatchRecord {
    setup: {
        config: PoolConfig;
    };
    moves: PoolAction[];
    snapshot: PoolSnapshot;
    rulesVersion: string;
}
type PoolRecordRejection = 'invalid_move' | 'game_over' | 'bad_action' | 'not_your_turn';
type MatchRecordResult = {
    ok: true;
    record: PoolMatchRecord;
} | {
    ok: false;
    reason: PoolRecordRejection; /** Index in `moves` of the first action that is not legal. */
    at: number;
};
/**
 * The record of a played match, built by replaying its actions from the rack with the same simulation the players ran. An action that
 * is not legal at its point (a shot out of turn or with a bad power, anything after the game ended, an unknown kind) gives
 * `{ ok: false, reason, at }` instead of a record. `boards: true` adds the board after every shot (bigger, for a tenant that wants the
 * chain; the replay can always rebuild it from `moves`).
 */
declare function buildMatchRecord(setup: PoolMatchSetup | undefined, moves: ReadonlyArray<PoolAction>, opts?: {
    boards?: boolean;
}): MatchRecordResult;
/** Rebuild a record from its own moves and check it says the same thing. A tenant (or a cheat check) can run this on any record it received. */
declare function verifyMatchRecord(record: PoolMatchRecord): {
    ok: true;
} | {
    ok: false;
    reason: PoolRecordRejection | 'mismatch';
    at?: number;
};

/** Sine of x (radians). Range reduction, then a Taylor series evaluated in a fixed order. */
declare function sin(x: number): number;
/** Cosine of x (radians). */
declare function cos(x: number): number;
/** Angle of the vector (x, y) in (-pi, pi], like Math.atan2. */
declare function atan2(y: number, x: number): number;

export { AUTO_SHOT_POWER, BALL_RADIUS, BALL_SIZE, BLACK_INDEX, BORDER, type BallColor, CONFIG_BOUNDS, CUE_INDEX, DEFAULT_CONFIG, DELTA, GAME_H, GAME_W, type Group, HOLE_RADIUS, MAX_SHOT_POWER, MAX_SHOT_TICKS, type MatchRecordResult, POCKETS, type PoolAction, type PoolBall, type PoolConfig, type PoolEvent, type PoolMatchRecord, type PoolMatchSetup, type PoolPlayer, type PoolRecordRejection, type PoolResult, type PoolShotSummary, type PoolSnapshot, type PoolState, RACK, RULES_VERSION, type Shot, type ShotOutcome, type ShotRejection, type ShotResult, type SimulateOptions, type SimulateResult, type TrajectoryFrame, atan2, autoShot, buildMatchRecord, canPlaceCue, checkShot, cos, dist, initialState, isInPocket, isOutsideBorder, isValidPlacement, resolvePoolConfig, simulateShot, sin, status, verifyMatchRecord };
