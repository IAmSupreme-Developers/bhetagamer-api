/**
 * game-configs.ts
 *
 * Single source of truth for per-game matchmaking configuration.
 * Add a new game here — nothing else needs to change for matchmaking to work.
 *
 * MatchConfig fields:
 *   groupMinSize  — minimum players per group (side/team) to promote from forming stage
 *   groupMaxSize  — maximum players per group; group promotes immediately when hit
 *   groupWaitMs   — how long to wait before checking groups for promotion
 *   minGroups     — minimum number of promoted groups needed to fire a match
 *   maxGroups     — maximum groups per match; match fires immediately when hit
 *   lobbyWaitMs   — how long to wait for the pool to fill before firing with minGroups
 *
 * Two different things live here, on purpose:
 *   GAME_TABLES        what a game SEATS (groups, and players per group). Fixed on the server, a tenant cannot change it.
 *   GAME_MATCH_CONFIGS what matchmaking DEFAULTS to (the waits, and which table to aim for inside what the game seats).
 * A game's own rules (chkobe's card rules, ludo's rules and clocks) are neither: they are the tenant's gameRules, read by that game.
 */

import type { GameType, MatchConfig, AfkConfig } from '../../gaas/types';

// ── What a game seats: its table, written once ─────────────────────────
//
// Matchmaking only forms groups; what a group MEANS is each game's own business. A game says HERE how many groups it plays and how many
// players a group may hold. The numbers are fixed on the server. A tenant cannot change them (its matchConfig is brought back to them, see
// resolveMatchConfig) and every way a match is started, hosted or from the queue, is checked against them at the one place a match is handed
// to its game (GroupMatchmaker's handOff). So a game's socket handlers may trust the table they are given.
//
// Before this, a table no game could seat was accepted: tictactoe left the third player out without a word, checkers, chess and pool put two
// teammates against each other, connect4 seated four people in a two-player game, and archery started nothing while answering "started".
//
// A game with no entry here seats whatever matchmaking's own bounds allow. That is fight-arena (set aside by the owner on purpose, not
// forgotten) and subway-runner (one player, no matchmaking). A new game adds its line here; test/group-games.test.ts fails until it does.
export interface TableShape {
  groups:    { min: number; max: number };
  groupSize: { min: number; max: number };
}

const TWO_SIDES_OF_ONE: Readonly<TableShape> = { groups: { min: 2, max: 2 }, groupSize: { min: 1, max: 1 } };

export const GAME_TABLES: Readonly<Partial<Record<GameType, Readonly<TableShape>>>> = {
  chess:     TWO_SIDES_OF_ONE,
  checkers:  TWO_SIDES_OF_ONE,
  connect4:  TWO_SIDES_OF_ONE,
  tictactoe: TWO_SIDES_OF_ONE,
  pool:      TWO_SIDES_OF_ONE,
  archery:   TWO_SIDES_OF_ONE,
  football:  TWO_SIDES_OF_ONE,
  // Ludo: one colour per player and the board has four (LUDO_COLORS), one player to a group, which is also its own default. The test pins it.
  ludo:      { groups: { min: 2, max: 4 }, groupSize: { min: 1, max: 1 } },
  // Chkobe: 2 to CHKOBE_MAX_PLAYERS (8) players, one to a group (the owner's decision of 1 Jan 2027; team modes come back by widening groupSize
  // here, once they are played and tested). Everyone is dealt 6 cards or fewer (CHKOBE_MAX_HAND): 8 x 6 = 48 of the 53 cards that can be dealt,
  // so every table in this range can be dealt, and chkobe's own start still refuses one the deck cannot (dealPlan). The test pins these numbers
  // against the package's.
  chkobe:    { groups: { min: 2, max: 8 }, groupSize: { min: 1, max: 1 } },
};

/**
 * A game's own entry in one of these registries, or undefined. Only a key the registry really holds counts: a plain object also answers for the names
 * every object inherits (__proto__, constructor, toString, ...), which is how a request for "game=constructor" used to be treated as a game, wait for
 * a game server that does not exist, and come back as a 503 (and "the table of constructor" was a function).
 */
