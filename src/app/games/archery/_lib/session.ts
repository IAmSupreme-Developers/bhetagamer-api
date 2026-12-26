/**
 * Owns the socket for one archery page: connects with the session token, performs the entry the token is for
 * (queue / host a room / join a room / wait for a hosted match / spectate), forwards `ready` and shots, and feeds every
 * server event into the pure reducer in ./machine. No React in here and the socket is injected, so it runs under
 * node:test with a fake socket.
 */
import type { ShotInput } from '@beta-gamer/archery';
import { Action, ClientState, initialClientState, reduce } from './machine';
import type { Controller } from './controller';
import { Entry, TokenClaims, displayNameFor, entryFor } from './token';

export interface SocketLike {
  connected: boolean;
  on(event: string, listener: (...args: any[]) => void): unknown;
  emit(event: string, ...args: any[]): unknown;
  connect(): unknown;
  disconnect(): unknown;
}

export interface SessionOptions {
  claims: TokenClaims;
  spectateRoomId?: string | null;
  createSocket: () => SocketLike;
  joinRetryMs?: number;
  joinRetries?: number;
}

type Listener = () => void;

export class ArcherySession implements Controller {
  private readonly claims: TokenClaims;
  private readonly spectateRoomId: string | null;
  private readonly createSocket: () => SocketLike;
  private readonly joinRetryMs: number;
  private readonly joinRetries: number;
  private readonly entry: Entry;
  private state: ClientState;
  private socket: SocketLike | null = null;
  private listeners = new Set<Listener>();
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private joinAttempts = 0;
  private stopped = true;
  private hasRun = false;

  constructor(o: SessionOptions) {
    this.claims = o.claims;
    this.spectateRoomId = o.spectateRoomId ?? null;
    this.createSocket = o.createSocket;
    this.joinRetryMs = o.joinRetryMs ?? 2000;
    this.joinRetries = o.joinRetries ?? 8;
    this.entry = entryFor(o.claims);
    this.state = initialClientState({ playerId: o.claims.playerId, role: o.claims.role, roomCode: o.claims.roomCode });
    if (this.entry.kind === 'unsupported') {
      this.state = { ...this.state, phase: 'closed', fatal: { code: 'UNSUPPORTED', message: this.entry.reason } };
    } else if (this.entry.kind === 'spectate' && !this.spectateRoomId) {
      this.state = { ...this.state, phase: 'closed', fatal: { code: 'MISSING_ROOM', message: 'To watch a match, open the link with the room id: …/games/archery/<token>?room=<roomId>.' } };
    }
  }

