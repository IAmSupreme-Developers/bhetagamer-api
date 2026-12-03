import { ChkobeRules, WinCondition } from './rules';
import { playerTeam, isTeamFinished, resolveWinnersByScore } from '../../game-engine-multi/teams';
import { BotBiasMap, favorableOutcomeProbability } from '../shared/bot-bias';

export type Suit = 'hearts' | 'diamonds' | 'spades' | 'clubs';
export type Rank = '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'A';

export interface Card {
  id: string;
  rank: Rank | 'JOKER';
  suit: Suit | 'red' | 'black'; // jokers use red/black
  isJoker: boolean;
}

export interface PendingPickup {
  total: number;
  targetPlayerIndex: number;
}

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
    this.rules = rules;
    this.groups = groups.length > 0 ? groups : playerIds.map(id => [id]); // default: every player is their own team
    this.botBias = botBias;
    this.state = this.initState(playerIds);
  }

  private initState(playerIds: string[]): ChkobeGameState {
    const deck = shuffle(buildDeck());
    const players: PlayerState[] = playerIds.map(id => ({ id, hand: [], declaredCheck: false }));

    // Deal initial hands
    for (let i = 0; i < this.rules.initialHandSize; i++) {
      for (const p of players) p.hand.push(deck.pop()!);
    }

    // Flip first card — skip jokers/specials as starter
    let starter: Card;
    do { starter = deck.pop()!; } while (starter.isJoker || starter.rank in this.rules.specialCards);
    const discardPile = [starter];

    return {
      deck, discardPile, players,
      currentTurn: 0, activeSuit: null,
      pendingPickup: null, finishedPlayers: [],
      gameOver: false, winners: [],
    };
  }

  getState(): ChkobeGameState { return this.state; }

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

  canPlay(card: Card, playerId: string): boolean {
    const s = this.state;
    const player = s.players[s.currentTurn];
    if (player.id !== playerId) return false;

    const top = this.topCard();
    const { matchRules, specialCards, suitRules } = this.rules;

    // Wild joker can always be played
    if (card.isJoker && specialCards['JOKER']?.wild) return true;

    // wildRanks — playable on any card (e.g. J)
    if (this.rules.wildRanks?.includes(card.rank as string) && !s.pendingPickup) return true;

    // If there's a pending pickup, only stackable/counter/passer cards are allowed
    if (s.pendingPickup) {
      const topRule = specialCards[top.rank];
      if (!topRule?.stackable) return false;
      const allowed = [
        ...(topRule.stackableWith ?? []),
        ...(topRule.counters ?? []),
        ...(topRule.passers ?? []),
      ];
      return allowed.includes(card.rank);
    }

    // Active suit (after J change_suit)
    const effectiveSuit = s.activeSuit ?? (top.isJoker
      ? (top.suit === 'red' ? suitRules.JOKER_RED : suitRules.JOKER_BLACK)
      : [top.suit as Suit]);

    const suitMatch = Array.isArray(effectiveSuit)
      ? effectiveSuit.includes(card.suit as Suit)
      : card.suit === effectiveSuit;

    if (matchRules.canMatchBySuit && suitMatch) return true;
    if (matchRules.canMatchByRank && card.rank === top.rank) return true;

    return false;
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
    if (!this.canPlay(card, playerId)) return 'Invalid card';

    // Remove from hand
    player.hand.splice(cardIdx, 1);
    s.discardPile.push(card);
    s.activeSuit = null;

    const rule = this.rules.specialCards[card.rank];

    // Handle pending pickup interactions
    if (s.pendingPickup) {
      const top = s.discardPile[s.discardPile.length - 2]; // card before this one
      const topRule = this.rules.specialCards[top.rank];

      if (topRule?.counters?.includes(card.rank)) {
        // Nullify the pickup
        s.pendingPickup = null;
      } else if (topRule?.passers?.includes(card.rank)) {
        // Redirect to next player without adding
        s.pendingPickup.targetPlayerIndex = this.nextActiveIndex(s.currentTurn);
      } else if (topRule?.stackableWith?.includes(card.rank) && rule?.action === 'draw') {
        // Stack — add to total
        s.pendingPickup.total += rule.amount ?? 0;
        s.pendingPickup.targetPlayerIndex = this.nextActiveIndex(s.currentTurn);
      }
    } else if (rule) {
      if (rule.action === 'draw') {
        s.pendingPickup = {
          total: rule.amount ?? 0,
          targetPlayerIndex: this.nextActiveIndex(s.currentTurn),
        };
      } else if (rule.action === 'change_suit') {
        s.activeSuit = declaredSuit ?? null;
      }
    }

    // Check win condition for this player
    if (player.hand.length === 0) {
      this.handlePlayerFinished(playerIdx);
      if (s.gameOver) return null;
    }

    // Advance turn
    this.advanceTurn(card, rule);
    return null;
  }

  /** Draw card(s) when no valid play. Returns drawn cards or error. */
  drawCards(playerId: string): { drawn: Card[]; skipped: boolean } | string {
    const s = this.state;
    const playerIdx = s.players.findIndex(p => p.id === playerId);
    if (playerIdx === -1) return 'Player not found';
    if (playerIdx !== s.currentTurn) return 'Not your turn';

    const player = s.players[playerIdx];

    // If there's a pending pickup targeting this player, they must absorb it
    if (s.pendingPickup && s.pendingPickup.targetPlayerIndex === playerIdx) {
      const drawn = this.drawFromDeck(player, s.pendingPickup.total);
      s.pendingPickup = null;
      this.nextTurn();
      return { drawn, skipped: true };
    }

    // Normal (voluntary) draw — draw drawOnNoMatch cards and skip. The
    // only draw path that's ever bias-eligible: this one is a routine
    // "nothing to play" action, not a penalty like the pending-pickup
    // absorb above or applyCheckPenalty below — those stay pure random on
    // purpose, so a forced punishment can't quietly get undone by luck.
    const drawn = this.drawFavorable(player, this.rules.drawOnNoMatch, playerId);
    this.nextTurn();
    return { drawn, skipped: true };
  }

  /** Declare "check" when playing second-to-last card */
  declareCheck(playerId: string): string | null {
    const player = this.state.players.find(p => p.id === playerId);
    if (!player) return 'Player not found';
    if (player.hand.length !== 1) return 'Check can only be declared with 1 card remaining';
    player.declaredCheck = true;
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

  private dirOffset(from: number, offset: number): number {
    const dir = this.rules.turnDirection === 'counter_clockwise' ? -1 : 1;
    const total = this.state.players.length;
    return ((from + dir * offset) % total + total) % total;
  }

  private nextActiveIndex(from: number): number {
    return this.dirOffset(from, 1);
  }

  private advanceTurn(card: Card, rule?: { action: string } | undefined): void {
    const s = this.state;
    if (rule?.action === 'skip' && !s.pendingPickup) {
      // Skip next player — advance by 2
      s.currentTurn = this.dirOffset(s.currentTurn, 2);
    } else if (s.pendingPickup) {
      // Jump to the pickup target
      s.currentTurn = s.pendingPickup.targetPlayerIndex;
    } else {
      this.nextTurn();
    }
  }

  private nextTurn(): void {
    this.state.currentTurn = this.dirOffset(this.state.currentTurn, 1);
  }

  private handlePlayerFinished(playerIdx: number): void {
    const s = this.state;
    const player = s.players[playerIdx];
    player.position = s.finishedPlayers.length + 1;
    s.finishedPlayers.push(player.id);

    const finishedSet = new Set(s.finishedPlayers);
    const team = playerTeam(this.groups, player.id);

    if (this.rules.winCondition === 'first_empty') {
      // Any teammate empties hand → whole team wins
      s.gameOver = true;
      s.winners = team;
      return;
    }

    if (this.rules.winCondition === 'last_standing') {
      // Team wins only when ALL members finished
      if (!isTeamFinished(this.groups, player.id, finishedSet)) return;
      const remaining = s.players.filter(p => p.hand.length > 0);
      if (remaining.length <= 1) {
        if (remaining.length === 1) {
          remaining[0].position = s.players.length;
          s.finishedPlayers.push(remaining[0].id);
        }
        s.gameOver = true;
        s.winners = [...s.finishedPlayers];
      }
      return;
    }

    if (this.rules.winCondition === 'weighted_score') {
      const weights = this.rules.cardWeights;
      const getWeight = (c: Card) => weights[c.rank] ?? weights['default'] ?? 1;
      const handWeight = (id: string) => {
        const p = s.players.find(pl => pl.id === id);
        return p ? p.hand.reduce((sum, c) => sum + getWeight(c), 0) : 0;
      };
      s.gameOver = true;
      // Lower combined hand weight = better rank; negate so resolveWinnersByScore picks lowest
      s.winners = resolveWinnersByScore(this.groups, id => -handWeight(id));
    }
  }

  /**
   * Remove a player entirely (AFK forfeit) — splices them out of the
   * rotation and out of their team, so `last_standing`'s "every teammate
   * finished" check never ends up waiting forever on someone who's gone.
   * Resolves the new currentTurn (and pendingPickup target) by player ID
   * rather than shifting indices by hand — turnDirection can run either
   * way, so re-deriving the correct wrap-around index inline would just
   * duplicate dirOffset()'s own math and risk getting it wrong for one
   * direction. Only the current player can ever be AFK'd (see
   * afk-timers.ts), so any pending pickup they owed lapses with them.
   */
  removePlayer(playerId: string): void {
    const s = this.state;
    const idx = s.players.findIndex(p => p.id === playerId);
    if (idx === -1) return;

    const wasCurrent = idx === s.currentTurn;
    const nextId = s.players[wasCurrent ? this.nextActiveIndex(s.currentTurn) : s.currentTurn].id;

    s.players.splice(idx, 1);
    for (const team of this.groups) {
      const ti = team.indexOf(playerId);
      if (ti !== -1) team.splice(ti, 1);
    }
    if (s.players.length === 0) return;

    s.currentTurn = s.players.findIndex(p => p.id === nextId);
    if (wasCurrent) s.pendingPickup = null;
  }

  loadState(state: ChkobeGameState): void { this.state = state; }
}
