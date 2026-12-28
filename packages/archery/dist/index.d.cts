type RejectReason = 'game_over' | 'not_your_turn' | 'wrong_phase' | 'too_early' | 'bad_input' | 'bad_equipment' | 'draw_too_low';
type Phase = 'awaiting_ready' | 'aiming' | 'resolved';
type Outcome = 'hit' | 'short' | 'over' | 'low' | 'wide';
interface ArcheryConfig {
    ends: number;
    minPauseMs: number;
    readyTimeoutMs: number;
    shotClockMs: number;
    maxAutoShots: number;
    autoShotDraw: number;
    shootOutMaxEnds: number;
    escalation: number;
    distanceMin: number;
    distanceMax: number;
    targetHeightMin: number;
    targetHeightMax: number;
    targetOffsetMax: number;
    maxWindSpeed: number;
    residualMaxDeg: number;
    minDraw: number;
    maxHoldMs: number;
}
interface Pickup {
    id: string;
    x: number;
    y: number;
}
interface Scene {
    end: number;
    seed: number;
    difficulty: number;
    distance: number;
    targetX: number;
    targetHeight: number;
    windSpeed: number;
    windDirDeg: number;
    wind: {
        x: number;
        z: number;
    };
    swaySeeds: [number, number];
    bowPickups: Pickup[];
    arrowPickups: Pickup[];
}
interface ShotInput {
    bowId: string;
    arrowId: string;
    yawDeg: number;
    pitchDeg: number;
    draw: number;
    holdMs: number;
}
interface ShotResult {
    outcome: Outcome;
    ring: string | null;
    points: number;
    normDist: number | null;
    offsetX: number | null;
    offsetY: number | null;
    impact: {
        x: number;
        y: number;
        z: number;
    };
    flightMs: number;
    speed: number;
    launchYawDeg: number;
    launchPitchDeg: number;
    swayYawDeg: number;
    swayPitchDeg: number;
    residualYawDeg: number;
    residualPitchDeg: number;
    path: number[][];
}
interface ShotRecord {
    end: number;
    player: string;
    auto: boolean;
    input: ShotInput;
    secretSeed: number;
    result: ShotResult;
}
interface ArcheryState {
    v: 1;
    config: ArcheryConfig;
    players: [string, string];
    seed: number;
    end: number;
    turn: 0 | 1;
    phase: Phase;
    phaseSince: number;
    scene: Scene;
    shotsInEnd: number;
    endPoints: [number, number];
    scores: [number, number];
    endHistory: Array<[number, number]>;
    autoShots: [number, number];
    history: ShotRecord[];
    winner: string | null;
    endReason: 'score' | 'forfeit' | 'safety' | null;
}
type ArcheryEvent = {
    type: 'end_started';
    end: number;
    first: string;
    scene: Scene;
} | {
    type: 'ready';
    player: string;
    auto: boolean;
} | {
    type: 'shot_resolved';
    player: string;
    auto: boolean;
    secretSeed: number;
    input: ShotInput;
    result: ShotResult;
    scores: [number, number];
} | {
    type: 'autoshot';
    player: string;
    count: number;
    max: number;
} | {
    type: 'end_over';
    end: number;
    endPoints: [number, number];
    scores: [number, number];
} | {
    type: 'forfeit';
    player: string;
    winner: string;
    why: 'autoshots' | 'left';
} | {
    type: 'match_over';
    winner: string | null;
    scores: [number, number];
    reason: 'score' | 'forfeit' | 'safety';
};
type MatchResult = {
    ok: true;
    state: ArcheryState;
    events: ArcheryEvent[];
} | {
    ok: false;
    reason: RejectReason;
};
interface ArcheryStatus {
    phase: Phase;
    over: boolean;
    winner: string | null;
    draw: boolean;
    end: number;
    turn: string | null;
    scores: [number, number];
    readyAvailableAt: number | null;
    readyDeadline: number | null;
    shotDeadline: number | null;
}

/** Start a match. `nowMs` is the caller's clock (the package never reads one). Overrides go through resolveArcheryRules. */
declare function createMatch(players: [string, string], opts: {
    seed: number;
    nowMs: number;
    config?: unknown;
}): MatchResult;
/** The next shooter says they are ready. Only legal in awaiting_ready and not before minPauseMs has passed. */
declare function applyReady(state: ArcheryState, playerId: string, nowMs: number): MatchResult;
/**
 * Take the shot. `secretSeed` is a 32-bit integer the server picks per shot (never sent before the shot).
 * `holdMs` is clamped to the time the server saw since aiming began (plus 250 ms grace).
 */
