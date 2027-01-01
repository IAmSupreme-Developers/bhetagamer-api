/**
 * The server side of a Chkobe game: it owns everything hidden (the deck, every hand, the shuffles, which card a draw
 * produces, bot bias). All the table rules (which cards can be played, what a card does, pickups, skips, turn order,
 * the win conditions, leaving the game) live in @beta-gamer/chkobe and are called from here, the same code clients run.
 * Do not add table rules to this file.
 */
import {
  applyPlay, canPlay as tableCanPlay, declareCheck as tableDeclareCheck, drawPlan, removePlayer as tableRemovePlayer, applyDraw, dealPlan,
} from '@beta-gamer/chkobe';
import type { Card, ChkobeTable, PendingPickup, Rank, Suit } from '@beta-gamer/chkobe';
import type { ChkobeRules } from './rules';
import { BotBiasMap, favorableOutcomeProbability } from '../shared/bot-bias';

export type { Card, PendingPickup, Rank, Suit };

export interface PlayerState {
  id: string;
  hand: Card[];
  declaredCheck: boolean;
  position?: number; // final rank (1st, 2nd, etc.) for last_standing / weighted_score
}

export interface ChkobeGameState {
  deck: Card[];
  discardPile: Card[];
  players: PlayerState[];
  currentTurn: number;
  activeSuit: Suit | null; // set when J changes suit
  pendingPickup: PendingPickup | null;
  finishedPlayers: string[]; // player ids in finish order
  gameOver: boolean;
  winners: string[]; // ordered
}

const SUITS: Suit[] = ['hearts', 'diamonds', 'spades', 'clubs'];
const RANKS: Rank[] = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

function buildDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ id: `${rank}_${suit}`, rank, suit, isJoker: false });
    }
  }
  deck.push({ id: 'JOKER_red',   rank: 'JOKER', suit: 'red',   isJoker: true });
  deck.push({ id: 'JOKER_black', rank: 'JOKER', suit: 'black', isJoker: true });
  return deck;
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export class ChkobeEngine {
  private rules: ChkobeRules;
  private state: ChkobeGameState;
  private groups: string[][];  // each inner array = one team's player IDs
  /** Per-player difficulty/elo for bots only — see LudoEngine's identical field for why. */
  private botBias: BotBiasMap;

  constructor(rules: ChkobeRules, playerIds: string[], groups: string[][] = [], botBias: BotBiasMap = {}) {
    // Every player is dealt the same number of cards: the rules' 7, or fewer when the deck cannot give 7 to everyone (see dealPlan). A table that
    // cannot be dealt at all throws here, before anything exists, so a match never starts half-dealt.
    const plan = dealPlan(playerIds.length, rules.initialHandSize);
    if (!plan.ok) throw new Error(`chkobe_cannot_deal:${plan.reason}`);
    this.rules = plan.handSize === rules.initialHandSize ? rules : { ...rules, initialHandSize: plan.handSize };
    this.groups = groups.length > 0 ? groups : playerIds.map(id => [id]); // default: every player is their own team
    this.botBias = botBias;
    this.state = this.initState(playerIds);
  }

  private initState(playerIds: string[]): ChkobeGameState {
    // The first shuffle is used whenever it gives a card to play over, which at any ordinary table is always. Only at a very big table, where very few
    // cards are left after dealing, can the leftovers be all special cards; then the deck is shuffled and dealt again.
    for (let attempt = 0; attempt < 50; attempt++) {
      const state = this.dealOnce(playerIds);
      if (state) return state;
    }
    throw new Error('chkobe_cannot_deal:no_starter');
  }

  private dealOnce(playerIds: string[]): ChkobeGameState | null {
    const deck = shuffle(buildDeck());
    const players: PlayerState[] = playerIds.map(id => ({ id, hand: [], declaredCheck: false }));

    // Deal initial hands
    for (let i = 0; i < this.rules.initialHandSize; i++) {
      for (const p of players) p.hand.push(deck.pop()!);
    }

    // Flip first card — skip jokers/specials as starter
    let starter: Card | undefined;
    do { starter = deck.pop(); } while (starter && (starter.isJoker || starter.rank in this.rules.specialCards));
    if (!starter) return null; // what was left after dealing was all special cards
    const discardPile = [starter];

    return {
      deck, discardPile, players,
      currentTurn: 0, activeSuit: null,
      pendingPickup: null, finishedPlayers: [],
      gameOver: false, winners: [],
    };
  }

  getState(): ChkobeGameState { return this.state; }
  /** The rules this match is played by (the shipped ones, plus any the tenant set for the match). */
  getRules(): ChkobeRules { return this.rules; }

  getPublicState(forPlayerId?: string) {
    const s = this.state;
    return {
      discardPile: s.discardPile,
      deckCount: s.deck.length,
      currentTurn: s.currentTurn,
      activeSuit: s.activeSuit,
      pendingPickup: s.pendingPickup,
      finishedPlayers: s.finishedPlayers,
      gameOver: s.gameOver,
      winners: s.winners,
      players: s.players.map(p => ({
        id: p.id,
        handCount: p.hand.length,
        declaredCheck: p.declaredCheck,
        position: p.position,
        // Only reveal hand to the owning player
        hand: forPlayerId === p.id ? p.hand : undefined,
      })),
    };
  }

  topCard(): Card { return this.state.discardPile[this.state.discardPile.length - 1]; }

  /** The public table (what every player may see), built from the full state. */
  private table(): ChkobeTable {
    const s = this.state;
    return {
      discardPile: s.discardPile,
      deckCount: s.deck.length,
      currentTurn: s.currentTurn,
      activeSuit: s.activeSuit,
      pendingPickup: s.pendingPickup,
      finishedPlayers: s.finishedPlayers,
      gameOver: s.gameOver,
      winners: s.winners,
      players: s.players.map(p => ({ id: p.id, handCount: p.hand.length, declaredCheck: p.declaredCheck, position: p.position })),
    };
  }

  /** Copies the package's answer for the public fields back into the full state (hands and the deck stay ours). */
  private commit(next: ChkobeTable): void {
    const s = this.state;
    s.discardPile = next.discardPile;
    s.currentTurn = next.currentTurn;
    s.activeSuit = next.activeSuit;
    s.pendingPickup = next.pendingPickup;
    s.finishedPlayers = next.finishedPlayers;
    s.gameOver = next.gameOver;
    s.winners = next.winners;
    for (const p of s.players) {
      const t = next.players.find(tp => tp.id === p.id);
      if (!t) continue;
      p.declaredCheck = t.declaredCheck;
      p.position = t.position;
    }
  }

  canPlay(card: Card, playerId: string): boolean {
    return tableCanPlay(this.table(), card, playerId, this.rules);
  }

  /**
   * The message playCard() would answer with if this play were refused, or null when it is allowed. Changes nothing,
   * so a play can be checked before anything is charged for it (see play-step.ts).
   */
  validatePlay(playerId: string, cardId: string): string | null {
    const s = this.state;
    const playerIdx = s.players.findIndex(p => p.id === playerId);
    if (playerIdx === -1) return 'Player not found';
    if (playerIdx !== s.currentTurn) return 'Not your turn';
    const card = s.players[playerIdx].hand.find(c => c.id === cardId);
    if (!card) return 'Card not in hand';
    if (s.gameOver) return 'Game is over';
    return tableCanPlay(this.table(), card, playerId, this.rules) ? null : 'Invalid card';
  }

  /** Play a card. Returns an error string or null on success. */
  playCard(playerId: string, cardId: string, declaredSuit?: Suit): string | null {
    const s = this.state;
    const playerIdx = s.players.findIndex(p => p.id === playerId);
    if (playerIdx === -1) return 'Player not found';
    if (playerIdx !== s.currentTurn) return 'Not your turn';

    const player = s.players[playerIdx];
    const cardIdx = player.hand.findIndex(c => c.id === cardId);
    if (cardIdx === -1) return 'Card not in hand';

    const card = player.hand[cardIdx];
    // Only the weighted_score win condition reads hands, and it needs them as they will be once this card has gone.
    const hands = this.rules.winCondition === 'weighted_score'
      ? Object.fromEntries(s.players.map(p => [p.id, p.id === playerId ? p.hand.filter(c => c.id !== cardId) : p.hand]))
      : undefined;

    const result = applyPlay(this.table(), { playerId, card, declaredSuit }, this.rules, { groups: this.groups, hands });
    if (!result.ok) return result.reason === 'invalid_card' ? 'Invalid card' : result.reason === 'game_over' ? 'Game is over' : 'Invalid move';

    player.hand.splice(cardIdx, 1);
    this.commit(result.table);
    return null;
  }

  /** Draw card(s) when no valid play. Returns drawn cards or error. */
  drawCards(playerId: string): { drawn: Card[]; skipped: boolean } | string {
    const s = this.state;
    const plan = drawPlan(this.table(), playerId, this.rules);
    if (!plan.ok) return plan.reason === 'player_not_found' ? 'Player not found' : plan.reason === 'not_your_turn' ? 'Not your turn' : 'Game is over';

    const before = this.table();
    const pileBefore = s.discardPile.length;
    const player = s.players[s.currentTurn];

    let drawn: Card[];
    if (plan.kind === 'pickup') {
      // A pending pickup targeting this player must be absorbed — pure random on purpose (a forced punishment
      // must not get quietly undone by luck).
      drawn = this.drawFromDeck(player, plan.count);
    } else {
      // Normal (voluntary) draw — draw drawOnNoMatch cards and skip. The
      // only draw path that's ever bias-eligible: this one is a routine
      // "nothing to play" action, not a penalty like the pending-pickup
      // absorb above or applyCheckPenalty below — those stay pure random on
      // purpose, so a forced punishment can't quietly get undone by luck.
      drawn = this.drawFavorable(player, plan.count, playerId);
    }

    // The package settles what the draw did to the table (pickup cleared, turn passed); the cards themselves are ours.
    const result = applyDraw(before, playerId, drawn.length, this.rules, { reshuffled: s.discardPile.length < pileBefore, deckCount: s.deck.length });
    if (result.ok) {
      s.pendingPickup = result.table.pendingPickup;
      s.currentTurn = result.table.currentTurn;
    }
    return { drawn, skipped: true };
  }

  /** Declare "check" when playing second-to-last card */
  declareCheck(playerId: string): string | null {
    const result = tableDeclareCheck(this.table(), playerId);
    if (!result.ok) return result.reason === 'player_not_found' ? 'Player not found' : 'Check can only be declared with 1 card remaining';
    this.commit(result.table);
    return null;
  }

  /** Call this after a player plays their second-to-last card without declaring check */
  applyCheckPenalty(playerId: string): Card[] {
    const player = this.state.players.find(p => p.id === playerId);
    if (!player) return [];
    return this.drawFromDeck(player, this.rules.checkPenalty);
  }

  /**
   * Bias-eligible version of drawFromDeck, used only for the voluntary
   * "no legal play" draw. With probability favorableOutcomeProbability(),
   * draws whichever card in the remaining deck is best for this player
   * instead of the literal top — never a fabricated card, always one
   * that's genuinely still in the deck (see findFavorableCardIndex).
   * Falls back to the plain top-of-deck draw otherwise.
   */
  private drawFavorable(player: PlayerState, count: number, playerId: string): Card[] {
    if (Math.random() >= favorableOutcomeProbability(this.botBias[playerId])) {
      return this.drawFromDeck(player, count);
    }

    const s = this.state;
    const drawn: Card[] = [];
    for (let i = 0; i < count; i++) {
      if (s.deck.length === 0) this.reshuffleDeck();
      if (s.deck.length === 0) break;

      const idx  = this.findFavorableCardIndex(playerId);
      const card = idx === -1 ? s.deck.pop()! : s.deck.splice(idx, 1)[0];
      player.hand.push(card);
      drawn.push(card);
    }
    player.declaredCheck = false;
    return drawn;
  }

  /**
   * Index (nearest-to-top first — deck.pop() takes from the end) of the
   * first remaining card that's either immediately playable right now
   * (via the same canPlay() a normal turn uses) or a special/disruptive
   * rank — either gives the bot real future value, unlike a random dead
   * card. -1 if nothing in the deck qualifies.
   */
  private findFavorableCardIndex(playerId: string): number {
    const s = this.state;
    for (let i = s.deck.length - 1; i >= 0; i--) {
      const card = s.deck[i];
      if (this.canPlay(card, playerId) || this.rules.specialCards[card.rank] !== undefined) return i;
    }
    return -1;
  }

  private drawFromDeck(player: PlayerState, count: number): Card[] {
    const s = this.state;
    const drawn: Card[] = [];
    for (let i = 0; i < count; i++) {
      if (s.deck.length === 0) this.reshuffleDeck();
      if (s.deck.length === 0) break;
      const card = s.deck.pop()!;
      player.hand.push(card);
      drawn.push(card);
    }
    player.declaredCheck = false; // reset check flag on draw
    return drawn;
  }

  private reshuffleDeck(): void {
    const s = this.state;
    if (s.discardPile.length <= 1) return;
    const top = s.discardPile.pop()!;
    s.deck = shuffle(s.discardPile);
    s.discardPile = [top];
  }

  /**
   * Remove a player entirely (AFK forfeit) — splices them out of the
   * rotation and out of their team, so `last_standing`'s "every teammate
   * finished" check never ends up waiting forever on someone who's gone.
   * The table side (who moves next, resolved by player ID so it wraps
   * correctly in either turn direction; the lapsed pickup; the teams) is
   * removePlayer() in @beta-gamer/chkobe; this method only removes the
   * hand with the player. Only the current player can ever be AFK'd (see
   * afk-timers.ts), so any pending pickup they owed lapses with them.
   */
  removePlayer(playerId: string): void {
    const s = this.state;
    const idx = s.players.findIndex(p => p.id === playerId);
    if (idx === -1) return;

    const out = tableRemovePlayer(this.table(), this.groups, playerId, this.rules);

    s.players.splice(idx, 1);
    // Teams are updated in place: the room holds the same arrays.
    this.groups.forEach((team, i) => { team.length = 0; team.push(...out.groups[i]); });
    if (s.players.length === 0) return;

    s.currentTurn = out.table.currentTurn;
    s.pendingPickup = out.table.pendingPickup;
  }

  loadState(state: ChkobeGameState): void { this.state = state; }
}
