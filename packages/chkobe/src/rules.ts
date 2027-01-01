export type TurnDirection = 'clockwise' | 'counter_clockwise';
export type WinCondition = 'first_empty' | 'last_standing' | 'weighted_score';

export interface SpecialCardRule {
  action: 'draw' | 'skip' | 'change_suit';
  amount?: number;
  /**
   * Only read for the joker. `true`: the joker is wild, playable on anything, even on a pickup you owe (the engine's
   * original behaviour). `false` or left out: the joker follows its colour. A red joker (hearts and diamonds) can be
   * played on a red card or on any joker; a black joker (spades and clubs) on a black card or on any joker. To let a
   * joker also go on a 7 or a joker that is waiting as a pickup, whatever the colour, list 'JOKER' in that card's
   * `stackableWith`, `counters` or `passers` (what the joker then does to the pickup).
   */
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
  /**
   * OPTIONAL, left out by default (it then means 1). Read only with `first_empty` and with every player on their own (no teams). How many
   * places are decided before the game ends: 1 ends it when the first player empties their hand (the original behaviour); 2 or 3 play on until
   * that many players have emptied theirs, and the places are the order they finished in. Reaching every place but the last is the same as the
   * game ending when one player is left, the last place going to that player.
   */
  placesPaid?: number;
}

/**
 * The table: from 2 to 8 players, one to a group. What really decides whether a number of players can be dealt is the deck (see dealPlan in
 * ./deal), which works out how many cards each player gets for ANY number of players and refuses a table it cannot deal; 8 is the table the
 * server seats. At 8 players everyone is dealt 6 cards (8 x 6 = 48 of the 53 cards that can be dealt).
 */
export const CHKOBE_MIN_PLAYERS = 2;
export const CHKOBE_MAX_PLAYERS = 8;
/**
 * The most cards anyone is dealt at the start. A tenant may ask for fewer, never more. 6 is the largest hand that can be dealt at every table
 * from 2 to CHKOBE_MAX_PLAYERS: 8 x 6 = 48 cards of the 53 that can be dealt, while 7 each would need 56.
 */
export const CHKOBE_MAX_HAND = 6;

export const CHKOBE_RULES: ChkobeRules = {
  maxPlayers: CHKOBE_MAX_PLAYERS,
  minPlayers: CHKOBE_MIN_PLAYERS,
  deck: 'standard52+jokers',
  initialHandSize: CHKOBE_MAX_HAND,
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
    // A joker makes the next player pick up 4. It is red or black and is played on a card of its own colour
    // (red: hearts and diamonds, black: spades and clubs) or on another joker. It is not wild.
    JOKER: { action: 'draw', amount: 4, stackable: false },
  },
  suitRules: {
    JOKER_RED:   ['hearts', 'diamonds'],
    JOKER_BLACK: ['spades', 'clubs'],
  },
  matchRules: { canMatchByRank: true, canMatchBySuit: true },
  wildRanks: ['J'],
};
