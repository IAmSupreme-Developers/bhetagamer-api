/**
 * The client's whole view of a Ludo match, as a pure reducer (no sockets, no React, no clock, no randomness).
 *
 * The server stays the authority and rolls the dice. This file decides what to DRAW and which clicks to forward,
 * using @beta-gamer/ludo, the same rules the server runs:
 *
 *   - `confirmed` is the state the server last sent; `shown` is what is on screen. They differ only while one of
 *     our own moves is in flight (the optimistic move). An error, a timeout or a disconnect snaps `shown` back.
 *   - A click is checked with the package first. An illegal one is never sent (the player is told why).
 *   - Every server `ludo:rolled` / `ludo:moved` is replayed through the package from the previous state and the
 *     result compared with what the server sent. `agreement` counts matches and mismatches: if the client's
 *     rules ever disagree with the server's, it shows up here instead of as a silent bug.
 *   - If the server announces a newer major rules version than this package, local checks are switched off and
 *     the page only forwards clicks.
 */
import { LUDO_RULES, RULES_VERSION, applyMove, applyRoll, fromWire, legalTokenMoves, resolveRules, toWire } from '@beta-gamer/ludo';
import type { LudoColor, LudoRules, LudoState, LudoWireState } from '@beta-gamer/ludo';

export interface SeatPlayer {
  id: string;
  username: string;
  elo?: number;
}

export type Phase = 'connecting' | 'waiting' | 'playing' | 'over' | 'closed';
export type WaitingKind = 'queue' | 'host' | 'join' | 'hosted' | 'left';
export type JoinProblem = 'not_found' | 'full' | 'started' | 'wrong_game';

export interface Outcome {
  /** First finisher, or null when the game ended with nobody ranked. */
  winnerId: string | null;
  /** Finishing order. */
  winners: string[];
  reason: string;
}

export type Pending = { kind: 'roll' } | { kind: 'move'; tokenId: string; predicted: LudoWireState };

export interface Agreement {
  agreed: number;
  disagreed: number;
  /** Plain-text description of the most recent mismatch, for the debug panel. */
  last: string | null;
}

/** How long a player has to act, per action: what the SERVER enforces (already clamped), sent with game:started. */
export interface TurnLimits {
  rollMs: number;
  rollWarnMs: number;
  moveMs: number;
  moveWarnMs: number;
  /** The tenant asked for something outside the server's bounds and it was cut to fit. */
  clamped: boolean;
}

/**
 * The clock of whoever must act now. `deadline` is in THIS device's time: the server's deadline moved by the offset
 * between the two clocks, measured when the event arrived (server `serverNow` minus our own `at`). It still ignores
 * the one-way delay of that message, which is why the countdown shown is shortened by CLOCK_MARGIN_MS.
 */
export interface TurnClock {
  playerId: string;
  action: 'roll' | 'move';
  timeoutMs: number;
  warnMs: number;
  deadline: number;
}

/** What the page shows for a running clock. */
export interface Countdown {
  playerId: string;
  /** null when it comes from the server's warning event (an older server, no clock event). */
  action: 'roll' | 'move' | null;
  remainingMs: number;
  secondsLeft: number;
  /** Inside the warning window: the server would warn by now. */
  warning: boolean;
  /** Our countdown reached zero. The server decides what happens next; the page never removes anyone. */
  expired: boolean;
  /** 1 = full turn left, 0 = none; null without a clock. For a progress bar. */
  fraction: number | null;
  source: 'clock' | 'warning';
}

/** The countdown hits zero this long BEFORE the server's deadline, so a player never sees time left and is then removed. */
export const CLOCK_MARGIN_MS = 500;

