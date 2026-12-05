export type TurnDirection = 'clockwise' | 'counter_clockwise';
export type WinCondition = 'first_empty' | 'last_standing' | 'weighted_score';

export interface SpecialCardRule {
  action: 'draw' | 'skip' | 'change_suit';
  amount?: number;
  wild?: boolean;
  stackable?: boolean;
  stackableWith?: string[];
  /** Ranks that nullify a pending pickup. */
  counters?: string[];
  /** Ranks that redirect a pending pickup to the next player without adding to it. */
  passers?: string[];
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
  /** Ranks playable on any card regardless of suit or rank (unless a pickup is pending). */
  wildRanks?: string[];
}

/** Players needed to start / allowed at a table: 2 groups of 1 to 2 players, as the server's match config says. */
export const CHKOBE_MIN_PLAYERS = 2;
export const CHKOBE_MAX_PLAYERS = 4;

export const CHKOBE_RULES: ChkobeRules = {
  maxPlayers: CHKOBE_MAX_PLAYERS,
  minPlayers: CHKOBE_MIN_PLAYERS,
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
    // A 7 makes the next player pick up 2. Nothing can be stacked on it, and nothing counters it
    // (the commented-out lines in the original rules file are the options that were left off).
    '7': { action: 'draw', amount: 2, stackable: false },
    A: { action: 'skip' },
    J: { action: 'change_suit' },
    // A joker is wild and makes the next player pick up 4.
    JOKER: { action: 'draw', amount: 4, wild: true, stackable: false },
  },
  suitRules: {
    JOKER_RED:   ['hearts', 'diamonds'],
    JOKER_BLACK: ['spades', 'clubs'],
  },
  matchRules: { canMatchByRank: true, canMatchBySuit: true },
  wildRanks: ['J'],
};
