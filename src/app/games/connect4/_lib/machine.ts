/**
 * The client's whole view of a Connect 4 match, as a pure reducer (no sockets, no React, no clock, no randomness).
 *
 * The server stays the authority. This file only decides what to DRAW and which clicks to forward:
 *   - `confirmed` is the board the server last told us about; `shown` is what is on screen. They differ only
 *     while one of our own moves is in flight (the optimistic drop computed by @beta-gamer/connect4).
 *   - A newer server snapshot always wins. An error or a timeout rolls `shown` back to `confirmed`.
 *   - A snapshot with fewer discs than we already hold is stale and ignored.
 *
 * Everything about the rules (which columns are open, where a disc lands, who has won and with which cells) is
 * asked of the package. Nothing in here knows what "four in a row" means.
 */
import {
  DEFAULT_COLS, DEFAULT_ROWS, DEFAULT_WIN_LENGTH, RULES_VERSION, applyMove, isC4State, legalColumns, status,
} from '@beta-gamer/connect4';
import type { C4State, Cell, Disc } from '@beta-gamer/connect4';

export interface SeatPlayer {
  id: string;
  username: string;
  elo?: number;
}

export type Phase = 'connecting' | 'waiting' | 'playing' | 'over' | 'closed';
export type WaitingKind = 'queue' | 'host' | 'join' | 'hosted' | 'left';
export type JoinProblem = 'not_found' | 'full' | 'started' | 'wrong_game';

/** Why a game ended, normalised from the server's free text. */
export type OutcomeReason = 'line' | 'draw' | 'afk_timeout' | 'disconnect' | 'resignation' | 'unknown';

export interface Outcome {
  /** The winner's player id, or null for a draw. */
  winnerId: string | null;
  reason: OutcomeReason;
  winningCells: number[] | null;
}

export interface Dims {
  rows: number;
  cols: number;
  winLength: number;
}

/** The disc that most recently landed, for the drop animation. `seq` makes every drop a distinct animation. */
export interface Drop {
  index: number;
  disc: Disc;
  seq: number;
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
  /** This player's disc (from the server's `color`). Null for spectators. */
  disc: Disc | null;
  /** Seat order: players[0] plays red (and moves first), players[1] plays yellow. */
  players: SeatPlayer[];
  dims: Dims;
  confirmed: Cell[];
  shown: Cell[];
  pending: { column: number; index: number; disc: Disc; optimistic: boolean } | null;
  /** Index into `players` of whoever moves next (the server's currentTurn). */
  turnSeat: number;
  /** Board index of the newest confirmed disc, for the "last move" marker. */
  lastMove: number | null;
  /** The disc to animate falling, if any. Snapshots on connect/reconnect never animate. */
  drop: Drop | null;
  dropSeq: number;
  outcome: Outcome | null;
  afk: { playerId: string; deadline: number } | null;
  offlinePlayers: string[];
  spectators: number;
  /** False when the server's rules major is newer than this package (or the board is not one the package can model). */
  prediction: boolean;
  rules: 'same' | 'server_newer' | 'client_newer' | 'unknown';
  notice: string | null;
  fatal: { code: string; message: string } | null;
}

export const DEFAULT_DIMS: Dims = Object.freeze({ rows: DEFAULT_ROWS, cols: DEFAULT_COLS, winLength: DEFAULT_WIN_LENGTH });

