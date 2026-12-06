import type { MatchConfig } from '../../gaas/types';

/** Matchmaking shape: archery is 1 versus 1 (tournaments are built above the game by the tenant). */
export const ARCHERY_MATCH_CONFIG: MatchConfig = {
  groupMinSize: 1,
  groupMaxSize: 1,
  groupWaitMs: 15_000,
  minGroups: 2,
  maxGroups: 2,
  lobbyWaitMs: 10_000,
};

// The game rules themselves (ends, timeouts, auto-shots, wind, rings, equipment) live in @beta-gamer/archery.
// A tenant's gameRules override goes through its resolveArcheryRules, which clamps and ignores bad values.
