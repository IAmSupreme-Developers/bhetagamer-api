/**
 * The client's whole view of a Chkobe match, as a pure reducer (no sockets, no React, no clock, no randomness).
 *
 * The server stays the authority and owns everything hidden (the deck, the other players' hands, what a draw gives).
 * This file only decides what to DRAW and which clicks to forward, using @beta-gamer/chkobe for every rule question:
 *   - `confirmed` / `confirmedHand` are what the server last told us. `shown` / `shownHand` are what is on screen.
 *     They differ only while one of our own plays is in flight (the optimistic play from the shared rules).
 *   - A server message always wins. An error, a timeout or a lost connection rolls the screen back to `confirmed`.
 *   - Drawing is never predicted: nobody but the server knows which card comes next.
 */
import {
  CHKOBE_RULES, RULES_VERSION, applyPlay, drawPlan, isChkobeTable, legalPlays, mustDeclareCheck,
} from '@beta-gamer/chkobe';
import type { Card, ChkobeRules, ChkobeTable, Suit } from '@beta-gamer/chkobe';

export interface SeatPlayer {
  id: string;
  username: string;
  elo?: number;
}

export type Phase = 'connecting' | 'waiting' | 'playing' | 'over' | 'closed';
export type WaitingKind = 'queue' | 'host' | 'join' | 'hosted' | 'left';
export type JoinProblem = 'not_found' | 'full' | 'started' | 'wrong_game';

export interface Outcome {
  /** Everyone who won (a whole team can win). Empty when nobody did. */
  winnerIds: string[];
  /** Normalised reason: victory, afk_timeout, disconnect, resignation (or the server's own text). */
  reason: string;
}

/** One line of the "what just happened" list under the table. */
export type FeedItem =
  | { id: number; kind: 'played'; playerId: string; card: Card | null }
  | { id: number; kind: 'drew'; playerId: string; count: number; pickup: boolean }
  | { id: number; kind: 'check'; playerId: string }
  | { id: number; kind: 'penalty'; playerId: string }
  | { id: number; kind: 'forfeit'; playerId: string };

export type PendingAction =
  /** `optimistic` is false when we could not predict the play (the server decides alone). */
  | { kind: 'play'; cardId: string; optimistic: boolean; missedCheck: boolean }
  | { kind: 'draw' };

export interface ClientState {
  role: 'player' | 'spectator';
  playerId: string;
  phase: Phase;
  connected: boolean;
  /** game:reconnect was sent and not answered yet. */
  resuming: boolean;
  /** `needed` is how many players a private or hosted room waits for before the game starts. */
  waiting: { kind: WaitingKind; roomCode?: string; joinProblem?: JoinProblem; playerCount?: number; needed: number } | null;
  /** Room code from the token (private sessions), kept so a resumed waiting room can show it again. */
  roomCode: string | null;
  roomId: string | null;
  /** Names for every player the server has told us about. */
  players: SeatPlayer[];
  rules: ChkobeRules;
  confirmed: ChkobeTable | null;
  shown: ChkobeTable | null;
  confirmedHand: Card[];
  shownHand: Card[];
  pending: PendingAction | null;
  /** The "Check!" button, pressed before playing the second-to-last card. */
  wantsCheck: boolean;
  /** We played our second-to-last card without calling check, so the next play costs a penalty card. */
  owesPenalty: boolean;
  lastPlay: { playerId: string; card: Card } | null;
  feed: FeedItem[];
  feedSeq: number;
  outcome: Outcome | null;
  afk: { playerId: string; deadline: number } | null;
  offlinePlayers: string[];
  spectators: number;
  /** False when the server's rules major is newer than this package: no local prediction, the server decides. */
  prediction: boolean;
  versions: 'same' | 'server_newer' | 'client_newer' | 'unknown';
  notice: string | null;
  fatal: { code: string; message: string } | null;
}

