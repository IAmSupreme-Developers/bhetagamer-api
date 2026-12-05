// (original: import type { MatchConfig } from '../../gaas/types';) The server's own type, which this folder cannot import:
interface MatchConfig { [key: string]: number }

export const CHKOBE_MATCH_CONFIG: MatchConfig = {
  groupMinSize: 1,
  groupMaxSize: 2,
  groupWaitMs: 15_000,
  minGroups: 2,
  maxGroups: 2,
  lobbyWaitMs: 10_000,
};

// Minimum total players needed to start; game starts immediately at maxGroups * groupMaxSize
export const CHKOBE_MIN_PLAYERS = 2;  // minGroups * groupMinSize
export const CHKOBE_MAX_PLAYERS = 4;  // maxGroups * groupMaxSize
export const CHKOBE_START_COUNTDOWN_MS = 15_000; // countdown when minPlayers met but room not full

export type TurnDirection = 'clockwise' | 'counter_clockwise';
export type WinCondition = 'first_empty' | 'last_standing' | 'weighted_score';

export interface SpecialCardRule {
  action: 'draw' | 'skip' | 'change_suit';
  amount?: number;
  wild?: boolean;
  stackable?: boolean;
  stackableWith?: string[];
  counters?: string[];   // nullifies pending pickup
  passers?: string[];    // redirects pickup to next player without adding
}

export interface ChkobeRules {
  maxPlayers: number;
  minPlayers: number;
  deck: 'standard52+jokers';
  initialHandSize: number;
  drawOnNoMatch: number;
  allowPickupStacking: boolean;
  checkRequired: boolean;
  checkPenalty: number;
  winCondition: WinCondition;
  turnDirection: TurnDirection;
  cardWeights: Record<string, number>;
  specialCards: Record<string, SpecialCardRule>;
  suitRules: { JOKER_RED: string[]; JOKER_BLACK: string[] };
  matchRules: { canMatchByRank: boolean; canMatchBySuit: boolean };
  wildRanks?: string[]; // ranks playable on any card regardless of suit/rank
}

export const CHKOBE_RULES: ChkobeRules = {
  maxPlayers: 8,
  minPlayers: 4,
  deck: 'standard52+jokers',
  initialHandSize: 7,
  drawOnNoMatch: 1,
  allowPickupStacking: true,
  checkRequired: true,
  checkPenalty: 1,
  winCondition: 'first_empty',
  turnDirection: 'clockwise',
  cardWeights: {
    JOKER: 40, A: 11, K: 2, Q: 3, J: 20, '10': 10, '2': 2, default: 1,
  },
  specialCards: {
    '7': {
      action: 'draw',
      amount: 2,
      stackable: false,
      // stackableWith: ['7', 'JOKER'],
      // counters: ['J'], 
      // passers: ['A'],
    },
    A: { action: 'skip' },
    J: { action: 'change_suit' },
    JOKER: {
      action: 'draw',
      amount: 4,
      wild: true, // can be played on any card
      stackable: false,
      // stackableWith: ['JOKER', '7'],
      // counters: ['J'],
    },
  },
  suitRules: {
    JOKER_RED:   ['hearts', 'diamonds'],
    JOKER_BLACK: ['spades', 'clubs'],
  },
  matchRules: { canMatchByRank: true, canMatchBySuit: true },
  wildRanks: ['J'],
};