  getState = (): ClientState => this.state;
  subscribe = (l: Listener): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };

  private dispatch(a: Action): void {
    const next = reduce(this.state, a);
    if (next === this.state) return;
    this.state = next;
    this.listeners.forEach((l) => l());
  }

  start(): void {
    if (!this.stopped || this.state.fatal) return;
    this.stopped = false;
    if (this.hasRun) {
      this.state = initialClientState({ playerId: this.claims.playerId, role: this.claims.role, roomCode: this.claims.roomCode });
      this.listeners.forEach((l) => l());
    }
    this.hasRun = true;
    const socket = this.createSocket();
    this.socket = socket;
    this.bind(socket);
    socket.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearJoinTimer();
    const socket = this.socket;
    this.socket = null;
    socket?.disconnect();
  }

  private bind(socket: SocketLike): void {
    const on = (event: string, fn: (...args: any[]) => void) => socket.on(event, (...args: any[]) => { if (this.socket === socket) fn(...args); });
    const c = this.claims;

    on('connect', () => {
      this.dispatch({ type: 'connected' });
      if (c.role === 'player') socket.emit('game:reconnect', { playerId: c.playerId });
      else this.enter();
    });
    on('disconnect', (reason: string) => {
      this.dispatch({ type: 'disconnected' });
      if (reason === 'io server disconnect') this.socket?.connect();
    });
    on('connect_error', (err: { message?: string; data?: { code?: string } }) => {
      this.dispatch({ type: 'connect_error', code: err?.data?.code, message: String(err?.message ?? '') });
      if (this.state.fatal) this.halt();
    });

    on('game:reconnected', (p) => this.dispatch({ type: 'resumed', payload: p }));
    on('game:reconnect:failed', () => {
      const wasPlaying = this.state.phase === 'playing';
      this.dispatch({ type: 'resume_failed' });
      if (wasPlaying) { this.halt(); return; }
      this.enter();
    });
    on('game:started', (p) => { this.clearJoinTimer(); this.dispatch({ type: 'started', payload: p }); });
    on('game:spectate:joined', (p) => this.dispatch({ type: 'spectating', payload: p }));
    on('spectators:count', (p: { count: number }) => this.dispatch({ type: 'spectator_count', count: p.count }));
    on('private:created', (p: { roomId: string; roomCode: string }) => this.dispatch({ type: 'room_created', roomId: p.roomId, roomCode: p.roomCode }));
    on('matchmaking:left', () => this.dispatch({ type: 'waiting', kind: 'left' }));

    on('archery:update', (p) => this.dispatch({ type: 'update', payload: p }));
    on('game:over', (p) => { this.clearJoinTimer(); this.dispatch({ type: 'game_over', payload: p ?? {} }); });
    on('player:disconnected', (p: { playerId?: string }) => { if (p?.playerId) this.dispatch({ type: 'peer_offline', playerId: p.playerId }); });
    on('player:reconnected', (p: { playerId?: string }) => { if (p?.playerId) this.dispatch({ type: 'peer_online', playerId: p.playerId }); });

    on('error', (p: { message?: string; code?: string }) => {
      if (p?.message === 'Reconnection failed') return;
      this.dispatch({ type: 'server_error', message: String(p?.message ?? 'Something went wrong.'), code: p?.code });
      if (this.state.fatal) { this.halt(); return; }
      if (this.state.waiting?.kind === 'join' && this.state.waiting.joinProblem === 'not_found') this.scheduleJoinRetry();
    });
  }

  private halt(): void {
    this.clearJoinTimer();
    const socket = this.socket;
    this.socket = null;
    this.stopped = true;
    socket?.disconnect();
  }

  private enter(): void {
    const socket = this.socket;
    if (!socket) return;
    const c = this.claims;
    const identity = { username: displayNameFor(c), playerId: c.playerId, sessionId: c.sessionId };
    switch (this.entry.kind) {
      case 'spectate':
        if (this.spectateRoomId) socket.emit('game:spectate', { roomId: this.spectateRoomId, username: identity.username });
        return;
      case 'queue':
        this.dispatch({ type: 'waiting', kind: 'queue' });
        socket.emit('matchmaking:join', identity);
        return;
      case 'host':
        this.dispatch({ type: 'waiting', kind: 'host', roomCode: this.entry.roomCode });
        socket.emit('hosted:create', identity);
        return;
      case 'join':
        this.dispatch({ type: 'waiting', kind: 'join', roomCode: this.entry.roomCode });
        this.joinAttempts = 0;
        this.emitJoin();
        return;
      case 'hosted':
        this.dispatch({ type: 'waiting', kind: 'hosted' });
        return;
      case 'unsupported':
        return;
    }
  }

  private emitJoin(): void {
    if (this.entry.kind !== 'join' || !this.socket) return;
    const c = this.claims;
    this.socket.emit('private:join', { username: displayNameFor(c), playerId: c.playerId, roomCode: this.entry.roomCode, sessionId: c.sessionId });
  }

  private scheduleJoinRetry(): void {
    if (this.joinTimer || this.joinAttempts >= this.joinRetries) return;
    this.joinAttempts++;
    this.joinTimer = setTimeout(() => {
      this.joinTimer = null;
      if (this.stopped || this.state.phase !== 'waiting' || this.state.waiting?.kind !== 'join') return;
      this.dispatch({ type: 'waiting', kind: 'join', roomCode: this.entry.kind === 'join' ? this.entry.roomCode : undefined });
      this.emitJoin();
    }, this.joinRetryMs);
  }

  // ── Actions from the UI ──────────────────────────────────────────────────────────────────────

  /** The next shooter is ready. The server decides if it is allowed yet (minimum pause). */
  ready = (): void => {
    const s = this.state;
    if (s.phase !== 'playing' || s.role !== 'player' || !s.roomId || !this.socket) return;
    this.socket.emit('archery:ready', { roomId: s.roomId, playerId: s.playerId });
  };

  /** Release the arrow. Only the inputs are sent: where it lands is the server's business. */
  shoot = (input: ShotInput): void => {
    const s = this.state;
    if (s.phase !== 'playing' || s.role !== 'player' || !s.roomId || !this.socket) return;
    this.socket.emit('archery:shoot', { roomId: s.roomId, playerId: s.playerId, ...input });
  };

  leaveQueue = (): void => {
    if (this.state.waiting?.kind !== 'queue' || !this.socket) return;
    this.socket.emit('matchmaking:leave', { playerId: this.claims.playerId });
  };
  findMatch = (): void => { if (this.state.waiting?.kind === 'left') this.enter(); };
  retryJoin = (): void => { if (this.entry.kind !== 'join') return; this.clearJoinTimer(); this.enter(); };
  dismissNotice = (): void => this.dispatch({ type: 'notice', message: null });

  private clearJoinTimer(): void { if (this.joinTimer) { clearTimeout(this.joinTimer); this.joinTimer = null; } }
}