export function emptyBoard(dims: Dims): Cell[] {
  return new Array<Cell>(dims.rows * dims.cols).fill(null);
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
    disc: null,
    players: [],
    dims: DEFAULT_DIMS,
    confirmed: emptyBoard(DEFAULT_DIMS),
    shown: emptyBoard(DEFAULT_DIMS),
    pending: null,
    turnSeat: 0,
    lastMove: null,
    drop: null,
    dropSeq: 0,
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
  rows?: number;
  cols?: number;
  playerId?: string;
  color?: Disc;
  rulesVersion?: string;
}
export interface ResumedPayload {
  roomId: string;
  players: SeatPlayer[];
  board?: unknown;
  currentTurn?: number;
  color?: Disc;
  rows?: number;
  cols?: number;
  rulesVersion?: string;
  moveHistory?: unknown;
  afkWarning?: { playerId: string; expiresAt: number; secondsRemaining?: number } | null;
}
export interface SpectateJoinedPayload {
  roomId: string;
  players: SeatPlayer[];
  board: unknown;
  currentTurn: number;
  spectatorCount?: number;
  moveHistory?: unknown;
}
export interface MoveMadePayload {
  column?: number;
  position?: number;
  board: unknown;
  currentTurn: number;
  lastMove?: number | null;
}
export interface GameOverPayload {
  winner?: string | null;
  reason?: string;
  winningCells?: number[] | null;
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
  | { type: 'move_request'; column: number }
  | { type: 'move_made'; payload: MoveMadePayload }
  | { type: 'move_timeout'; column: number }
  | { type: 'game_over'; payload: GameOverPayload }
  | { type: 'afk_warning'; payload: AfkWarningPayload; at: number }
  | { type: 'afk_cleared' }
  | { type: 'peer_offline'; playerId: string }
  | { type: 'peer_online'; playerId: string }
  | { type: 'spectator_count'; count: number }
  | { type: 'server_error'; message: string; code?: string }
  | { type: 'notice'; message: string | null };

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────────

/** Board dimensions from a payload that may carry rows/cols; anything unusable keeps `fallback`. */
export function parseDims(p: { rows?: unknown; cols?: unknown }, fallback: Dims): Dims {
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 20;
  if (!ok(p.rows) || !ok(p.cols)) return fallback;
  return { rows: p.rows, cols: p.cols, winLength: Math.min(DEFAULT_WIN_LENGTH, Math.max(p.rows, p.cols)) };
}

/** A board from the network, or null if it is not rows*cols cells of 'red' / 'yellow' / null. */
export function parseBoard(raw: unknown, dims: Dims): Cell[] | null {
  if (!Array.isArray(raw) || raw.length !== dims.rows * dims.cols) return null;
  const out: Cell[] = [];
  for (const c of raw) {
    if (c !== null && c !== 'red' && c !== 'yellow') return null;
    out.push(c);
  }
  return out;
}

export function filled(board: readonly Cell[]): number {
  let n = 0;
  for (const c of board) if (c !== null) n++;
  return n;
}

/** The package state for a board. */
export function toC4State(board: readonly Cell[], dims: Dims, turn: Disc): C4State {
  return { rows: dims.rows, cols: dims.cols, winLength: dims.winLength, board: board.slice(), turn };
}

/** Can the package model this board? (Standard 6x7 always; unusual sizes only if the package accepts them.) */
export function canPredict(dims: Dims): boolean {
  return isC4State(toC4State(emptyBoard(dims), dims, 'red'));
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

/** The server's free-text game-over reasons, as one of a few known causes. */
export function normalizeReason(raw: unknown): OutcomeReason {
  if (typeof raw !== 'string') return 'unknown';
  const r = raw.trim().toLowerCase();
  if (r === 'line' || r === 'victory' || /in a row/.test(r)) return 'line';
  if (r === 'draw' || /\bdraw\b/.test(r)) return 'draw';
  if (r === 'afk_timeout') return 'afk_timeout';
  if (r === 'disconnect') return 'disconnect';
  if (r === 'resignation' || r === 'resign' || r === 'resigned') return 'resignation';
  return 'unknown';
}

export function discOfSeat(seat: number): Disc {
  return seat === 0 ? 'red' : 'yellow';
}

export function mySeat(state: ClientState): number {
  return state.players.findIndex((p) => p.id === state.playerId);
}

/** This player's disc: what the server said, else what their seat implies. Null for spectators. */
export function myDisc(state: ClientState): Disc | null {
  if (state.role !== 'player') return null;
  if (state.disc) return state.disc;
  const seat = mySeat(state);
  return seat === -1 ? null : discOfSeat(seat);
}

/** The disc whose turn it is. */
export function turnDisc(state: ClientState): Disc {
  return discOfSeat(state.turnSeat);
}

/** Result of the board as drawn: the winning cells show at once, before the server's game:over. */
export function localStatus(state: ClientState) {
  return status(toC4State(state.shown, state.dims, 'red'));
}

export function isMyTurn(state: ClientState): boolean {
  if (state.role !== 'player' || state.phase !== 'playing') return false;
  if (status(toC4State(state.confirmed, state.dims, 'red')).over) return false;
  return mySeat(state) !== -1 && state.players[state.turnSeat]?.id === state.playerId;
}

/** Columns the player may drop into right now. With no local prediction, every column (the server decides). */
export function playableColumns(state: ClientState): number[] {
  if (!isMyTurn(state) || state.pending || !state.connected) return [];
  const disc = myDisc(state);
  if (!disc) return [];
  if (!state.prediction) return Array.from({ length: state.dims.cols }, (_, i) => i);
  return legalColumns(toC4State(state.shown, state.dims, disc));
}

const REJECT_TEXT: Record<string, string> = {
  column_full: 'That column is full.',
  bad_column: 'That is not a column on the board.',
  game_over: 'The game is already over.',
};

/** An optimistic move: forward only what the shared rules accept, and draw it at once. */
export function attemptMove(state: ClientState, column: number): { state: ClientState; send: boolean } {
  if (state.phase !== 'playing' || state.role !== 'player') return { state, send: false };
  if (state.pending) return { state, send: false }; // one move in flight at a time
  if (!state.connected) return { state: { ...state, notice: 'You are offline. Reconnecting…' }, send: false };
  if (!isMyTurn(state)) return { state: { ...state, notice: 'Wait for your turn.' }, send: false };
  const disc = myDisc(state);
  if (!disc) return { state, send: false };

  if (!state.prediction) {
    // Server is on newer rules than this client: do not guess, just forward and wait.
    return { state: { ...state, notice: null, pending: { column, index: -1, disc, optimistic: false } }, send: true };
  }
  const result = applyMove(toC4State(state.shown, state.dims, disc), { column });
  if (!result.ok) return { state: { ...state, notice: REJECT_TEXT[result.reason] ?? 'That move is not allowed.' }, send: false };
  const index = result.events[0].index;
  return {
    state: {
      ...state,
      notice: null,
      shown: result.state.board,
      pending: { column, index, disc, optimistic: true },
      drop: { index, disc, seq: state.dropSeq + 1 },
      dropSeq: state.dropSeq + 1,
    },
    send: true,
  };
}

function rollback(state: ClientState, notice: string | null): ClientState {
  return { ...state, shown: state.confirmed.slice(), pending: null, drop: null, notice: notice ?? state.notice };
}

/** AFK deadline from the server's absolute time, unless this device's clock is clearly off. */
export function afkDeadline(p: AfkWarningPayload, at: number): number {
  const relative = at + Math.max(0, p.secondsRemaining) * 1000;
  return Number.isFinite(p.expiresAt) && Math.abs(p.expiresAt - relative) <= 5000 ? p.expiresAt : relative;
}

/** The one index where `next` has a disc that `prev` did not, or null if it is not exactly one. */
function singleNewDisc(prev: readonly Cell[], next: readonly Cell[]): number | null {
  let found: number | null = null;
  for (let i = 0; i < next.length; i++) {
    if (next[i] !== null && prev[i] === null) {
      if (found !== null) return null;
      found = i;
    }
  }
  return found;
}

function validIndex(n: unknown, board: readonly Cell[]): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < board.length && board[n] !== null;
}

/** The newest move recorded in a room's move history ({ column, position, playerId }), if it is usable. */
function lastMoveFromHistory(history: unknown, board: readonly Cell[]): number | null {
  if (!Array.isArray(history)) return null;
  for (let i = history.length - 1; i >= 0; i--) {
    const pos = (history[i] as { position?: unknown } | null)?.position;
    if (validIndex(pos, board)) return pos;
  }
  return null;
}

function applySnapshot(state: ClientState, board: Cell[], currentTurn: number, position: unknown): ClientState {
  if (filled(board) < filled(state.confirmed)) return state; // stale
  const added = filled(board) - filled(state.confirmed);
  const newDisc = added === 1 ? singleNewDisc(state.confirmed, board) : null;
  const lastMove = validIndex(position, board) ? position : newDisc ?? state.lastMove;

  // Animate the disc that just landed. If it is the one we already dropped optimistically, it is already falling.
  let drop: Drop | null = null;
  let dropSeq = state.dropSeq;
  if (newDisc !== null) {
    if (state.pending && state.pending.index === newDisc && state.drop?.index === newDisc) {
      drop = state.drop;
    } else {
      dropSeq += 1;
      drop = { index: newDisc, disc: board[newDisc] as Disc, seq: dropSeq };
    }
  }

  const lostMove = state.pending !== null && board[state.pending.index] !== state.pending.disc;
  return {
    ...state,
    confirmed: board,
    shown: board.slice(),
    pending: null,
    drop,
    dropSeq,
    lastMove,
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

function cleanCells(raw: unknown, dims: Dims): number[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const max = dims.rows * dims.cols;
  for (const n of raw) if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n >= max) return null;
  return raw.slice();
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
        return { ...state, phase: 'closed', connected: false, fatal: { code: 'UNAUTHORIZED', message: 'This link is not valid for Connect 4.' } };
      }
      return { ...state, connected: false }; // network trouble: socket.io keeps retrying by itself
    }

