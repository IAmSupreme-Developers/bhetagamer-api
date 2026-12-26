/**
 * The client's whole view of an archery match, as a pure reducer (no sockets, no React, no clock, no randomness).
 *
 * The server is the only authority: it runs @beta-gamer/archery and sends the whole match state with every update, so
 * this file never predicts a shot. It decides what to DRAW. The one thing the client does itself is the live crosshair
 * (swayAt is public), which never affects the result.
 */
import { fromWire } from '@beta-gamer/archery';
import type { ArcheryEvent, ArcheryState, ShotInput, ShotResult } from '@beta-gamer/archery';

export interface SeatPlayer { id: string; username: string; elo?: number }
export type Phase = 'connecting' | 'waiting' | 'playing' | 'over' | 'closed';
export type WaitingKind = 'queue' | 'host' | 'join' | 'hosted' | 'left';
export type JoinProblem = 'not_found' | 'full' | 'started' | 'wrong_game';

export interface ShotView {
  /** Counts up for every shot shown, so the animation restarts for each one. */
  seq: number;
  player: string;
  auto: boolean;
  secretSeed: number;
  input: ShotInput;
  result: ShotResult;
}

export interface Outcome { winnerId: string | null; reason: string; totals: Record<string, number> }

export interface ClientState {
  role: 'player' | 'spectator';
  playerId: string;
  phase: Phase;
  connected: boolean;
  resuming: boolean;
  waiting: { kind: WaitingKind; roomCode?: string; joinProblem?: JoinProblem } | null;
  roomCode: string | null;
  roomId: string | null;
  players: SeatPlayer[];
  match: ArcheryState | null;
  lastShot: ShotView | null;
  shotSeq: number;
  outcome: Outcome | null;
  offlinePlayers: string[];
  spectators: number;
  notice: string | null;
  fatal: { code: string; message: string } | null;
}

export function initialClientState(init: { playerId: string; role: 'player' | 'spectator'; roomCode?: string | null }): ClientState {
  return {
    role: init.role, playerId: init.playerId, phase: 'connecting', connected: false, resuming: false, waiting: null,
    roomCode: init.roomCode ?? null, roomId: null, players: [], match: null, lastShot: null, shotSeq: 0, outcome: null,
    offlinePlayers: [], spectators: 0, notice: null, fatal: null,
  };
}

export interface StartedPayload { roomId: string; players: SeatPlayer[]; state: unknown; events?: ArcheryEvent[] }
export interface UpdatePayload { events: ArcheryEvent[]; state: unknown }
export interface GameOverPayload { winner?: string | null; winners?: string[]; totals?: Record<string, number>; reason?: string }

export type Action =
  | { type: 'connected' }
  | { type: 'disconnected' }
  | { type: 'connect_error'; code?: string; message: string }
  | { type: 'waiting'; kind: WaitingKind; roomCode?: string }
  | { type: 'room_created'; roomId: string; roomCode: string }
  | { type: 'started'; payload: StartedPayload }
  | { type: 'resumed'; payload: { roomId: string; players: SeatPlayer[]; state: unknown } }
  | { type: 'resume_failed' }
  | { type: 'spectating'; payload: { roomId: string; players: SeatPlayer[]; state: unknown; spectatorCount?: number } }
  | { type: 'update'; payload: UpdatePayload }
  | { type: 'game_over'; payload: GameOverPayload }
  | { type: 'peer_offline'; playerId: string }
  | { type: 'peer_online'; playerId: string }
  | { type: 'spectator_count'; count: number }
  | { type: 'server_error'; message: string; code?: string }
  | { type: 'notice'; message: string | null };

function seats(raw: unknown): SeatPlayer[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object' && typeof (p as any).id === 'string')
    .map((p) => ({ id: p.id as string, username: typeof p.username === 'string' && p.username ? p.username : 'Player', elo: typeof p.elo === 'number' ? p.elo : undefined }));
}

function shotOf(events: ArcheryEvent[] | undefined): Omit<ShotView, 'seq'> | null {
  if (!events) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === 'shot_resolved') return { player: e.player, auto: e.auto, secretSeed: e.secretSeed, input: e.input, result: e.result };
  }
  return null;
}

const ERROR_FATAL: Record<string, string> = {
  TOKEN_EXPIRED: 'This link has expired. Go back to the app and open the game again to get a fresh one.',
  TOKEN_INVALID: 'This link is not valid.',
};