export interface ClientState {
  role: 'player' | 'spectator';
  playerId: string;
  phase: Phase;
  connected: boolean;
  /** game:reconnect was sent and not answered yet. */
  resuming: boolean;
  waiting: { kind: WaitingKind; roomCode?: string; joinProblem?: JoinProblem } | null;
  roomCode: string | null;
  roomId: string | null;
  color: LudoColor | null;
  players: SeatPlayer[];
  /** The package's view of the rules in force (built from the server's `rules` payload). */
  rules: LudoRules;
  confirmed: LudoWireState | null;
  shown: LudoWireState | null;
  pending: Pending | null;
  /** The server's animation step: roll_prompt, roll_animation, choose_pawn, pawn_animate. Informational. */
  step: string | null;
  /** The last die rolled by anyone (state.dice is null again when nothing could move). */
  lastRoll: { playerId: string; dice: number; seq: number } | null;
  agreement: Agreement;
  outcome: Outcome | null;
  /** From the server's `ludo:afk_warning` event: the fallback when there is no clock. */
  afk: { playerId: string; deadline: number } | null;
  /** The limits the server enforces for this room, or null from a server that does not send them. */
  limits: TurnLimits | null;
  /** The running clock (see TurnClock), or null between turns and with a server that does not send it. */
  clock: TurnClock | null;
  offlinePlayers: string[];
  spectators: number;
  /** False when the server's rules major is newer than this package: no local checks, the server decides. */
  prediction: boolean;
  rulesRelation: 'same' | 'server_newer' | 'client_newer' | 'unknown';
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
    color: null,
    players: [],
    rules: LUDO_RULES,
    confirmed: null,
    shown: null,
    pending: null,
    step: null,
    lastRoll: null,
    agreement: { agreed: 0, disagreed: 0, last: null },
    outcome: null,
    afk: null,
    limits: null,
    clock: null,
    offlinePlayers: [],
    spectators: 0,
    prediction: true,
    rulesRelation: 'unknown',
    notice: null,
    fatal: null,
  };
}

// ── Actions ─────────────────────────────────────────────────────────────────────────────────────

export type Action =
  | { type: 'connected' }
  | { type: 'disconnected' }
  | { type: 'connect_error'; code?: string; message: string }
  | { type: 'waiting'; kind: WaitingKind; roomCode?: string }
  | { type: 'room_created'; roomId: string; roomCode: string }
  | { type: 'started'; payload: any; at?: number }
  | { type: 'resumed'; payload: any; at?: number }
  | { type: 'turn_clock'; payload: any; at: number }
  | { type: 'resume_failed' }
  | { type: 'spectating'; payload: any; at?: number }
  | { type: 'spectator_count'; count: number }
  | { type: 'roll_request' }
  | { type: 'move_request'; tokenId: string }
  | { type: 'rolled'; payload: any }
  | { type: 'moved'; payload: any }
  | { type: 'phase'; name: string }
  | { type: 'forfeited'; payload: any }
  | { type: 'pending_timeout' }
  | { type: 'game_over'; payload: any }
  | { type: 'afk_warning'; payload: any; at: number }
  | { type: 'peer_offline'; playerId: string }
  | { type: 'peer_online'; playerId: string }
  | { type: 'server_error'; message: string; code?: string }
  | { type: 'notice'; message: string | null };

// ── Helpers ─────────────────────────────────────────────────────────────────────────────────────

/** The package's own state for a wire state, or null if it is not a valid Ludo state. */
export function canonical(w: LudoWireState | null): LudoState | null {
  if (!w) return null;
  const r = fromWire(w);
  return r.ok ? r.state : null;
}

/** Key-order-insensitive deep equality for plain JSON. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b as object).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
}

/** `rulesVersion` from the server, compared by major version only. A server that sends none is "unknown" (predict). */
export function compareRules(serverVersion: unknown): ClientState['rulesRelation'] {
  if (typeof serverVersion !== 'string') return 'unknown';
  const major = (v: string) => parseInt(v.split('.')[0], 10);
  const s = major(serverVersion);
  const c = major(RULES_VERSION);
  if (!Number.isFinite(s) || !Number.isFinite(c)) return 'unknown';
  if (s > c) return 'server_newer';
  if (s < c) return 'client_newer';
  return 'same';
}

function rulesFrom(payload: unknown): LudoRules {
  return payload && typeof payload === 'object' ? resolveRules(payload as Partial<LudoRules>) : LUDO_RULES;
}

function seatPlayers(raw: unknown): SeatPlayer[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is Record<string, unknown> => typeof p === 'object' && p !== null && typeof (p as { id?: unknown }).id === 'string')
    .map((p) => {
      const seat: SeatPlayer = { id: p.id as string, username: typeof p.username === 'string' && p.username ? p.username : 'Player' };
      if (typeof p.elo === 'number') seat.elo = p.elo; // never an `undefined` key: the state stays plain JSON
      return seat;
    });
}