export function initialClientState(init: { playerId: string; role: 'player' | 'spectator'; roomCode?: string | null }): ClientState {
  return {
    role: init.role,
    playerId: init.playerId,
    phase: 'connecting',
    connected: false,
    resuming: false,
    waiting: null,
    roomCode: init.roomCode ?? null,
    roomId: null,
    players: [],
    rules: CHKOBE_RULES,
    confirmed: null,
    shown: null,
    confirmedHand: [],
    shownHand: [],
    pending: null,
    wantsCheck: false,
    owesPenalty: false,
    lastPlay: null,
    feed: [],
    feedSeq: 0,
    outcome: null,
    afk: null,
    offlinePlayers: [],
    spectators: 0,
    prediction: true,
    versions: 'unknown',
    notice: null,
    fatal: null,
  };
}

// ── Server payloads (only the fields the client reads) ───────────────────────────────────────────

export interface StartedPayload {
  roomId: string;
  players: SeatPlayer[];
  hand: unknown;
  publicState: unknown;
  rules?: unknown;
  rulesVersion?: string;
}
export interface ResumedPayload {
  roomId: string;
  players?: SeatPlayer[];
  hand?: unknown;
  publicState?: unknown;
  rules?: unknown;
  rulesVersion?: string;
  afkWarning?: { playerId: string; expiresAt: number; secondsRemaining?: number } | null;
}
export interface SpectateJoinedPayload {
  roomId: string;
  players: SeatPlayer[];
  publicState: unknown;
  rules?: unknown;
  spectatorCount?: number;
}
export interface GameOverPayload {
  winner?: string | null;
  winners?: string[];
  reason?: string;
}
export interface AfkWarningPayload {
  playerId: string;
  secondsRemaining: number;
  expiresAt: number;
}

export type Action =
  | { type: 'connected' }
  | { type: 'disconnected' }
  | { type: 'connect_error'; code?: string; message: string }
  | { type: 'waiting'; kind: WaitingKind; roomCode?: string }
  | { type: 'room_created'; roomId: string; roomCode: string }
  | { type: 'room_players'; count: number }
  | { type: 'started'; payload: StartedPayload }
  | { type: 'resumed'; payload: ResumedPayload }
  | { type: 'resume_failed' }
  | { type: 'spectating'; payload: SpectateJoinedPayload }
  | { type: 'play_request'; cardId: string; declaredSuit?: Suit }
  | { type: 'draw_request' }
  | { type: 'play_timeout' }
  | { type: 'move'; playerId: string; cardId: string; publicState: unknown }
  | { type: 'drew'; playerId: string; count: number; publicState: unknown }
  | { type: 'hand'; hand: unknown }
  | { type: 'check_declared'; playerId: string }
  | { type: 'check_penalty'; playerId: string }
  | { type: 'forfeited'; playerId: string; publicState: unknown }
  | { type: 'toggle_check' }
  | { type: 'game_over'; payload: GameOverPayload }
  | { type: 'afk_warning'; payload: AfkWarningPayload; at: number }
  | { type: 'peer_offline'; playerId: string }
  | { type: 'peer_online'; playerId: string }
  | { type: 'spectator_count'; count: number }
  | { type: 'server_error'; message: string; code?: string }
  | { type: 'notice'; message: string | null };

// ── Parsing what the network sends ───────────────────────────────────────────────────────────────

const isCard = (c: unknown): c is Card =>
  typeof c === 'object' && c !== null
  && typeof (c as Card).id === 'string' && typeof (c as Card).rank === 'string'
  && typeof (c as Card).suit === 'string' && typeof (c as Card).isJoker === 'boolean';

/** A hand from the network, or null when it is not a list of cards. */
export function parseHand(raw: unknown): Card[] | null {
  if (!Array.isArray(raw) || !raw.every(isCard)) return null;
  return raw.map((c) => ({ id: c.id, rank: c.rank, suit: c.suit, isJoker: c.isJoker }));
}

