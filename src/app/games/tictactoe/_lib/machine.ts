/**
 * The client's whole view of a match, as a pure reducer (no sockets, no React, no clock, no randomness).
 *
 * The server stays the authority. This file only decides what to DRAW and which clicks to forward:
 *   - `confirmed` is the board the server last told us about; `shown` is what is on screen. They differ only
 *     while one of our own moves is in flight (the optimistic move from @beta-gamer/tictactoe).
 *   - A newer server snapshot always wins. An error or a timeout rolls `shown` back to `confirmed`.
 *   - A snapshot with fewer marks than we already hold is stale and ignored (same job as moveGate in the app).
 */
import { RULES_VERSION, applyMove, legalMoves, status } from '@beta-gamer/tictactoe';
import type { Cell, Mark, TttState } from '@beta-gamer/tictactoe';

export interface SeatPlayer {
  id: string;
  username: string;
  elo?: number;
}

export type Phase = 'connecting' | 'waiting' | 'playing' | 'over' | 'closed';
export type WaitingKind = 'queue' | 'host' | 'join' | 'hosted' | 'left';
export type JoinProblem = 'not_found' | 'full' | 'started' | 'wrong_game';

export interface Outcome {
  /** The winner's player id, or null for a draw. */
  winnerId: string | null;
  /** Server reason: victory, draw, afk_timeout, disconnect, resignation. */
  reason: string;
  winningLine: number[] | null;
}

export interface ClientState {
  role: 'player' | 'spectator';
  playerId: string;
  phase: Phase;
  connected: boolean;
  /** game:reconnect was sent and not answered yet. */
  resuming: boolean;
  waiting: { kind: WaitingKind; roomCode?: string; joinProblem?: JoinProblem } | null;
  /** Room code from the token (private sessions), kept so a resumed waiting room can show it again. */
  roomCode: string | null;
  roomId: string | null;
  mark: Mark | null;
  /** Seat order: players[0] plays X, players[1] plays O. */
  players: SeatPlayer[];
  confirmed: Cell[];
  shown: Cell[];
  pending: { cell: number; mark: Mark; optimistic: boolean } | null;
  /** Index into `players` of whoever moves next (the server's currentTurn). */
  turnSeat: number;
  outcome: Outcome | null;
  afk: { playerId: string; deadline: number } | null;
  offlinePlayers: string[];
  spectators: number;
  /** False when the server's rules major is newer than this package: no local prediction, server decides. */
  prediction: boolean;
  rules: 'same' | 'server_newer' | 'client_newer' | 'unknown';
  notice: string | null;
  fatal: { code: string; message: string } | null;
}

export const EMPTY_BOARD: readonly Cell[] = Object.freeze(new Array<Cell>(9).fill(null));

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
    mark: null,
    players: [],
    confirmed: EMPTY_BOARD.slice(),
    shown: EMPTY_BOARD.slice(),
    pending: null,
    turnSeat: 0,
    outcome: null,
    afk: null,
    offlinePlayers: [],
    spectators: 0,
    prediction: true,
    rules: 'unknown',
    notice: null,
    fatal: null,
  };
}

// ── Server payloads (only the fields the client reads) ───────────────────────────────────────────