declare function applyShot(state: ArcheryState, playerId: string, input: ShotInput, ctx: {
    nowMs: number;
    secretSeed: number;
}): MatchResult;
/**
 * The server's timer fired. kind 'ready': the shooter took too long, aiming starts anyway (no penalty).
 * kind 'shot': an auto-shot (a dud) is fired for them; after maxAutoShots in a row they forfeit.
 */
declare function applyTimeout(state: ArcheryState, kind: 'ready' | 'shot', nowMs: number): MatchResult;
/** A player left. The opponent wins. */
declare function removePlayer(state: ArcheryState, playerId: string): MatchResult;
declare function status(state: ArcheryState): ArcheryStatus;
declare function toWire(state: ArcheryState): ArcheryState;
declare function isArcheryState(x: unknown): x is ArcheryState;
/** Rebuild a state from stored JSON. Returns null if it does not look like an archery state. */
declare function fromWire(x: unknown): ArcheryState | null;

/** Everything the players see for one end: target, wind, sway patterns and pickup positions. Same inputs, same scene. */
declare function generateScene(config: ArcheryConfig, matchSeed: number, end: number): Scene;

declare const GRAVITY = 9.81;
declare const EYE_HEIGHT = 1.6;
declare const TARGET_RADIUS = 0.61;
declare const MAX_YAW_DEG = 30;
declare const MIN_PITCH_DEG = -10;
declare const MAX_PITCH_DEG = 60;
interface Ring {
    label: string;
    radiusNorm: number;
    points: number;
}
/** Same table as the original server game: a hit scores the first ring whose radiusNorm >= distance. */
declare const RINGS: Ring[];
interface BowSpec {
    id: string;
    name: string;
    maxSpeed: number;
    swayDeg: number;
}
interface ArrowSpec {
    id: string;
    name: string;
    drag: number;
    spread: number;
}
/** Launch speed = maxSpeed * sqrt(draw). swayDeg = hand sway amplitude at half draw. */
declare const BOWS: BowSpec[];
/** drag: quadratic drag coefficient (1/m). spread: multiplies the secret residual error. */
declare const ARROWS: ArrowSpec[];
declare const DEFAULT_CONFIG: ArcheryConfig;
/** Merge tenant overrides into the defaults. Never throws: bad or unknown values are ignored, numbers are clamped. */
declare function resolveArcheryRules(overrides?: unknown): ArcheryConfig;
declare function findBow(id: string): BowSpec | undefined;
declare function findArrow(id: string): ArrowSpec | undefined;

interface Sway {
    yawDeg: number;
    pitchDeg: number;
}
/**
 * Hand sway at `holdMs` after reaching full draw, for one player (0 or 1) in this end. Public: it depends only
 * on the scene, so a client can draw the exact wobbling crosshair. Amplitude grows with draw and with a long hold.
 */
declare function swayAt(scene: Scene, shooter: 0 | 1, bow: BowSpec, draw: number, holdMs: number): Sway;
/** The secret per-shot aim error. Revealed (the seed) after the shot. */
declare function residualFor(config: ArcheryConfig, arrow: ArrowSpec, secretSeed: number): Sway;
interface Flight {
    reached: boolean;
    floor: boolean;
    t: number;
    x: number;
    y: number;
    z: number;
    path: number[][];
}
/** Integrate one arrow. Second-order step (exact for gravity), quadratic drag against the air (wind-relative). */
declare function flight(scene: Scene, drag: number, speed: number, yawDeg: number, pitchDeg: number, samplePath: boolean): Flight;
declare function ringFor(normDist: number): {
    ring: string;
    points: number;
} | null;
declare function validateInput(config: ArcheryConfig, input: ShotInput): RejectReason | null;
/**
 * Resolve one shot. `shooter` picks the sway pattern. `secretSeed` is chosen by the server per shot and revealed
 * afterwards. `holdMs` is clamped to config.maxHoldMs. Same inputs always give the same result.
 */
declare function simulateShot(config: ArcheryConfig, scene: Scene, shooter: 0 | 1, input: ShotInput, secretSeed: number): {
    ok: true;
    shot: ShotResult;
} | {
    ok: false;
    reason: RejectReason;
};
/**
 * The aim (degrees) that puts the arrow in the centre with no sway and no secret error. Used for tutorials, bots
 * and tests. Returns null if the target is out of reach with this equipment and draw.
 */
declare function suggestedAim(scene: Scene, bowId: string, arrowId: string, draw: number): {
    yawDeg: number;
    pitchDeg: number;
} | null;