/** The public table from the network. Hands are not part of a table, so any `hand` on a player is dropped. */
export function parseTable(raw: unknown): ChkobeTable | null {
  if (!isChkobeTable(raw)) return null;
  return {
    discardPile: raw.discardPile.slice(),
    deckCount: raw.deckCount,
    currentTurn: raw.currentTurn,
    activeSuit: raw.activeSuit ?? null,
    pendingPickup: raw.pendingPickup ? { total: raw.pendingPickup.total, targetPlayerIndex: raw.pendingPickup.targetPlayerIndex } : null,
    finishedPlayers: raw.finishedPlayers.slice(),
    gameOver: raw.gameOver,
    winners: raw.winners.slice(),
    players: raw.players.map((p) => ({
      id: p.id, handCount: p.handCount, declaredCheck: p.declaredCheck,
      ...(typeof p.position === 'number' ? { position: p.position } : {}),
    })),
  };
}

/** The rules the server says it is using, or the shipped ones when the payload does not look like rules. */
export function parseRules(raw: unknown): ChkobeRules {
  const r = raw as Partial<ChkobeRules> | null;
  if (r && typeof r === 'object' && r.matchRules && r.specialCards && r.suitRules && typeof r.checkRequired === 'boolean') {
    return raw as ChkobeRules;
  }
  return CHKOBE_RULES;
}

function parsePlayers(raw: unknown, fallback: SeatPlayer[] = []): SeatPlayer[] {
  if (!Array.isArray(raw)) return fallback;
  return raw
    .filter((p): p is Record<string, unknown> => typeof p === 'object' && p !== null && typeof (p as { id?: unknown }).id === 'string')
    .map((p) => ({ id: p.id as string, username: typeof p.username === 'string' && p.username ? p.username : 'Player', ...(typeof p.elo === 'number' ? { elo: p.elo } : {}) }));
}

export function compareRules(server: unknown, client: string = RULES_VERSION): ClientState['versions'] {
  const major = (v: unknown): number | null => {
    if (typeof v !== 'string') return null;
    const m = /^(\d+)\./.exec(v.trim());
    return m ? Number(m[1]) : null;
  };
  const s = major(server);
  const c = major(client);
  if (s === null || c === null) return 'unknown';
  if (s > c) return 'server_newer';
  if (s < c) return 'client_newer';
  return 'same';
}

// ── Cards as words and symbols ───────────────────────────────────────────────────────────────────

/** Seats in a private room: the server fills a private room to the default match config (2 groups of up to 2). */
const PRIVATE_ROOM_SEATS = 4;

export const SUITS: readonly Suit[] = ['hearts', 'diamonds', 'spades', 'clubs'];
const SUIT_SYMBOL: Record<string, string> = { hearts: '♥', diamonds: '♦', spades: '♠', clubs: '♣' };
export const suitSymbol = (suit: string): string => SUIT_SYMBOL[suit] ?? '';
export const isRed = (card: Card): boolean => card.suit === 'hearts' || card.suit === 'diamonds' || card.suit === 'red';

const RANK_WORD: Record<string, string> = { J: 'jack', Q: 'queen', K: 'king', A: 'ace' };

/** "7 of hearts", "ace of spades", "red joker": for screen readers and messages. */
export function cardName(card: Card): string {
  if (card.isJoker) return `${card.suit} joker`;
  return `${RANK_WORD[card.rank] ?? card.rank} of ${card.suit}`;
}

/** "7♥", "A♠", "Joker": the short form for the feed. */
export function cardShort(card: Card): string {
  return card.isJoker ? 'Joker' : `${card.rank}${suitSymbol(card.suit)}`;
}

// ── Reading the state ────────────────────────────────────────────────────────────────────────────

export function mySeat(table: ChkobeTable | null, playerId: string): number {
  return table ? table.players.findIndex((p) => p.id === playerId) : -1;
}

export function turnPlayerId(table: ChkobeTable | null): string | undefined {
  return table?.players[table.currentTurn]?.id;
}