export function nameOf(state: ClientState, playerId: string | null | undefined): string {
  if (!playerId) return '';
  return state.players.find((p) => p.id === playerId)?.username ?? 'Player';
}

// ── Selectors (what the UI may do right now) ────────────────────────────────────────────────────

export function turnPlayerId(s: ClientState): string | null {
  const c = s.confirmed;
  return c ? (c.players[c.currentTurn]?.id ?? null) : null;
}

export function isMyTurn(s: ClientState): boolean {
  return s.role === 'player' && s.phase === 'playing' && !!s.confirmed && !s.confirmed.gameOver && turnPlayerId(s) === s.playerId;
}

/** Why a roll would be refused (the package's reason, or a UI reason), or null if it may be sent. */
export function rollBlocker(s: ClientState): string | null {
  if (s.role !== 'player' || s.phase !== 'playing' || !s.confirmed) return 'Not in a match.';
  if (s.pending) return 'Waiting for the server…';
  if (!s.prediction) return s.confirmed.gameOver ? 'The game is over.' : !isMyTurn(s) ? 'Not your turn.' : s.confirmed.rolled ? 'Move a token first.' : null;
  const canon = canonical(s.confirmed);
  if (!canon) return 'The game state is not valid.';
  const probe = applyRoll(canon, { playerId: s.playerId, dice: 1 }, s.rules);
  if (probe.ok) return null;
  switch (probe.reason) {
    case 'game_over': return 'The game is over.';
    case 'not_your_turn': return 'Not your turn.';
    case 'already_rolled': return 'Move a token first.';
    default: return 'You cannot roll now.';
  }
}
export const canRoll = (s: ClientState): boolean => rollBlocker(s) === null;

/** Tokens the player may move now: the package's answer (or the server's list when predictions are off). */
export function legalMoves(s: ClientState): string[] {
  const c = s.confirmed;
  if (!c || s.pending || !isMyTurn(s) || !c.rolled) return [];
  if (!s.prediction) return c.movableTokens.slice();
  const canon = canonical(c);
  return canon ? legalTokenMoves(canon, s.rules) : [];
}

/** Why moving this token would be refused, or null if it may be sent. */
export function moveBlocker(s: ClientState, tokenId: string): string | null {
  const c = s.confirmed;
  if (s.role !== 'player' || s.phase !== 'playing' || !c) return 'Not in a match.';
  if (s.pending) return 'Waiting for the server…';
  if (!isMyTurn(s)) return 'Not your turn.';
  if (!c.rolled) return 'Roll the die first.';
  if (legalMoves(s).indexOf(tokenId) === -1) return c.dice !== null ? `That token cannot move ${c.dice}.` : 'That token cannot move.';
  return null;
}

/** What the package says the state becomes if `tokenId` is moved now (the optimistic state), or null if illegal. */
export function predictMove(s: ClientState, tokenId: string): LudoWireState | null {
  const canon = canonical(s.confirmed);
  if (!canon || s.role !== 'player') return null;
  const r = applyMove(canon, { playerId: s.playerId, tokenId }, s.rules);
  return r.ok ? toWire(r.state, { events: r.events, rules: s.rules }) : null;
}

// ── Checking the server against the package ─────────────────────────────────────────────────────

type Check = { kind: 'roll'; playerId: string; dice: number } | { kind: 'move'; playerId: string; tokenId: string };

/** Replays one server action through the package from the previous confirmed state. */
function checkAgainstServer(prev: LudoWireState | null, check: Check, server: LudoWireState, rules: LudoRules, on: boolean): Agreement | null {
  if (!on || !prev) return null;
  const canon = canonical(prev);
  if (!canon) return null;
  const r = check.kind === 'roll'
    ? applyRoll(canon, { playerId: check.playerId, dice: check.dice }, rules)
    : applyMove(canon, { playerId: check.playerId, tokenId: check.tokenId }, rules);
  if (!r.ok) return { agreed: 0, disagreed: 1, last: `${check.kind}: the package rejects (${r.reason}) what the server accepted` };
  const mine = toWire(r.state, { events: r.events, rules });
  if (sameJson(mine, server)) return { agreed: 1, disagreed: 0, last: null };
  return { agreed: 0, disagreed: 1, last: `${check.kind}: the package's result differs from the server's state` };
}