export interface StartedPayload {
  roomId: string;
  players: SeatPlayer[];
  board: unknown;
  currentTurn: number;
  playerId?: string;
  mark?: Mark;
  rulesVersion?: string;
}
export interface ResumedPayload {
  roomId: string;
  players: SeatPlayer[];
  board?: unknown;
  currentTurn?: number;
  mark?: Mark;
  rulesVersion?: string;
  afkWarning?: { playerId: string; expiresAt: number; secondsRemaining?: number } | null;
}
export interface SpectateJoinedPayload {
  roomId: string;
  players: SeatPlayer[];
  board: unknown;
  currentTurn: number;
  spectatorCount?: number;
}
export interface MoveMadePayload {
  position?: number;
  mark?: Mark;
  board: unknown;
  currentTurn: number;
}
export interface GameOverPayload {
  winner?: string | null;
  reason?: string;
  winningLine?: number[] | null;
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
  | { type: 'started'; payload: StartedPayload }
  | { type: 'resumed'; payload: ResumedPayload }
  | { type: 'resume_failed' }
  | { type: 'spectating'; payload: SpectateJoinedPayload }
  | { type: 'move_request'; cell: number }
  | { type: 'move_made'; payload: MoveMadePayload }
  | { type: 'move_timeout'; cell: number }
  | { type: 'game_over'; payload: GameOverPayload }
  | { type: 'afk_warning'; payload: AfkWarningPayload; at: number }
  | { type: 'afk_cleared' }
  | { type: 'peer_offline'; playerId: string }
  | { type: 'peer_online'; playerId: string }
  | { type: 'spectator_count'; count: number }
  | { type: 'server_error'; message: string; code?: string }
  | { type: 'notice'; message: string | null };

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────────

/** A board from the network, or null if it is not nine cells of 'X' / 'O' / null. */
export function parseBoard(raw: unknown): Cell[] | null {
  if (!Array.isArray(raw) || raw.length !== 9) return null;
  const out: Cell[] = [];
  for (const c of raw) {
    if (c !== null && c !== 'X' && c !== 'O') return null;
    out.push(c);
  }
  return out;
}

export function filled(board: readonly Cell[]): number {
  let n = 0;
  for (const c of board) if (c !== null) n++;
  return n;
}

/** The package state for a board. X moves first, so the mover follows from the mark counts. */
export function toTttState(board: readonly Cell[]): TttState {
  let x = 0;
  let o = 0;
  for (const c of board) {
    if (c === 'X') x++;
    else if (c === 'O') o++;
  }
  return { board: board.slice(), turn: x > o ? 'O' : 'X' };
}

export function compareRules(server: unknown, client: string = RULES_VERSION): ClientState['rules'] {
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

/** Local result of the board as drawn: the winning line shows at once, before the server's game:over. */
export function localStatus(state: ClientState) {
  return status(toTttState(state.shown));
}

export function mySeat(state: ClientState): number {
  return state.players.findIndex((p) => p.id === state.playerId);
}

export function isMyTurn(state: ClientState): boolean {
  if (state.role !== 'player' || state.phase !== 'playing') return false;
  if (status(toTttState(state.confirmed)).over) return false;
  return mySeat(state) !== -1 && state.players[state.turnSeat]?.id === state.playerId;
}

/** Cells the player may click right now. With no local prediction, every empty cell (the server decides). */
export function playableCells(state: ClientState): number[] {
  if (!isMyTurn(state) || state.pending || !state.connected) return [];
  const board = state.shown;
  if (!state.prediction || !state.mark) {
    const empty: number[] = [];
    board.forEach((c, i) => { if (c === null) empty.push(i); });
    return empty;
  }
  return legalMoves({ board: board.slice(), turn: state.mark }).map((m) => m.cell);
}

export function seatMark(seat: number): Mark {
  return seat === 0 ? 'X' : 'O';
}

const REJECT_TEXT: Record<string, string> = {
  occupied: 'That square is already taken.',
  bad_cell: 'That is not a square on the board.',
  game_over: 'The game is already over.',
};

/** An optimistic move: forward only what the shared rules accept, and draw it at once. */
export function attemptMove(state: ClientState, cell: number): { state: ClientState; send: boolean } {
  if (state.phase !== 'playing' || state.role !== 'player') return { state, send: false };
  if (state.pending) return { state, send: false }; // one move in flight at a time
  if (!state.connected) return { state: { ...state, notice: 'You are offline. Reconnecting…' }, send: false };
  if (!isMyTurn(state)) return { state: { ...state, notice: 'Wait for your turn.' }, send: false };
  if (!state.mark) return { state, send: false };

  if (!state.prediction) {
    // Server is on newer rules than this client: do not guess, just forward and wait.
    return { state: { ...state, notice: null, pending: { cell, mark: state.mark, optimistic: false } }, send: true };
  }
  const result = applyMove({ board: state.shown.slice(), turn: state.mark }, { cell });
  if (!result.ok) return { state: { ...state, notice: REJECT_TEXT[result.reason] ?? 'That move is not allowed.' }, send: false };
  return {
    state: {
      ...state,
      notice: null,
      shown: result.state.board,
      pending: { cell, mark: state.mark, optimistic: true },
    },
    send: true,
  };
}

function rollback(state: ClientState, notice: string | null): ClientState {
  return { ...state, shown: state.confirmed.slice(), pending: null, notice: notice ?? state.notice };
}

/** AFK deadline from the server's absolute time, unless this device's clock is clearly off. */
export function afkDeadline(p: AfkWarningPayload, at: number): number {
  const relative = at + Math.max(0, p.secondsRemaining) * 1000;
  return Number.isFinite(p.expiresAt) && Math.abs(p.expiresAt - relative) <= 5000 ? p.expiresAt : relative;
}

function applySnapshot(state: ClientState, board: Cell[], currentTurn: number): ClientState {
  if (filled(board) < filled(state.confirmed)) return state; // stale
  const lostMove = state.pending !== null && board[state.pending.cell] !== state.pending.mark;
  return {
    ...state,
    confirmed: board,
    shown: board.slice(),
    pending: null,
    turnSeat: Number.isInteger(currentTurn) && currentTurn >= 0 ? currentTurn : state.turnSeat,
    notice: lostMove ? 'Your move was not accepted.' : state.notice,
  };
}

const JOIN_PROBLEMS: Record<string, JoinProblem> = {
  ROOM_NOT_FOUND: 'not_found',
  ROOM_FULL: 'full',
  ROOM_STARTED: 'started',
  WRONG_GAME: 'wrong_game',
};

const FATAL_CODES = new Set(['PLAYER_NOT_IN_SESSION']);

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
        return { ...state, phase: 'closed', connected: false, fatal: { code: 'UNAUTHORIZED', message: 'This link is not valid for tic-tac-toe.' } };
      }
      return { ...state, connected: false }; // network trouble: socket.io keeps retrying by itself
    }

    case 'waiting':
      return { ...state, phase: 'waiting', resuming: false, waiting: { kind: action.kind, roomCode: action.roomCode ?? state.roomCode ?? undefined }, notice: null };

    case 'room_created':
      return { ...state, roomId: action.roomId, roomCode: action.roomCode, phase: 'waiting', waiting: { kind: 'host', roomCode: action.roomCode } };

    case 'started': {
      const p = action.payload;
      const board = parseBoard(p.board) ?? EMPTY_BOARD.slice();
      const rules = compareRules(p.rulesVersion);
      return {
        ...state,
        phase: 'playing',
        resuming: false,
        waiting: null,
        roomId: p.roomId,
        players: p.players,
        mark: p.mark ?? state.mark,
        confirmed: board,
        shown: board.slice(),
        pending: null,
        turnSeat: Number.isInteger(p.currentTurn) ? p.currentTurn : 0,
        outcome: null,
        afk: null,
        offlinePlayers: [],
        rules,
        prediction: rules !== 'server_newer',
        notice: null,
        fatal: null,
      };
    }

    case 'resumed': {
      const p = action.payload;
      const board = parseBoard(p.board);
      const base: ClientState = { ...state, resuming: false, roomId: p.roomId, players: p.players ?? state.players, offlinePlayers: [] };
      if (!board) {
        // A room that has not started yet (a host who reloaded the page): back to waiting for the opponent.
        return { ...base, phase: 'waiting', waiting: { kind: 'host', roomCode: state.roomCode ?? undefined } };
      }
      const rules = compareRules(p.rulesVersion);
      return {
        ...base,
        phase: 'playing',
        waiting: null,
        mark: p.mark ?? state.mark,
        confirmed: board,
        shown: board.slice(),
        pending: null,
        turnSeat: Number.isInteger(p.currentTurn) ? (p.currentTurn as number) : state.turnSeat,
        rules,
        prediction: rules !== 'server_newer',
        // The reconnect payload only carries the absolute deadline (no seconds-remaining to cross-check a skewed clock).
        afk: p.afkWarning && Number.isFinite(p.afkWarning.expiresAt) ? { playerId: p.afkWarning.playerId, deadline: p.afkWarning.expiresAt } : null,
        notice: null,
      };
    }

    case 'resume_failed':
      // We were in a match and the server no longer has it: it ended while we were away.
      if (state.phase === 'playing') {
        return { ...state, resuming: false, phase: 'closed', pending: null, shown: state.confirmed.slice(), fatal: { code: 'MATCH_OVER', message: 'This match is no longer available. It may have ended while you were away.' } };
      }
      return { ...state, resuming: false };

    case 'spectating': {
      const p = action.payload;
      const board = parseBoard(p.board) ?? EMPTY_BOARD.slice();
      return {
        ...state,
        phase: 'playing',
        waiting: null,
        roomId: p.roomId,
        players: p.players,
        confirmed: board,
        shown: board.slice(),
        turnSeat: Number.isInteger(p.currentTurn) ? p.currentTurn : 0,
        spectators: p.spectatorCount ?? state.spectators,
        outcome: null,
        notice: null,
      };
    }

    case 'move_request':
      return attemptMove(state, action.cell).state;

    case 'move_made': {
      const board = parseBoard(action.payload.board);
      if (!board) return state;
      return applySnapshot(state, board, action.payload.currentTurn);
    }

    case 'move_timeout':
      if (!state.pending || state.pending.cell !== action.cell) return state;
      return rollback(state, 'The server did not answer. Check your connection and try again.');

    case 'game_over': {
      const local = status(toTttState(state.shown));
      const winningLine = Array.isArray(action.payload.winningLine) ? action.payload.winningLine : local.over ? local.winningLine : null;
      return {
        ...state,
        phase: 'over',
        pending: null,
        afk: null,
        outcome: {
          winnerId: typeof action.payload.winner === 'string' ? action.payload.winner : null,
          reason: action.payload.reason ?? 'unknown',
          winningLine,
        },
      };
    }

    case 'afk_warning':
      return { ...state, afk: { playerId: action.payload.playerId, deadline: afkDeadline(action.payload, action.at) } };

    case 'afk_cleared':
      return state.afk ? { ...state, afk: null } : state;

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

