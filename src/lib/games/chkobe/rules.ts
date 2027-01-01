import type { MatchConfig } from '../../gaas/types';
import { getMatchConfig } from '../shared/game-configs';

// The rules themselves live in @beta-gamer/chkobe, the same package clients use. This file only re-exports them
// and keeps what is specific to the server: how the matchmaker groups players.
export { CHKOBE_RULES, CHKOBE_MIN_PLAYERS, CHKOBE_MAX_PLAYERS } from '@beta-gamer/chkobe';
export type { ChkobeRules, SpecialCardRule, TurnDirection, WinCondition } from '@beta-gamer/chkobe';

/**
 * What matchmaking aims for by default: two groups of one or two players each, so a default game has 2 to 4 players. It is the platform's own
 * entry for chkobe (shared/game-configs.ts), not a second copy. What chkobe SEATS is wider (up to CHKOBE_MAX_PLAYERS = 8, whatever the deck can
 * deal): see GAME_TABLES there. test/chkobe-engine.test.ts fails if the package's numbers and these ever disagree.
 */
export const CHKOBE_MATCH_CONFIG: MatchConfig = getMatchConfig('chkobe');

export const CHKOBE_START_COUNTDOWN_MS = 15_000; // countdown when minPlayers met but room not full