/** My turn, going by what the server last confirmed. */
export function isMyTurn(state: ClientState): boolean {
  if (state.role !== 'player' || state.phase !== 'playing' || !state.confirmed || state.confirmed.gameOver) return false;
  return turnPlayerId(state.confirmed) === state.playerId;
}

/** Cards in my hand that may be clicked right now. With no local prediction, every card (the server decides). */
export function playableCardIds(state: ClientState): string[] {
  if (!isMyTurn(state) || state.pending || !state.connected || !state.confirmed) return [];
  if (!state.prediction) return state.confirmedHand.map((c) => c.id);
  return legalPlays(state.confirmed, state.confirmedHand, state.playerId, state.rules).map((c) => c.id);
}

/** A card that asks for a suit (a J): the page has to ask which one before the play is sent. */
export function needsSuit(state: ClientState, card: Card): boolean {
  return state.rules.specialCards[card.rank]?.action === 'change_suit';
}

export function canDraw(state: ClientState): boolean {
  return isMyTurn(state) && state.pending === null && state.connected;
}

/** What the draw button should say: picking up a pending pickup, or an ordinary draw. */
export function drawLabel(state: ClientState): string {
  if (!state.confirmed) return 'Draw';
  const plan = drawPlan(state.confirmed, state.playerId, state.rules);
  if (!plan.ok) return 'Draw';
  if (plan.kind === 'pickup') return `Pick up ${plan.count}`;
  return plan.count === 1 ? 'Draw a card' : `Draw ${plan.count} cards`;
}

/** Whether the "Check!" button applies: playing a card from here would leave one card. */
export function checkApplies(state: ClientState): boolean {
  return isMyTurn(state) && state.confirmed !== null && mustDeclareCheck(state.confirmed, state.playerId, state.rules);
}

export function nameOf(state: ClientState, playerId: string | null | undefined): string {
  if (!playerId) return '';
  return state.players.find((p) => p.id === playerId)?.username ?? 'Player';
}

/** Players in table order starting with the one after me (clockwise), without me. For a spectator: everyone, in seat order. */
export function opponentsInOrder(state: ClientState): string[] {
  const t = state.shown;
  if (!t) return [];
  const me = mySeat(t, state.playerId);
  if (me === -1) return t.players.map((p) => p.id);
  const n = t.players.length;
  const out: string[] = [];
  for (let i = 1; i < n; i++) out.push(t.players[(me + i) % n]!.id);
  return out;
}

// ── Moving ───────────────────────────────────────────────────────────────────────────────────────

const REJECT_TEXT: Record<string, string> = {
  not_your_turn: 'Wait for your turn.',
  invalid_card: 'That card cannot be played now.',
  no_cards: 'You have no cards left to play.',
  game_over: 'The game is already over.',
  player_not_found: 'You are not in this game.',
};

export interface PlayPayload {
  cardId: string;
  declaredSuit?: Suit;
  declareCheck?: boolean;
}

/** An optimistic play: forward only what the shared rules accept, and draw it at once. */
export function attemptPlay(state: ClientState, cardId: string, declaredSuit?: Suit): { state: ClientState; send: PlayPayload | null } {
  const refuse = (notice: string | null): { state: ClientState; send: null } => ({ state: notice ? { ...state, notice } : state, send: null });
  if (state.phase !== 'playing' || state.role !== 'player' || !state.confirmed) return refuse(null);
  if (state.pending) return refuse(null); // one thing in flight at a time
  if (!state.connected) return refuse('You are offline. Reconnecting…');
  if (!isMyTurn(state)) return refuse('Wait for your turn.');
  const card = state.confirmedHand.find((c) => c.id === cardId);
  if (!card) return refuse('That card is not in your hand.');
  if (needsSuit(state, card) && !declaredSuit) return refuse('Choose a suit for the J first.');

  const callCheck = checkApplies(state);
  const declareCheck = callCheck && state.wantsCheck;
  const missedCheck = callCheck && !declareCheck;
  const payload: PlayPayload = { cardId, ...(declaredSuit ? { declaredSuit } : {}), ...(declareCheck ? { declareCheck: true } : {}) };

  if (state.prediction) {
    const result = applyPlay(state.confirmed, { playerId: state.playerId, card, declaredSuit }, state.rules);
    if (result.ok) {
      return {
        state: {
          ...state,
          notice: null,
          shown: result.table,
          shownHand: state.confirmedHand.filter((c) => c.id !== cardId),
          lastPlay: { playerId: state.playerId, card },
          wantsCheck: false,
          pending: { kind: 'play', cardId, optimistic: true, missedCheck },
        },
        send: payload,
      };
    }
    // 'hands_required' only means this win condition cannot be settled here: forward it and let the server decide.
    if (result.reason !== 'hands_required') return refuse(REJECT_TEXT[result.reason] ?? 'That move is not allowed.');
  }
  return { state: { ...state, notice: null, wantsCheck: false, pending: { kind: 'play', cardId, optimistic: false, missedCheck } }, send: payload };
}