function addAgreement(a: Agreement, d: Agreement | null): Agreement {
  if (!d) return a;
  return { agreed: a.agreed + d.agreed, disagreed: a.disagreed + d.disagreed, last: d.last ?? a.last };
}

/** Does the server's movableTokens equal what the package derives from the same state? */
function checkSnapshot(w: LudoWireState, rules: LudoRules, on: boolean): Agreement | null {
  if (!on) return null;
  const canon = canonical(w);
  if (!canon) return { agreed: 0, disagreed: 1, last: 'the server sent a state the package does not accept' };
  return sameJson(legalTokenMoves(canon, rules), w.movableTokens)
    ? { agreed: 1, disagreed: 0, last: null }
    : { agreed: 0, disagreed: 1, last: 'legal moves differ between the package and the server' };
}

// ── Reducer ─────────────────────────────────────────────────────────────────────────────────────

function rollback(state: ClientState, message: string | null): ClientState {
  return { ...state, pending: null, shown: state.confirmed, notice: message ?? state.notice };
}

const JOIN_PROBLEMS: Record<string, JoinProblem> = {
  ROOM_NOT_FOUND: 'not_found',
  ROOM_FULL: 'full',
  ROOM_STARTED: 'started',
  WRONG_GAME: 'wrong_game',
};
const FATAL_CODES = new Set(['PLAYER_NOT_IN_SESSION']);

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseLimits(raw: any): TurnLimits | null {
  if (!raw || typeof raw !== 'object') return null;
  if (![raw.rollMs, raw.rollWarnMs, raw.moveMs, raw.moveWarnMs].every((n) => isNum(n) && n > 0)) return null;
  return { rollMs: raw.rollMs, rollWarnMs: raw.rollWarnMs, moveMs: raw.moveMs, moveWarnMs: raw.moveWarnMs, clamped: raw.clamped === true };
}

/** A clock event or payload field -> the clock in this device's time. `at` is when it reached us. Null if unusable. */
function parseClock(raw: any, serverNow: unknown, at: unknown): TurnClock | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.playerId !== 'string' || (raw.action !== 'roll' && raw.action !== 'move')) return null;
  if (!isNum(raw.deadline) || !isNum(raw.timeoutMs) || !isNum(raw.warnMs) || !isNum(serverNow) || !isNum(at)) return null;
  const offset = serverNow - at; // server clock minus ours, ignoring the message's travel time
  return { playerId: raw.playerId, action: raw.action, timeoutMs: raw.timeoutMs, warnMs: raw.warnMs, deadline: raw.deadline - offset };
}

/** Common to game:started, game:reconnected and game:spectate:joined. */
function adopt(state: ClientState, p: any, at?: number): ClientState {
  const rules = rulesFrom(p?.rules);
  const relation = compareRules(p?.rulesVersion);
  const prediction = relation !== 'server_newer';
  const wire: LudoWireState | null = p?.state && typeof p.state === 'object' ? (p.state as LudoWireState) : null;
  const first = checkSnapshot(wire as LudoWireState, rules, prediction && !!wire);
  return {
    ...state,
    phase: 'playing',
    resuming: false,
    waiting: null,
    roomId: typeof p?.roomId === 'string' ? p.roomId : state.roomId,
    players: seatPlayers(p?.players),
    color: typeof p?.color === 'string' ? (p.color as LudoColor) : state.color,
    rules,
    rulesRelation: relation,
    prediction,
    confirmed: wire,
    shown: wire,
    pending: null,
    outcome: null,
    notice: null,
    agreement: addAgreement(state.agreement, first),
    limits: parseLimits(p?.afk),
    clock: parseClock(p?.clock, p?.serverNow, at),
  };
}