/**
 * One thing that happened in a match, in the order it happened. Every action carries the server's clock reading (`nowMs`), because
 * `ready` cannot happen before the pause is over and a shot's hold time is capped by the time the server saw. A shot also carries the
 * `secretSeed` the server picked for it (public once the shot is taken), so replaying needs no randomness.
 * `timeout` is a timer the server ran (`ready`: aiming starts anyway; `shot`: a dud auto-shot). `leave` is a player quitting.
 */
type ArcheryAction = {
    type: 'ready';
    playerId: string;
    nowMs: number;
} | {
    type: 'shot';
    playerId: string;
    nowMs: number;
    secretSeed: number;
    input: ShotInput;
} | {
    type: 'timeout';
    kind: 'ready' | 'shot';
    nowMs: number;
} | {
    type: 'leave';
    playerId: string;
};
/** How the match started: the two players in seat order, the seed and clock reading it began with, and the (tenant) config. */
interface ArcheryMatchSetup {
    players: [string, string];
    seed: number;
    nowMs: number;
    config?: unknown;
}
/**
 * What a finished match is recorded as (the server sends it to the tenant in the `game.ended` webhook, which keeps it).
 * `setup` is the match as it started (with the full config), `moves` every action in order, `snapshot` the final state with the
 * flight paths dropped (the paths are only for animation and would make the record large; they can be rebuilt by replaying).
 * Replaying `moves` from `setup` gives the full final state back; `buildMatchRecord` guarantees it.
 */
interface ArcheryMatchRecord {
    setup: {
        players: [string, string];
        seed: number;
        nowMs: number;
        config: ArcheryConfig;
    };
    moves: ArcheryAction[];
    snapshot: ArcheryState;
    rulesVersion: string;
}
type ArcheryRecordRejection = RejectReason | 'bad_action' | 'bad_setup';
type MatchRecordResult = {
    ok: true;
    record: ArcheryMatchRecord;
} | {
    ok: false;
    reason: ArcheryRecordRejection; /** Index in `moves` of the first action that is not legal (-1 for a bad setup). */
    at: number;
};
/** The state without the flight paths. Everything the totals and the result depend on is kept. */
declare function compactState(state: ArcheryState): ArcheryState;
/**
 * The record of a played match, built by replaying its actions from the start. An action that is not legal at its point (a ready
 * before the pause is over, a shot out of turn, an action after the match is over, a leaver who is not in the match, anything that
 * is not one of the four action types) gives `{ ok: false, reason, at }` instead of a record, `at` being the index of the first such
 * action. A setup `createMatch` refuses gives `{ ok: false, reason: 'bad_setup', at: -1 }`.
 */
declare function buildMatchRecord(setup: ArcheryMatchSetup, moves: ReadonlyArray<ArcheryAction>): MatchRecordResult;

type ActionResult = {
    ok: true;
    events: ArcheryEvent[];
} | {
    ok: false;
    reason: RejectReason;
};
/** A small stateful wrapper (chess.js style). The pure functions in match.ts do the work. */
declare class Archery {
    state: ArcheryState;
    constructor(state: ArcheryState);
    static create(players: [string, string], opts: {
        seed: number;
        nowMs: number;
        config?: unknown;
    }): {
        game: Archery;
        events: ArcheryEvent[];
    };
    static fromWire(x: unknown): Archery | null;
    private take;
    ready(playerId: string, nowMs: number): ActionResult;
    shoot(playerId: string, input: ShotInput, ctx: {
        nowMs: number;
        secretSeed: number;
    }): ActionResult;
    timeout(kind: 'ready' | 'shot', nowMs: number): ActionResult;
    remove(playerId: string): ActionResult;
    status(): ArcheryStatus;
    toWire(): ArcheryState;
}

declare const RULES_VERSION = "0.1.0";

export { ARROWS, type ActionResult, Archery, type ArcheryAction, type ArcheryConfig, type ArcheryEvent, type ArcheryMatchRecord, type ArcheryMatchSetup, type ArcheryRecordRejection, type ArcheryState, type ArcheryStatus, type ArrowSpec, BOWS, type BowSpec, DEFAULT_CONFIG, EYE_HEIGHT, GRAVITY, MAX_PITCH_DEG, MAX_YAW_DEG, MIN_PITCH_DEG, type MatchRecordResult, type MatchResult, type Outcome, type Phase, type Pickup, RINGS, RULES_VERSION, type RejectReason, type Ring, type Scene, type ShotInput, type ShotRecord, type ShotResult, TARGET_RADIUS, applyReady, applyShot, applyTimeout, buildMatchRecord, compactState, createMatch, findArrow, findBow, flight, fromWire, generateScene, isArcheryState, removePlayer, residualFor, resolveArcheryRules, ringFor, simulateShot, status, suggestedAim, swayAt, toWire, validateInput };