/** Taking a card (or the pickup). Never predicted: the server alone knows what comes off the deck. */
export function attemptDraw(state: ClientState): { state: ClientState; send: boolean } {
  if (state.phase !== 'playing' || state.role !== 'player' || !state.confirmed) return { state, send: false };
  if (state.pending) return { state, send: false };
  if (!state.connected) return { state: { ...state, notice: 'You are offline. Reconnecting…' }, send: false };
  if (!isMyTurn(state)) return { state: { ...state, notice: 'Wait for your turn.' }, send: false };
  return { state: { ...state, notice: null, wantsCheck: false, pending: { kind: 'draw' } }, send: true };
}

function rollback(state: ClientState, notice: string | null): ClientState {
  return {
    ...state,
    shown: state.confirmed,
    shownHand: state.confirmedHand.slice(),
    lastPlay: state.lastPlay,
    pending: null,
    notice: notice ?? state.notice,
  };
}

/** AFK deadline from the server's absolute time, unless this device's clock is clearly off. */
export function afkDeadline(p: AfkWarningPayload, at: number): number {
  const relative = at + Math.max(0, p.secondsRemaining) * 1000;
  return Number.isFinite(p.expiresAt) && Math.abs(p.expiresAt - relative) <= 5000 ? p.expiresAt : relative;
}

const FEED_LENGTH = 5;

/** Omit that keeps each member of a union separate (the plain Omit would collapse the union to its shared keys). */
type WithoutId<T> = T extends { id: number } ? Omit<T, 'id'> : never;

function pushFeed(state: ClientState, item: WithoutId<FeedItem>): Pick<ClientState, 'feed' | 'feedSeq'> {
  const id = state.feedSeq + 1;
  return { feed: [...state.feed, { ...item, id } as FeedItem].slice(-FEED_LENGTH), feedSeq: id };
}

const JOIN_PROBLEMS: Record<string, JoinProblem> = {
  ROOM_NOT_FOUND: 'not_found',
  ROOM_FULL: 'full',
  ROOM_STARTED: 'started',
  WRONG_GAME: 'wrong_game',
};

const FATAL_CODES = new Set(['PLAYER_NOT_IN_SESSION']);

/** Adopt a table the server sent. Our own play or draw coming back is what ends "in flight". */
function adopt(state: ClientState, table: ChkobeTable, settles: 'play' | 'draw' | null): ClientState {
  const settled = settles !== null && state.pending?.kind === settles;
  const keepPending = state.pending !== null && !settled;
  return {
    ...state,
    confirmed: table,
    shown: table,
    // A message we did not expect while a play is in flight: the screen follows the server, not our guess.
    shownHand: keepPending && state.pending?.kind === 'play' ? state.confirmedHand.slice() : state.shownHand,
    pending: settled ? null : state.pending,
    afk: null, // every play and draw restarts the server's timer, and the server sends no "cleared" event for this game
    notice: settled ? null : state.notice,
  };
}

