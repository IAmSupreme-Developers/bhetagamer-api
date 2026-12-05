export type Suit = 'hearts' | 'diamonds' | 'spades' | 'clubs';
export type Rank = '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'A';

export interface Card {
  id: string;
  rank: Rank | 'JOKER';
  /** Jokers use 'red' / 'black'. */
  suit: Suit | 'red' | 'black';
  isJoker: boolean;
}

/** A draw penalty someone has to absorb (or pass on / counter, depending on the rules). */
export interface PendingPickup {
  total: number;
  targetPlayerIndex: number;
}

/** What everybody at the table can see about a player. Hands are NOT here: they are hidden information. */
export interface PublicPlayer {
  id: string;
  handCount: number;
  declaredCheck: boolean;
  /** Final rank (1st, 2nd, ...) once the player has finished. */
  position?: number;
}

/**
 * The public state of a game: the same shape the server broadcasts as `publicState`
 * (minus the owner's own `hand`, which is not part of the table). Plain JSON only.
 */
export interface ChkobeTable {
  /** The whole discard pile, oldest first. Only the top card matters to the rules. */
  discardPile: Card[];
  deckCount: number;
  /** Index into `players` of whoever moves next. */
  currentTurn: number;
  /** Set when a J changes the suit; cleared by the next card. */
  activeSuit: Suit | null;
  pendingPickup: PendingPickup | null;
  /** Player ids in finish order. */
  finishedPlayers: string[];
  gameOver: boolean;
  /** Winning player ids. */
  winners: string[];
  players: PublicPlayer[];
}

/** A card the player at the table is playing. The caller has already checked it is in that player's hand. */
export interface Play {
  playerId: string;
  card: Card;
  /** The suit a J asks for. */
  declaredSuit?: Suit;
}

export type ChkobeEvent =
  | { type: 'played'; playerId: string; card: Card }
  | { type: 'pickup_started'; total: number; targetPlayerIndex: number }
  | { type: 'pickup_stacked'; total: number; targetPlayerIndex: number }
  | { type: 'pickup_passed'; targetPlayerIndex: number }
  | { type: 'pickup_countered' }
  | { type: 'suit_changed'; suit: Suit | null }
  | { type: 'finished'; playerId: string; position: number }
  | { type: 'game_over'; winners: string[] }
  | { type: 'drew'; playerId: string; count: number; absorbedPickup: boolean }
  | { type: 'check_declared'; playerId: string };

export type PlayRejectReason =
  | 'game_over'
  | 'player_not_found'
  | 'not_your_turn'
  | 'no_cards'
  | 'invalid_card'
  /** The weighted_score win condition needs every player's hand, which only the server has. */
  | 'hands_required';

export type PlayResult =
  | { ok: true; table: ChkobeTable; events: ChkobeEvent[] }
  | { ok: false; reason: PlayRejectReason };

export type DrawRejectReason = 'game_over' | 'player_not_found' | 'not_your_turn' | 'bad_count';

export type DrawResult =
  | { ok: true; table: ChkobeTable; events: ChkobeEvent[] }
  | { ok: false; reason: DrawRejectReason };

/** What a draw would do right now, so the server knows how many cards to take from the deck. */
export type DrawPlan =
  | { ok: true; kind: 'pickup' | 'voluntary'; count: number }
  | { ok: false; reason: 'game_over' | 'player_not_found' | 'not_your_turn' };

export type CheckResult =
  | { ok: true; table: ChkobeTable; events: ChkobeEvent[] }
  | { ok: false; reason: 'player_not_found' | 'needs_one_card' };

/** Extra facts that only the server knows. */
export interface PlayOptions {
  /** Team membership (each inner array is one team). Defaults to every player being their own team. */
  groups?: string[][];
  /**
   * Every player's hand AFTER this card has left the playing hand. Only the weighted_score win
   * condition reads it; without it that condition cannot be settled and the play is refused
   * with 'hands_required'.
   */
  hands?: Record<string, readonly Card[]>;
}

export interface DrawOptions {
  /** True when the server had to reshuffle the discard pile into the deck to finish this draw. */
  reshuffled?: boolean;
  /** The deck size after the draw. Defaults to the old size minus the cards drawn. */
  deckCount?: number;
}