export function reduce(state: ClientState, action: Action): ClientState {
  switch (action.type) {
    case 'connected':
      return { ...state, connected: true, resuming: state.role === 'player' };

    case 'disconnected':
      // Anything sent while down is refused by the server (the seat is not restored yet), so drop it.
      return state.pending ? rollback({ ...state, connected: false }, null) : { ...state, connected: false };

    case 'connect_error': {
      if (action.code === 'TOKEN_EXPIRED') {
        return { ...state, phase: 'closed', connected: false, fatal: { code: 'TOKEN_EXPIRED', message: 'This link has expired. Go back and open the game again to get a fresh one.' } };
      }
      if (action.code === 'TOKEN_INVALID') {
        return { ...state, phase: 'closed', connected: false, fatal: { code: 'TOKEN_INVALID', message: 'This link is not valid.' } };
      }
      if (/unauthorized/i.test(action.message)) {
        return { ...state, phase: 'closed', connected: false, fatal: { code: 'UNAUTHORIZED', message: 'This link is not valid for Ludo.' } };
      }
      return { ...state, connected: false }; // network trouble: socket.io keeps retrying by itself
    }

    case 'waiting':
    {
      const code = action.roomCode ?? state.roomCode ?? undefined;
      return { ...state, phase: 'waiting', resuming: false, waiting: code ? { kind: action.kind, roomCode: code } : { kind: action.kind }, notice: null };
    }

    case 'room_created':
      return { ...state, roomId: action.roomId, roomCode: action.roomCode, phase: 'waiting', waiting: { kind: 'host', roomCode: action.roomCode } };

    case 'started':
      return { ...adopt(state, action.payload, action.at), afk: null };

    case 'resumed': {
      const next = adopt(state, action.payload, action.at);
      const w = action.payload?.afkWarning;
      return { ...next, afk: w && Number.isFinite(w.expiresAt) ? { playerId: w.playerId, deadline: w.expiresAt } : null };
    }

    case 'resume_failed':
      // We were in a match and the server no longer has it: it ended while we were away.
      if (state.phase === 'playing') {
        return { ...state, resuming: false, phase: 'closed', pending: null, shown: state.confirmed, fatal: { code: 'MATCH_OVER', message: 'This match is no longer available. It may have ended while you were away.' } };
      }
      return { ...state, resuming: false };

    case 'spectating':
      return { ...adopt({ ...state, role: 'spectator' }, action.payload, action.at), spectators: Number.isFinite(action.payload?.spectatorCount) ? action.payload.spectatorCount : state.spectators, afk: null };

    case 'spectator_count':
      return { ...state, spectators: action.count };

    case 'roll_request':
      return rollBlocker(state) === null ? { ...state, pending: { kind: 'roll' }, notice: null } : state;

    case 'move_request': {
      if (moveBlocker(state, action.tokenId) !== null) return state;
      const predicted = predictMove(state, action.tokenId);
      if (!predicted) return state;
      return { ...state, pending: { kind: 'move', tokenId: action.tokenId, predicted }, shown: predicted, notice: null };
    }

    case 'rolled': {
      const p = action.payload;
      const server = p?.state as LudoWireState | undefined;
      if (!server) return state;
      const dice = Number.isInteger(p.dice) ? (p.dice as number) : null;
      const verdict = dice !== null && typeof p.playerId === 'string'
        ? checkAgainstServer(state.confirmed, { kind: 'roll', playerId: p.playerId, dice }, server, state.rules, state.prediction)
        : null;
      return {
        ...state,
        confirmed: server,
        shown: server,
        pending: state.pending?.kind === 'roll' ? null : state.pending,
        lastRoll: dice !== null && typeof p.playerId === 'string' ? { playerId: p.playerId, dice, seq: (state.lastRoll?.seq ?? 0) + 1 } : state.lastRoll,
        afk: null,
        clock: null,
        agreement: addAgreement(state.agreement, verdict),
      };
    }

    case 'moved': {
      const p = action.payload;
      const server = p?.state as LudoWireState | undefined;
      if (!server) return state;
      const verdict = typeof p.playerId === 'string' && typeof p.tokenId === 'string'
        ? checkAgainstServer(state.confirmed, { kind: 'move', playerId: p.playerId, tokenId: p.tokenId }, server, state.rules, state.prediction)
        : null;
      return {
        ...state,
        confirmed: server,
        shown: server,
        pending: state.pending?.kind === 'move' ? null : state.pending,
        afk: null,
        clock: null,
        agreement: addAgreement(state.agreement, verdict),
      };
    }

    case 'turn_clock': {
      const clock = parseClock(action.payload, action.payload?.serverNow, action.at);
      return clock ? { ...state, clock } : state; // a malformed event changes nothing
    }

    case 'phase':
      return { ...state, step: action.name, afk: action.name === 'roll_prompt' ? null : state.afk };

    case 'forfeited': {
      const p = action.payload;
      const server = p?.state as LudoWireState | undefined;
      const who = nameOf(state, p?.playerId);
      const note = p?.playerId === state.playerId ? 'You took too long and were removed from the game.' : `${who || 'A player'} was removed for taking too long.`;
      const base: ClientState = {
        ...state,
        confirmed: server ?? state.confirmed,
        shown: server ?? state.confirmed,
        pending: null,
        afk: null,
        clock: null,
        players: state.players.filter((x) => x.id !== p?.playerId),
        notice: note,
      };
      return p?.playerId === state.playerId && state.role === 'player'
        ? { ...base, phase: 'closed', fatal: { code: 'FORFEITED', message: note } }
        : base;
    }

    case 'pending_timeout':
      return state.pending ? rollback(state, state.pending.kind === 'move' ? 'The server did not answer your move, so it was undone.' : 'The server did not answer your roll.') : state;

    case 'game_over': {
      const p = action.payload ?? {};
      const winners: string[] = Array.isArray(p.winners) ? p.winners.filter((x: unknown): x is string => typeof x === 'string') : [];
      const winner = typeof p.winner === 'string' ? p.winner : (winners[0] ?? null);
      return {
        ...state,
        phase: 'over',
        pending: null,
        shown: state.confirmed,
        afk: null,
        clock: null,
        outcome: { winnerId: winner, winners, reason: typeof p.reason === 'string' ? p.reason : 'game_over' },
      };
    }

    case 'afk_warning': {
      const p = action.payload;
      if (!p || typeof p.playerId !== 'string' || !Number.isFinite(p.secondsRemaining)) return state;
      return { ...state, afk: { playerId: p.playerId, deadline: action.at + p.secondsRemaining * 1000 } };
    }

    case 'peer_offline':
      return state.offlinePlayers.includes(action.playerId) ? state : { ...state, offlinePlayers: [...state.offlinePlayers, action.playerId] };

    case 'peer_online':
      return { ...state, offlinePlayers: state.offlinePlayers.filter((id) => id !== action.playerId) };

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

// ── Read-side helpers for the UI ────────────────────────────────────────────────────────────────

export type Verdict = 'win' | 'lose' | 'ended';

export function verdictFor(s: ClientState): Verdict | null {
  const o = s.outcome;
  if (!o) return null;
  if (s.role === 'spectator' || !o.winnerId) return 'ended';
  return o.winnerId === s.playerId ? 'win' : 'lose';
}

/** My finishing place (1 = first) if I have one, from the ranks in the state. */
export function myRank(s: ClientState): number | null {
  const me = s.confirmed?.players.find((p) => p.id === s.playerId);
  return me && me.rank !== undefined ? me.rank : null;
}

/**
 * What the AFK banner and bar should show right now, computed on this device so it is smooth and does not wait for the
 * server's late warning. `now` is this device's clock (Date.now()), passed in so this stays pure. Falls back to the
 * server's own warning event (`state.afk`) when no clock has been announced. Display only: nothing here ends a turn.
 */
export function afkCountdown(s: ClientState, now: number): Countdown | null {
  if (s.phase !== 'playing') return null;
  if (s.clock) {
    const c = s.clock;
    const remaining = c.deadline - now - CLOCK_MARGIN_MS;
    const shown = Math.max(0, remaining);
    return {
      playerId: c.playerId,
      action: c.action,
      remainingMs: shown,
      secondsLeft: Math.ceil(shown / 1000),
      warning: remaining <= c.timeoutMs - c.warnMs, // the server warns warnMs into the turn
      expired: remaining <= 0,
      fraction: Math.min(1, shown / c.timeoutMs),
      source: 'clock',
    };
  }
  if (s.afk) {
    const remaining = s.afk.deadline - now;
    const shown = Math.max(0, remaining);
    return { playerId: s.afk.playerId, action: null, remainingMs: shown, secondsLeft: Math.ceil(shown / 1000), warning: true, expired: remaining <= 0, fraction: null, source: 'warning' };
  }
  return null;
}
