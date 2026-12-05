import type { MatchConfig } from '../../gaas/types';

// The rules themselves live in @beta-gamer/chkobe, the same package clients use. This file only re-exports them
// and keeps what is specific to the server: how the matchmaker groups players.
export { CHKOBE_RULES, CHKOBE_MIN_PLAYERS, CHKOBE_MAX_PLAYERS } from '@beta-gamer/chkobe';
export type { ChkobeRules, SpecialCardRule, TurnDirection, WinCondition } from '@beta-gamer/chkobe';

/**
 * Two groups of one or two players each, so a game has 2 to 4 players. CHKOBE_MIN_PLAYERS (2 = minGroups * groupMinSize)
 * and CHKOBE_MAX_PLAYERS (4 = maxGroups * groupMaxSize) in the package are these numbers; test/chkobe-engine.test.ts
 * fails if the two ever disagree.
 */
export const CHKOBE_MATCH_CONFIG: MatchConfig = {
  groupMinSize: 1,
  groupMaxSize: 2,
  groupWaitMs: 15_000,
  minGroups: 2,
  maxGroups: 2,
  lobbyWaitMs: 10_000,
};

export const CHKOBE_START_COUNTDOWN_MS = 15_000; // countdown when minPlayers met but room not full