// ── Reducer ──────────────────────────────────────────────────────────────────────────────────────

export function reduce(state: ClientState, action: Action): ClientState {
  switch (action.type) {
    case 'connected':
      return { ...state, connected: true, resuming: state.role === 'player' };

    case 'disconnected':
      // Anything sent while down is refused by the server (the seat is not restored yet), so drop it.
      return state.pending ? rollback({ ...state, connected: false }, null) : { ...state, connected: false };

    case 'connect_error': {
      if (action.code === 'TOKEN_EXPIRED') {
        return { ...state, phase: 'closed', connected: false, fatal: { code: 'TOKEN_EXPIRED', message: 'This link has expired. Go back to the app and open the game again to get a fresh one.' } };
      }
      if (action.code === 'TOKEN_INVALID') {
        return { ...state, phase: 'closed', connected: false, fatal: { code: 'TOKEN_INVALID', message: 'This link is not valid.' } };
      }
      if (/unauthorized/i.test(action.message)) {
        return { ...state, phase: 'closed', connected: false, fatal: { code: 'UNAUTHORIZED', message: 'This link is not valid for this game.' } };
      }
      return { ...state, connected: false }; // network trouble: socket.io keeps retrying by itself
    }

    case 'waiting':
      return {
        ...state, phase: 'waiting', resuming: false, notice: null,
        waiting: { kind: action.kind, roomCode: action.roomCode ?? state.roomCode ?? undefined, needed: PRIVATE_ROOM_SEATS, ...(action.kind === 'host' ? { playerCount: 1 } : {}) },
      };

    case 'room_created':
      return { ...state, roomId: action.roomId, roomCode: action.roomCode, phase: 'waiting', waiting: { kind: 'host', roomCode: action.roomCode, playerCount: 1, needed: PRIVATE_ROOM_SEATS } };

    case 'room_players':
      return state.waiting && (state.waiting.kind === 'host' || state.waiting.kind === 'join')
        ? { ...state, waiting: { ...state.waiting, playerCount: action.count } }
        : state;

    case 'started': {
      const p = action.payload;
      const table = parseTable(p.publicState);
      if (!table) return { ...state, phase: 'closed', fatal: { code: 'BAD_STATE', message: 'The server sent a game this page cannot read.' } };
      const hand = parseHand(p.hand) ?? [];
      const versions = compareRules(p.rulesVersion);
      return {
        ...state,
        phase: 'playing', resuming: false, waiting: null,
        roomId: p.roomId,
        players: parsePlayers(p.players, state.players),
        rules: parseRules(p.rules),
        confirmed: table, shown: table,
        confirmedHand: hand, shownHand: hand.slice(),
        pending: null, wantsCheck: false, owesPenalty: false, lastPlay: null, feed: [], feedSeq: 0,
        outcome: null, afk: null, offlinePlayers: [],
        versions, prediction: versions !== 'server_newer',
        notice: null, fatal: null,
      };
    }

    case 'resumed': {
      const p = action.payload;
      const table = parseTable(p.publicState);
      const base: ClientState = { ...state, resuming: false, roomId: p.roomId, players: parsePlayers(p.players, state.players), offlinePlayers: [] };
      if (!table) {
        // A room that has not started yet (a host who reloaded the page): back to waiting for the others.
        return { ...base, phase: 'waiting', waiting: { kind: 'host', roomCode: state.roomCode ?? undefined, needed: PRIVATE_ROOM_SEATS } };
      }
      const hand = parseHand(p.hand) ?? [];
      const versions = compareRules(p.rulesVersion);
      return {
        ...base,
        phase: 'playing', waiting: null,
        rules: parseRules(p.rules),
        confirmed: table, shown: table,
        confirmedHand: hand, shownHand: hand.slice(),
        pending: null, wantsCheck: false, lastPlay: null,
        versions, prediction: versions !== 'server_newer',
        // The reconnect payload only carries the absolute deadline (no seconds-remaining to cross-check a skewed clock).
        afk: p.afkWarning && Number.isFinite(p.afkWarning.expiresAt) ? { playerId: p.afkWarning.playerId, deadline: p.afkWarning.expiresAt } : null,
        notice: null,
      };
    }

    case 'resume_failed':
      // We were in a match and the server no longer has it: it ended while we were away.
      if (state.phase === 'playing') {
        return { ...state, resuming: false, phase: 'closed', pending: null, shown: state.confirmed, shownHand: state.confirmedHand.slice(), fatal: { code: 'MATCH_OVER', message: 'This match is no longer available. It may have ended while you were away.' } };
      }
      return { ...state, resuming: false };

    case 'spectating': {
      const p = action.payload;
      const table = parseTable(p.publicState);
      if (!table) return { ...state, phase: 'closed', fatal: { code: 'BAD_STATE', message: 'The server sent a game this page cannot read.' } };
      return {
        ...state,
        phase: 'playing', waiting: null,
        roomId: p.roomId,
        players: parsePlayers(p.players, state.players),
        rules: parseRules(p.rules),
        confirmed: table, shown: table, confirmedHand: [], shownHand: [],
        spectators: p.spectatorCount ?? state.spectators,
        outcome: null, notice: null,
      };
    }

    case 'play_request':
      return attemptPlay(state, action.cardId, action.declaredSuit).state;

    case 'draw_request':
      return attemptDraw(state).state;

    case 'play_timeout':
      return state.pending ? rollback(state, 'The server did not answer. Check your connection and try again.') : state;

    case 'move': {
      const table = parseTable(action.publicState);
      if (!table) return state;
      const mine = action.playerId === state.playerId;
      const top = table.discardPile[table.discardPile.length - 1];
      const card = top && top.id === action.cardId ? top : null;
      const owes = mine && state.pending?.kind === 'play' && state.pending.missedCheck ? true : state.owesPenalty;
      const next = adopt(state, table, mine ? 'play' : null);
      return {
        ...next,
        owesPenalty: owes,
        lastPlay: card ? { playerId: action.playerId, card } : state.lastPlay,
        ...pushFeed(next, { kind: 'played', playerId: action.playerId, card }),
      };
    }

    case 'drew': {
      const table = parseTable(action.publicState);
      if (!table) return state;
      const mine = action.playerId === state.playerId;
      const before = state.confirmed;
      const pickup = !!before?.pendingPickup && before.players[before.pendingPickup.targetPlayerIndex]?.id === action.playerId;
      const next = adopt(state, table, mine ? 'draw' : null);
      return { ...next, ...pushFeed(next, { kind: 'drew', playerId: action.playerId, count: action.count, pickup }) };
    }

    case 'hand': {
      const hand = parseHand(action.hand);
      if (!hand) return state;
      const inFlight = state.pending?.kind === 'play' && state.pending.optimistic ? state.pending.cardId : null;
      return { ...state, confirmedHand: hand, shownHand: inFlight ? hand.filter((c) => c.id !== inFlight) : hand.slice() };
    }

    case 'check_declared':
      return { ...state, ...pushFeed(state, { kind: 'check', playerId: action.playerId }) };

    case 'check_penalty':
      return { ...state, owesPenalty: action.playerId === state.playerId ? false : state.owesPenalty, ...pushFeed(state, { kind: 'penalty', playerId: action.playerId }) };

    case 'forfeited': {
      const table = parseTable(action.publicState);
      const withFeed = { ...state, offlinePlayers: state.offlinePlayers.filter((id) => id !== action.playerId), ...pushFeed(state, { kind: 'forfeit', playerId: action.playerId }) };
      return table ? adopt(withFeed, table, null) : withFeed;
    }

    case 'toggle_check':
      return checkApplies(state) && !state.pending ? { ...state, wantsCheck: !state.wantsCheck } : state;

    case 'game_over': {
      const p = action.payload;
      const winnerIds = Array.isArray(p.winners) && p.winners.length > 0 ? p.winners.filter((w): w is string => typeof w === 'string')
        : typeof p.winner === 'string' ? [p.winner] : [];
      return {
        ...state,
        phase: 'over', pending: null, afk: null,
        shown: state.confirmed, shownHand: state.confirmedHand.slice(),
        outcome: { winnerIds, reason: typeof p.reason === 'string' && p.reason ? p.reason : 'unknown' },
      };
    }

    case 'afk_warning':
      return { ...state, afk: { playerId: action.payload.playerId, deadline: afkDeadline(action.payload, action.at) } };

    case 'peer_offline':
      return state.offlinePlayers.includes(action.playerId) ? state : { ...state, offlinePlayers: [...state.offlinePlayers, action.playerId] };

    case 'peer_online':
      return { ...state, offlinePlayers: state.offlinePlayers.filter((id) => id !== action.playerId) };

    case 'spectator_count':
      return { ...state, spectators: action.count };

    case 'server_error': {
      // The answer to our "are you in a match?" probe is an error on a fresh visit: not a problem to show.
      if (state.resuming) return state;
      if (state.waiting?.kind === 'join' && action.code && JOIN_PROBLEMS[action.code]) {
        return { ...state, waiting: { ...state.waiting, joinProblem: JOIN_PROBLEMS[action.code] } };
      }
      if (action.code && FATAL_CODES.has(action.code)) {
        return { ...state, phase: 'closed', fatal: { code: action.code, message: 'This link does not belong to your player.' } };
      }
      return state.pending ? rollback(state, action.message) : { ...state, notice: action.message };
    }

    case 'notice':
      return { ...state, notice: action.message };
  }
}