export type Verdict = 'win' | 'lose' | 'draw' | 'ended';

export function verdictFor(state: ClientState): Verdict | null {
  const o = state.outcome;
  if (!o) return null;
  if (o.winnerId === null) return o.reason === 'draw' ? 'draw' : 'ended';
  if (state.role === 'spectator') return 'ended';
  return o.winnerId === state.playerId ? 'win' : 'lose';
}

export function nameOf(state: ClientState, playerId: string | null | undefined): string {
  if (!playerId) return '';
  return state.players.find((p) => p.id === playerId)?.username ?? 'Player';
}

/** One plain sentence for why the game ended, from this viewer's side. */
export function reasonText(state: ClientState): string {
  const o = state.outcome;
  if (!o) return '';
  const v = verdictFor(state);
  const winner = nameOf(state, o.winnerId);
  switch (o.reason) {
    case 'victory':
      if (v === 'win') return 'You got three in a row.';
      if (v === 'lose') return `${nameOf(state, otherPlayerId(state)) || 'Your opponent'} got three in a row.`;
      return `${winner} got three in a row.`;
    case 'draw':
      return 'The board is full and nobody has a line.';
    case 'afk_timeout':
      if (v === 'win') return 'Your opponent ran out of time.';
      if (v === 'lose') return 'You ran out of time.';
      return `${nameOf(state, otherPlayerOf(state, o.winnerId)) || 'A player'} ran out of time.`;
    case 'disconnect':
      if (v === 'win') return 'Your opponent left the game.';
      if (v === 'lose') return 'You were disconnected for too long.';
      return `${nameOf(state, otherPlayerOf(state, o.winnerId)) || 'A player'} disconnected.`;
    case 'resignation':
      if (v === 'win') return 'Your opponent resigned.';
      if (v === 'lose') return 'You resigned.';
      return `${nameOf(state, otherPlayerOf(state, o.winnerId)) || 'A player'} resigned.`;
    default:
      return 'The game has ended.';
  }
}

function otherPlayerId(state: ClientState): string | undefined {
  return state.players.find((p) => p.id !== state.playerId)?.id;
}

function otherPlayerOf(state: ClientState, id: string | null): string | undefined {
  return state.players.find((p) => p.id !== id)?.id;
}