function own<T>(registry: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(registry, key) ? registry[key] : undefined;
}

/** What the game seats, or undefined when matchmaking's own bounds are all it has. */
export function getGameTable(game: string): Readonly<TableShape> | undefined {
  return own(GAME_TABLES as Readonly<Record<string, Readonly<TableShape>>>, game);
}

/**
 * Why a table of this shape cannot be played by `game`, or null when it can (or the game has no table). Give the number of groups and/or the
 * size of every group; what is not given is not checked. The words are for a tenant to read.
 * check 'both' (the default, used where the whole table is known) refuses too many AND too few; 'too-big' refuses only too many, for the REST
 * routes, where "not enough groups" has always been answered by the game server (409) and is kept that way.
 */
export function tableProblem(
  game: string,
  table: { groups?: number; groupSizes?: number[] },
  check: 'both' | 'too-big' = 'both',
): string | null {
  const t = getGameTable(game);
  if (!t) return null;
  const shape = t.groups.min === t.groups.max && t.groupSize.max === 1
    ? `${t.groups.max} sides of 1 player`
    : `${t.groups.min}-${t.groups.max} groups of ${t.groupSize.min}-${t.groupSize.max} players`;
  const fewToo = check === 'both';
  const g = table.groups;
  if (g !== undefined && (g > t.groups.max || g < 1 || (fewToo && g < t.groups.min))) {
    return `${game} seats ${shape}; ${g} ${g === 1 ? 'group was' : 'groups were'} given`;
  }
  for (const n of table.groupSizes ?? []) {
    if (n > t.groupSize.max || (fewToo && n < t.groupSize.min)) {
      return `${game} seats ${shape}; a group of ${n} player${n === 1 ? '' : 's'} was given`;
    }
  }
  return null;
}

/** A game that plays one fixed shape of table aims for exactly that shape: its default is read from the table, not written a second time. */
function defaultOf(game: GameType, waits: { groupWaitMs: number; lobbyWaitMs: number }): MatchConfig {
  const t = GAME_TABLES[game];
  if (!t) throw new Error(`[game-configs] ${game} has no table`);
  return {
    groupMinSize: t.groupSize.min,
    groupMaxSize: t.groupSize.max,
    groupWaitMs:  waits.groupWaitMs,
    minGroups:    t.groups.min,
    maxGroups:    t.groups.max,
    lobbyWaitMs:  waits.lobbyWaitMs,
  };
}

const USUAL_WAITS = { groupWaitMs: 15_000, lobbyWaitMs: 10_000 };

export const GAME_MATCH_CONFIGS: Record<GameType, MatchConfig> = {
  chess: defaultOf('chess', USUAL_WAITS),
  checkers: defaultOf('checkers', USUAL_WAITS),
  connect4: defaultOf('connect4', USUAL_WAITS),
  tictactoe: defaultOf('tictactoe', USUAL_WAITS),
  pool: defaultOf('pool', USUAL_WAITS),
  // Chkobe aims for 2 to 4 players, one to a group. Private rooms seat groupMaxSize * maxGroups (4, as before); what the game can seat is wider
  // (GAME_TABLES above: up to 8).
  chkobe: {
    groupMinSize: 1,
    groupMaxSize: 1,
    groupWaitMs:  15_000,
    minGroups:    2,
    maxGroups:    4,
    lobbyWaitMs:  10_000,
  },
  archery: defaultOf('archery', USUAL_WAITS),
  ludo: {
    groupMinSize: 1,
    groupMaxSize: 1,
    groupWaitMs:  15_000,
    minGroups:    2,
    maxGroups:    4,
    lobbyWaitMs:  10_000,
  },
  'subway-runner': {
    // Single-player — these values are never used for matchmaking
    // but the type requires a full config
    groupMinSize: 1,
    groupMaxSize: 1,
    groupWaitMs:  0,
    minGroups:    1,
    maxGroups:    1,
    lobbyWaitMs:  0,
  },
  'fight-arena': {
    // Now actually used — socket-handlers.ts wires onto real
    // GroupMatchmaker as of this update, no longer the simple waiting-
    // room join. Teams of 1-3 (groupMinSize/groupMaxSize), exactly 2
    // teams per match (minGroups/maxGroups) — team vs team, not
    // free-for-all multi-team chaos. Adjust these two pairs directly if
    // a different team/match shape is wanted; nothing else needs to
    // change for it (FightArenaEngine.ts's spawn/win-check logic is
    // already written generically for N teams of M players, not
    // hardcoded to these specific numbers).
    groupMinSize: 1,
    groupMaxSize: 3,
    groupWaitMs:  15_000,
    minGroups:    2,
    maxGroups:    2,
    lobbyWaitMs:  10_000,
  },
  // 1v1 only, same shape as checkers/connect4 — FootballEngine.ts is hardcoded to two sides of one player each, not written generically
  // for N players per side the way fight-arena's is.
  football: defaultOf('football', USUAL_WAITS),
};