// ── Read-side helpers for the UI ─────────────────────────────────────────────────────────────────

export type Verdict = 'win' | 'lose' | 'ended';

export function verdictFor(state: ClientState): Verdict | null {
  const o = state.outcome;
  if (!o) return null;
  if (state.role === 'spectator' || o.winnerIds.length === 0) return 'ended';
  return o.winnerIds.includes(state.playerId) ? 'win' : 'lose';
}

function joinNames(state: ClientState, ids: string[]): string {
  const names = ids.map((id) => nameOf(state, id) || 'Player');
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** One plain sentence for why the game ended, from this viewer's side. */
export function reasonText(state: ClientState): string {
  const o = state.outcome;
  if (!o) return '';
  const v = verdictFor(state);
  const winners = joinNames(state, o.winnerIds);
  switch (o.reason) {
    case 'victory':
      if (v === 'win') return o.winnerIds.length > 1 ? 'Your team played its last card.' : 'You played your last card.';
      if (v === 'lose') return `${winners} played their last card.`;
      return `${winners} played their last card.`;
    case 'afk_timeout':
      if (v === 'win') return 'Your opponent ran out of time.';
      if (v === 'lose') return 'You ran out of time.';
      return 'A player ran out of time.';
    case 'disconnect':
      if (v === 'win') return 'Your opponent left the game.';
      if (v === 'lose') return 'You were disconnected for too long.';
      return 'A player disconnected.';
    case 'resignation':
      if (v === 'win') return 'Your opponent resigned.';
      if (v === 'lose') return 'You resigned.';
      return 'A player resigned.';
    default:
      return 'The game has ended.';
  }
}

/** The "what just happened" line for one feed entry, from this viewer's side. */
export function feedText(state: ClientState, item: FeedItem): string {
  const who = item.playerId === state.playerId ? 'You' : nameOf(state, item.playerId) || 'A player';
  switch (item.kind) {
    case 'played': return item.card ? `${who} played ${cardShort(item.card)}` : `${who} played a card`;
    case 'drew': return item.pickup ? `${who} picked up ${item.count}` : `${who} drew ${item.count === 1 ? 'a card' : `${item.count} cards`}`;
    case 'check': return `${who} called Check!`;
    case 'penalty': return `${who} drew a penalty card`;
    case 'forfeit': return `${who} ran out of time and left`;
  }
}