export function reduce(state: ClientState, action: Action): ClientState {
  switch (action.type) {
    case 'connected': return { ...state, connected: true, resuming: true, notice: null };
    case 'disconnected': return { ...state, connected: false };
    case 'connect_error': {
      const known = action.code ? ERROR_FATAL[action.code] : undefined;
      if (known) return { ...state, phase: 'closed', connected: false, fatal: { code: action.code!, message: known } };
      if (/unauthorized/i.test(action.message)) return { ...state, phase: 'closed', connected: false, fatal: { code: 'UNAUTHORIZED', message: 'This link is not valid for archery.' } };
      return { ...state, connected: false };
    }
    case 'waiting':
      return { ...state, phase: 'waiting', resuming: false, waiting: { kind: action.kind, roomCode: action.roomCode ?? state.roomCode ?? undefined }, notice: null };
    case 'room_created':
      return { ...state, roomId: action.roomId, roomCode: action.roomCode, phase: 'waiting', waiting: { kind: 'host', roomCode: action.roomCode } };
    case 'started': {
      const m = fromWire(action.payload.state);
      if (!m) return { ...state, notice: 'The server sent a match this page cannot read.' };
      const first = shotOf(action.payload.events);
      return {
        ...state, phase: m.phase === 'resolved' ? 'over' : 'playing', resuming: false, waiting: null, roomId: action.payload.roomId,
        players: seats(action.payload.players), match: m, lastShot: first ? { ...first, seq: state.shotSeq + 1 } : null,
        shotSeq: first ? state.shotSeq + 1 : state.shotSeq, outcome: null, notice: null,
      };
    }
    case 'resumed': {
      const m = fromWire(action.payload.state);
      if (!m) return { ...state, resuming: false };
      return {
        ...state, phase: m.phase === 'resolved' ? 'over' : 'playing', resuming: false, waiting: null, roomId: action.payload.roomId,
        players: seats(action.payload.players), match: m, lastShot: null, notice: null,
      };
    }
    case 'resume_failed': return { ...state, resuming: false };
    case 'spectating': {
      const m = fromWire(action.payload.state);
      if (!m) return state;
      return {
        ...state, phase: m.phase === 'resolved' ? 'over' : 'playing', waiting: null, roomId: action.payload.roomId, players: seats(action.payload.players),
        match: m, spectators: action.payload.spectatorCount ?? state.spectators,
      };
    }
    case 'update': {
      const m = fromWire(action.payload.state);
      if (!m) return state;
      // A snapshot older than what we already hold (fewer shots) is stale: ignore it.
      if (state.match && m.history.length < state.match.history.length) return state;
      const shot = shotOf(action.payload.events);
      const seq = shot ? state.shotSeq + 1 : state.shotSeq;
      return { ...state, match: m, phase: m.phase === 'resolved' && state.phase !== 'over' ? state.phase : state.phase, lastShot: shot ? { ...shot, seq } : state.lastShot, shotSeq: seq, notice: null };
    }
    case 'game_over': {
      const p = action.payload;
      const totals = p.totals ?? (state.match ? { [state.match.players[0]]: state.match.scores[0], [state.match.players[1]]: state.match.scores[1] } : {});
      return { ...state, phase: 'over', outcome: { winnerId: p.winner ?? null, reason: p.reason ?? 'game_over', totals } };
    }
    case 'peer_offline': return state.offlinePlayers.includes(action.playerId) ? state : { ...state, offlinePlayers: [...state.offlinePlayers, action.playerId] };
    case 'peer_online': return { ...state, offlinePlayers: state.offlinePlayers.filter((id) => id !== action.playerId) };
    case 'spectator_count': return { ...state, spectators: action.count };
    case 'server_error': {
      const msg = action.message;
      if (state.phase === 'waiting' && state.waiting?.kind === 'join') {
        if (/not found/i.test(msg)) return { ...state, waiting: { ...state.waiting, joinProblem: 'not_found' } };
        if (/full/i.test(msg)) return { ...state, waiting: { ...state.waiting, joinProblem: 'full' } };
        if (/already started/i.test(msg)) return { ...state, waiting: { ...state.waiting, joinProblem: 'started' } };
        if (/wrong game/i.test(msg)) return { ...state, waiting: { ...state.waiting, joinProblem: 'wrong_game' } };
      }
      if (/session already (ended|active)/i.test(msg)) return { ...state, phase: 'closed', fatal: { code: 'SESSION', message: msg } };
      return { ...state, notice: msg };
    }
    case 'notice': return { ...state, notice: action.message };
  }
}

// ── Derived facts for the view ──────────────────────────────────────────────────────────────────

export function myIndex(s: ClientState): 0 | 1 | -1 {
  const m = s.match;
  if (!m || s.role !== 'player') return -1;
  return m.players[0] === s.playerId ? 0 : m.players[1] === s.playerId ? 1 : -1;
}
export function nameOf(s: ClientState, id: string): string {
  return s.players.find((p) => p.id === id)?.username ?? 'Player';
}
export function isMyTurn(s: ClientState): boolean {
  const m = s.match;
  return !!m && m.phase !== 'resolved' && myIndex(s) === m.turn;
}
export function verdictFor(s: ClientState): 'win' | 'lose' | 'draw' | 'watching' {
  if (s.role !== 'player') return 'watching';
  const w = s.outcome ? s.outcome.winnerId : s.match?.winner ?? null;
  if (w === null) return 'draw';
  return w === s.playerId ? 'win' : 'lose';
}
export function reasonText(reason: string): string {
  switch (reason) {
    case 'forfeit': return 'Forfeit (missed too many shots in a row, or left)';
    case 'draw': return 'Still level after the shoot-out limit';
    case 'disconnect': return 'Opponent disconnected';
    case 'game_over': return 'All ends shot';
    default: return reason.replace(/_/g, ' ');
  }
}
/** "from your left" / "toward the target" etc. for a wind blowing toward `dirDeg` (0 = toward the target, 90 = to the right). */
export function windWords(speed: number, dirDeg: number): string {
  if (speed < 0.05) return 'No wind';
  const d = ((dirDeg % 360) + 360) % 360;
  const names = ['tailwind (pushing it on)', 'from your left', 'headwind (slowing it)', 'from your right'];
  const i = Math.floor(((d + 45) % 360) / 90); // sectors centred on 0, 90, 180, 270
  return `${speed.toFixed(1)} m/s, ${names[i]}`;
}