// A default table that its own game cannot seat is a mistake in this file: it is caught when the server starts, not by a player.
for (const game of Object.keys(GAME_TABLES) as GameType[]) {
  const t = GAME_TABLES[game]!;
  const c = GAME_MATCH_CONFIGS[game];
  const inside = !!c
    && c.groupMinSize >= t.groupSize.min && c.groupMaxSize <= t.groupSize.max
    && c.minGroups >= t.groups.min && c.maxGroups <= t.groups.max;
  if (!inside) throw new Error(`[game-configs] the default table of ${game} is outside what it seats`);
}

/** Convenience getter — throws if game is not registered */
export function getMatchConfig(game: GameType): MatchConfig {
  const config = own(GAME_MATCH_CONFIGS, game);
  if (!config) throw new Error(`No MatchConfig registered for game: ${game}`);
  return config;
}

// ── Tenant-overridable config ──────────────────────────────────────────
//
// A tenant can request a custom MatchConfig at session-creation time
// (POST /api/v1/sessions' optional `matchConfig` field — see that
// route). Never trust it directly: a tenant requesting groupWaitMs: 0
// or groupMaxSize: 10000 could degrade or abuse the matchmaker for
// every OTHER tenant sharing this server, not just their own sessions.
// Every field gets clamped to a platform-enforced safe range regardless
// of what's requested — the platform default (GAME_MATCH_CONFIGS above)
// is used for any field the tenant didn't specify.
const BOUNDS: Record<keyof MatchConfig, { min: number; max: number }> = {
  groupMinSize: { min: 1, max: 8 },
  groupMaxSize: { min: 1, max: 8 },
  groupWaitMs:  { min: 1_000, max: 60_000 },
  minGroups:    { min: 2, max: 8 },
  maxGroups:    { min: 2, max: 8 },
  lobbyWaitMs:  { min: 1_000, max: 60_000 },
};

function clamp(value: number, bounds: { min: number; max: number }): number {
  return Math.min(bounds.max, Math.max(bounds.min, value));
}

/**
 * Resolves a platform default merged with tenant-requested overrides,
 * every field clamped to BOUNDS above. Returns the platform default
 * unchanged (no clamping needed — it's already trusted) if no overrides
 * are given, so this is always safe to call even when a tenant didn't
 * customize anything.
 */
