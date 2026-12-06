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
 */

import type { GameType, MatchConfig, AfkConfig } from '../../gaas/types';

export const GAME_MATCH_CONFIGS: Record<GameType, MatchConfig> = {
  chess: {
    groupMinSize: 1,
    groupMaxSize: 1,
    groupWaitMs:  15_000,
    minGroups:    2,
    maxGroups:    2,
    lobbyWaitMs:  10_000,
  },
  checkers: {
    groupMinSize: 1,
    groupMaxSize: 1,
    groupWaitMs:  15_000,
    minGroups:    2,
    maxGroups:    2,
    lobbyWaitMs:  10_000,
  },
  connect4: {
    groupMinSize: 1,
    groupMaxSize: 1,
    groupWaitMs:  15_000,
    minGroups:    2,
    maxGroups:    2,
    lobbyWaitMs:  10_000,
  },
  tictactoe: {
    groupMinSize: 1,
    groupMaxSize: 1,
    groupWaitMs:  15_000,
    minGroups:    2,
    maxGroups:    2,
    lobbyWaitMs:  10_000,
  },
  pool: {
    groupMinSize: 1,
    groupMaxSize: 1,
    groupWaitMs:  15_000,
    minGroups:    2,
    maxGroups:    2,
    lobbyWaitMs:  10_000,
  },
  chkobe: {
    groupMinSize: 1,
    groupMaxSize: 2,
    groupWaitMs:  15_000,
    minGroups:    2,
    maxGroups:    2,
    lobbyWaitMs:  10_000,
  },
  archery: {
    groupMinSize: 1,
    groupMaxSize: 1,
    groupWaitMs:  15_000,
    minGroups:    2,
    maxGroups:    2,
    lobbyWaitMs:  10_000,
  },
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
  football: {
    // 1v1 only, same shape as checkers/connect4 — FootballEngine.ts is
    // hardcoded to two sides of one player each, not written generically
    // for N players per side the way fight-arena's is.
    groupMinSize: 1,
    groupMaxSize: 1,
    groupWaitMs:  15_000,
    minGroups:    2,
    maxGroups:    2,
    lobbyWaitMs:  10_000,
  },
};

/** Convenience getter — throws if game is not registered */
export function getMatchConfig(game: GameType): MatchConfig {
  const config = GAME_MATCH_CONFIGS[game];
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
  const config = GAME_AFK_CONFIGS[game];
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