    case 'waiting':
      return { ...state, phase: 'waiting', resuming: false, waiting: { kind: action.kind, roomCode: action.roomCode ?? state.roomCode ?? undefined }, notice: null };

    case 'room_created':
      return { ...state, roomId: action.roomId, roomCode: action.roomCode, phase: 'waiting', waiting: { kind: 'host', roomCode: action.roomCode } };

    case 'started': {
      const p = action.payload;
      const dims = parseDims(p, DEFAULT_DIMS);
      const board = parseBoard(p.board, dims) ?? emptyBoard(dims);
      const rules = compareRules(p.rulesVersion);
      return {
        ...state,
        phase: 'playing',
        resuming: false,
        waiting: null,
        roomId: p.roomId,
        players: p.players,
        disc: p.color ?? state.disc,
        dims,
        confirmed: board,
        shown: board.slice(),
        pending: null,
        turnSeat: Number.isInteger(p.currentTurn) ? p.currentTurn : 0,
        lastMove: null,
        drop: null,
        outcome: null,
        afk: null,
        offlinePlayers: [],
        rules,
        prediction: rules !== 'server_newer' && canPredict(dims),
        notice: null,
        fatal: null,
      };
    }

    case 'resumed': {
      const p = action.payload;
      const dims = parseDims(p, state.dims);
      const board = parseBoard(p.board, dims);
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
        disc: p.color ?? state.disc,
        dims,
        confirmed: board,
        shown: board.slice(),
        pending: null,
        turnSeat: Number.isInteger(p.currentTurn) ? (p.currentTurn as number) : state.turnSeat,
        lastMove: lastMoveFromHistory(p.moveHistory, board),
        drop: null,
        rules,
        prediction: rules !== 'server_newer' && canPredict(dims),
        // The reconnect payload only carries the absolute deadline (no seconds-remaining to cross-check a skewed clock).
        afk: p.afkWarning && Number.isFinite(p.afkWarning.expiresAt) ? { playerId: p.afkWarning.playerId, deadline: p.afkWarning.expiresAt } : null,
        notice: null,
      };
    }

    case 'resume_failed':
      // We were in a match and the server no longer has it: it ended while we were away.
      if (state.phase === 'playing') {
        return { ...state, resuming: false, phase: 'closed', pending: null, drop: null, shown: state.confirmed.slice(), fatal: { code: 'MATCH_OVER', message: 'This match is no longer available. It may have ended while you were away.' } };
      }
      return { ...state, resuming: false };

    case 'spectating': {
      const p = action.payload;
      const board = parseBoard(p.board, state.dims) ?? emptyBoard(state.dims);
      return {
        ...state,
        phase: 'playing',
        waiting: null,
        roomId: p.roomId,
        players: p.players,
        confirmed: board,
        shown: board.slice(),
        turnSeat: Number.isInteger(p.currentTurn) ? p.currentTurn : 0,
        lastMove: lastMoveFromHistory(p.moveHistory, board),
        drop: null,
        spectators: p.spectatorCount ?? state.spectators,
        outcome: null,
        notice: null,
      };
    }

    case 'move_request':
      return attemptMove(state, action.column).state;

    case 'move_made': {
      const board = parseBoard(action.payload.board, state.dims);
      if (!board) return state;
      return applySnapshot(state, board, action.payload.currentTurn, action.payload.lastMove ?? action.payload.position);
    }

    case 'move_timeout':
      if (!state.pending || state.pending.column !== action.column) return state;
      return rollback(state, 'The server did not answer. Check your connection and try again.');

    case 'game_over': {
      const local = status(toC4State(state.shown, state.dims, 'red'));
      const reason = normalizeReason(action.payload.reason);
      const fromServer = cleanCells(action.payload.winningCells, state.dims);
      const winningCells = fromServer ?? (local.over && local.reason === 'line' ? local.winningCells : null);
      return {
        ...state,
        phase: 'over',
        pending: null,
        afk: null,
        outcome: {
          winnerId: typeof action.payload.winner === 'string' ? action.payload.winner : null,
          reason,
          winningCells: reason === 'line' || fromServer ? winningCells : null,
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

function otherPlayerId(state: ClientState): string | undefined {
  return state.players.find((p) => p.id !== state.playerId)?.id;
}

function otherPlayerOf(state: ClientState, id: string | null): string | undefined {
  return state.players.find((p) => p.id !== id)?.id;
}

const NUMBER_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
function inARow(n: number): string {
  return `${NUMBER_WORDS[n] ?? n} in a row`;
}

/** One plain sentence for why the game ended, from this viewer's side. */
export function reasonText(state: ClientState): string {
  const o = state.outcome;
  if (!o) return '';
  const v = verdictFor(state);
  const winner = nameOf(state, o.winnerId);
  const line = inARow(state.dims.winLength);
  switch (o.reason) {
    case 'line':
      if (v === 'win') return `You made ${line}.`;
      if (v === 'lose') return `${nameOf(state, otherPlayerId(state)) || 'Your opponent'} made ${line}.`;
      return `${winner} made ${line}.`;
    case 'draw':
      return `The board is full and nobody made ${line}.`;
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