export function resolveMatchConfig(game: GameType, overrides?: Partial<MatchConfig>): MatchConfig {
  const base = getMatchConfig(game);
  if (!overrides) return base;

  const merged: MatchConfig = {
    groupMinSize: clamp(overrides.groupMinSize ?? base.groupMinSize, BOUNDS.groupMinSize),
    groupMaxSize: clamp(overrides.groupMaxSize ?? base.groupMaxSize, BOUNDS.groupMaxSize),
    groupWaitMs:  clamp(overrides.groupWaitMs  ?? base.groupWaitMs,  BOUNDS.groupWaitMs),
    minGroups:    clamp(overrides.minGroups    ?? base.minGroups,    BOUNDS.minGroups),
    maxGroups:    clamp(overrides.maxGroups    ?? base.maxGroups,    BOUNDS.maxGroups),
    lobbyWaitMs:  clamp(overrides.lobbyWaitMs  ?? base.lobbyWaitMs,  BOUNDS.lobbyWaitMs),
  };

  // What a game seats is fixed (GAME_TABLES above): a request for a different table is brought back to it, whatever the tenant asks, and the
  // tenant sees the resolved values in the session it gets back.
  const table = getGameTable(game);
  if (table) {
    merged.groupMinSize = clamp(merged.groupMinSize, table.groupSize);
    merged.groupMaxSize = clamp(merged.groupMaxSize, table.groupSize);
    merged.minGroups    = clamp(merged.minGroups,    table.groups);
    merged.maxGroups    = clamp(merged.maxGroups,    table.groups);
  }

  // Cross-field sanity — a max below its own min is nonsensical (no
  // group could ever be valid), not just out of range.
  if (merged.groupMaxSize < merged.groupMinSize) merged.groupMaxSize = merged.groupMinSize;
  if (merged.maxGroups    < merged.minGroups)    merged.maxGroups    = merged.minGroups;

  return merged;
}

// ── AFK config (per-game default, tenant-overridable) ──────────────────
//
// Separate registry from GAME_MATCH_CONFIGS above — AFK timing (how long
// an inactive player's turn runs before forfeit) is a different concern
// from matchmaking shape. Registered one game at a time, same discipline
// as everything else this session — only ludo has an entry right now;
// other games keep their own existing hardcoded AFK constants
// (unaffected) until they're explicitly migrated to this same pattern.
const GAME_AFK_CONFIGS: Partial<Record<GameType, AfkConfig>> = {
  ludo: { timeoutMs: 15_000, warnMs: 11_250 }, // warnMs = 75% of timeoutMs, matching ludo's own prior fixed ratio
};

/** Convenience getter — throws if game has no AFK config registered */
export function getAfkConfig(game: GameType): AfkConfig {
  const config = own(GAME_AFK_CONFIGS as Readonly<Record<string, AfkConfig>>, game);
  if (!config) throw new Error(`No AfkConfig registered for game: ${game}`);
  return config;
}

// A tenant can request a custom AfkConfig at session-creation time
// (POST /api/v1/sessions' optional `afkConfig` field). Same trust model
// as matchConfig: never used directly — a tenant requesting timeoutMs: 0
// would forfeit every player instantly; timeoutMs: 999999999 would
// effectively disable AFK protection. Both bounds-clamped regardless of
// what's requested.
const AFK_BOUNDS: Record<keyof AfkConfig, { min: number; max: number }> = {
  timeoutMs: { min: 5_000, max: 300_000 },
  warnMs:    { min: 1_000, max: 300_000 },
};

/**
 * Resolves a platform default merged with tenant-requested AFK
 * overrides, clamped to AFK_BOUNDS. Same shape as resolveMatchConfig —
 * returns the platform default unchanged if no overrides are given.
 */
export function resolveAfkConfig(game: GameType, overrides?: Partial<AfkConfig>): AfkConfig {
  const base = getAfkConfig(game);
  if (!overrides) return base;

  const merged: AfkConfig = {
    timeoutMs: clamp(overrides.timeoutMs ?? base.timeoutMs, AFK_BOUNDS.timeoutMs),
    warnMs:    clamp(overrides.warnMs    ?? base.warnMs,    AFK_BOUNDS.warnMs),
  };

  // Cross-field sanity — the warning must fire strictly before forfeit,
  // not at or after it.
  if (merged.warnMs >= merged.timeoutMs) merged.warnMs = Math.max(AFK_BOUNDS.warnMs.min, merged.timeoutMs - 1_000);

  return merged;
}