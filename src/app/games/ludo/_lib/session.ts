/**
 * Owns the socket for one Ludo page: connects with the session token, performs the right entry for the token
 * (queue / host a room / join a room / wait for a hosted match / spectate), forwards rolls and moves, and feeds
 * every server event into the pure reducer in ./machine.
 *
 * No React in here, and the socket is injected, so it runs under node:test with a fake socket
 * (test/ludo-client-session.test.ts). The React hook is a thin subscription on top (./useSession.ts).
 */
import { Action, ClientState, initialClientState, moveBlocker, reduce, rollBlocker } from './machine';
import { Entry, TokenClaims, displayNameFor, entryFor } from './token';

/** The part of a socket.io client socket this controller uses. */
export interface SocketLike {
  connected: boolean;
  on(event: string, listener: (...args: any[]) => void): unknown;
  emit(event: string, ...args: any[]): unknown;
  connect(): unknown;
  disconnect(): unknown;
}

export interface SessionOptions {
  claims: TokenClaims;
  /** Room id to watch. Spectator tokens need it (it is the roomId from GET /v1/rooms, not part of the token). */
  spectateRoomId?: string | null;
  createSocket: () => SocketLike;
  now?: () => number;
  /** How long a sent roll or move may stay unanswered before it is rolled back. */
  pendingTimeoutMs?: number;
  /** Joining a private room before the host has created it: how often, and how many times, to try again. */
  joinRetryMs?: number;
  joinRetries?: number;
}

type Listener = () => void;

export class LudoSession {
  private readonly opts: Required<Omit<SessionOptions, 'spectateRoomId'>> & { spectateRoomId: string | null };
  private readonly entry: Entry;
  private state: ClientState;
  private socket: SocketLike | null = null;
  private listeners = new Set<Listener>();
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private joinAttempts = 0;
  private stopped = true;
  private hasRun = false;

  constructor(options: SessionOptions) {
    this.opts = {
      claims: options.claims,
      spectateRoomId: options.spectateRoomId ?? null,
      createSocket: options.createSocket,
      now: options.now ?? (() => Date.now()),
      pendingTimeoutMs: options.pendingTimeoutMs ?? 5000,
      joinRetryMs: options.joinRetryMs ?? 2000,
      joinRetries: options.joinRetries ?? 8,
    };
    this.entry = entryFor(options.claims);
    this.state = initialClientState({ playerId: options.claims.playerId, role: options.claims.role, roomCode: options.claims.roomCode });
    if (this.entry.kind === 'unsupported') {
      this.state = { ...this.state, phase: 'closed', fatal: { code: 'UNSUPPORTED', message: this.entry.reason } };
    } else if (this.entry.kind === 'spectate' && !this.opts.spectateRoomId) {
      this.state = { ...this.state, phase: 'closed', fatal: { code: 'MISSING_ROOM', message: 'To watch a match, open the link with the room id: …/games/ludo/<token>?room=<roomId>.' } };
    }
  }

  // ── Store ──────────────────────────────────────────────────────────────────────────────────────

  getState = (): ClientState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private dispatch(action: Action): void {
    const next = reduce(this.state, action);
    if (next === this.state) return;
    this.state = next;
    this.listeners.forEach((l) => l());
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────────────────────────

  start(): void {
    if (!this.stopped || this.state.fatal) return;
    this.stopped = false;
    if (this.hasRun) {
      // Started again after a stop (React StrictMode mounts, unmounts and mounts): begin from a clean slate.
      const c = this.opts.claims;
      this.state = initialClientState({ playerId: c.playerId, role: c.role, roomCode: c.roomCode });
      this.listeners.forEach((l) => l());
    }
    this.hasRun = true;
    const socket = this.opts.createSocket();
    this.socket = socket;
    this.bind(socket);
    socket.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearPendingTimer();
    this.clearJoinTimer();
    const socket = this.socket;
    this.socket = null;
    socket?.disconnect();
  }

  private bind(socket: SocketLike): void {
    // Every handler ignores events from a socket that has since been replaced or stopped (React StrictMode mounts twice).
    const on = (event: string, fn: (...args: any[]) => void) => socket.on(event, (...args: any[]) => { if (this.socket === socket) fn(...args); });
    const c = this.opts.claims;

    on('connect', () => {
      this.dispatch({ type: 'connected' });
      if (c.role === 'player') {
        // First ask for our seat back: a page reload or a dropped connection in the middle of a match lands here.
        socket.emit('game:reconnect', { playerId: c.playerId });
      } else {
        this.enter();
      }
    });

    on('disconnect', (reason: string) => {
      this.clearPendingTimer();
      this.dispatch({ type: 'disconnected' });
      // socket.io does not retry when the server itself closed the connection.
      if (reason === 'io server disconnect') this.socket?.connect();
    });

    on('connect_error', (err: { message?: string; data?: { code?: string } }) => {
      this.dispatch({ type: 'connect_error', code: err?.data?.code, message: String(err?.message ?? '') });
      if (this.state.fatal) this.halt();
    });

    on('game:reconnected', (p) => this.dispatch({ type: 'resumed', payload: p, at: this.opts.now() }));

    on('game:reconnect:failed', () => {
      const wasPlaying = this.state.phase === 'playing';
      this.dispatch({ type: 'resume_failed' });
      if (wasPlaying) { this.halt(); return; }
      this.enter(); // not in a match: do what this token is for
    });

    on('game:started', (p) => { this.clearJoinTimer(); this.dispatch({ type: 'started', payload: p, at: this.opts.now() }); });
    on('game:spectate:joined', (p) => this.dispatch({ type: 'spectating', payload: p, at: this.opts.now() }));
    on('spectators:count', (p: { count: number }) => this.dispatch({ type: 'spectator_count', count: p.count }));

    on('private:created', (p: { roomId: string; roomCode: string }) => this.dispatch({ type: 'room_created', roomId: p.roomId, roomCode: p.roomCode }));
    on('matchmaking:left', () => this.dispatch({ type: 'waiting', kind: 'left' }));

    on('ludo:rolled', (p) => { this.clearPendingTimerFor('roll'); this.dispatch({ type: 'rolled', payload: p }); });
    on('ludo:moved', (p) => { this.clearPendingTimerFor('move'); this.dispatch({ type: 'moved', payload: p }); });
    // The server's clock for whoever must act now (a deadline in server time). The page counts down from it by itself.
    on('ludo:turn_clock', (p) => this.dispatch({ type: 'turn_clock', payload: p, at: this.opts.now() }));
    on('ludo:phase', (p: { name?: string }) => { if (typeof p?.name === 'string') this.dispatch({ type: 'phase', name: p.name }); });
    on('ludo:player_forfeited', (p) => this.dispatch({ type: 'forfeited', payload: p }));

    on('game:over', (p) => {
      this.clearPendingTimer();
      this.clearJoinTimer();
      this.dispatch({ type: 'game_over', payload: p ?? {} });
    });

    on('ludo:afk_warning', (p) => this.dispatch({ type: 'afk_warning', payload: p, at: this.opts.now() }));
    on('player:disconnected', (p: { playerId?: string }) => { if (p?.playerId) this.dispatch({ type: 'peer_offline', playerId: p.playerId }); });
    on('player:reconnected', (p: { playerId?: string }) => { if (p?.playerId) this.dispatch({ type: 'peer_online', playerId: p.playerId }); });

    on('error', (p: { message?: string; code?: string }) => {
      // Sent right after game:reconnect:failed, which already said everything; on a fresh visit it is not news.
      if (p?.message === 'Reconnection failed') return;
      const hadPending = this.state.pending !== null;
      this.dispatch({ type: 'server_error', message: String(p?.message ?? 'Something went wrong.'), code: p?.code });
      if (hadPending && this.state.pending === null) this.clearPendingTimer();
      if (this.state.fatal) { this.halt(); return; }
      if (this.state.waiting?.kind === 'join' && this.state.waiting.joinProblem === 'not_found') this.scheduleJoinRetry();
    });
  }

  /** A fatal problem: nothing more will work with this token, so stop the socket (and its retries). */
  private halt(): void {
    this.clearPendingTimer();
    this.clearJoinTimer();
    const socket = this.socket;
    this.socket = null;
    this.stopped = true;
    socket?.disconnect();
  }

  // ── What this token is for ─────────────────────────────────────────────────────────────────────

  private enter(): void {
    const socket = this.socket;
    if (!socket) return;
    const c = this.opts.claims;
    const username = displayNameFor(c);
    const identity = { username, playerId: c.playerId, sessionId: c.sessionId };

    switch (this.entry.kind) {
      case 'spectate':
        if (this.opts.spectateRoomId) socket.emit('game:spectate', { roomId: this.opts.spectateRoomId, username });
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
        // The tenant's backend forms the match; being connected is all that is needed.
        this.dispatch({ type: 'waiting', kind: 'hosted' });
        return;
      case 'unsupported':
        return;
    }
  }

  private emitJoin(): void {
    if (this.entry.kind !== 'join' || !this.socket) return;
    const c = this.opts.claims;
    this.socket.emit('private:join', { username: displayNameFor(c), playerId: c.playerId, roomCode: this.entry.roomCode, sessionId: c.sessionId });
  }

  /** The joiner may open the link a moment before the host's page has created the room. */
  private scheduleJoinRetry(): void {
    if (this.joinTimer || this.joinAttempts >= this.opts.joinRetries) return;
    this.joinAttempts++;
    this.joinTimer = setTimeout(() => {
      this.joinTimer = null;
      if (this.stopped || this.state.phase !== 'waiting' || this.state.waiting?.kind !== 'join') return;
      this.dispatch({ type: 'waiting', kind: 'join', roomCode: this.entry.kind === 'join' ? this.entry.roomCode : undefined });
      this.emitJoin();
    }, this.opts.joinRetryMs);
  }

  // ── Actions from the UI ────────────────────────────────────────────────────────────────────────

  /** The roll button. The server rolls the die; the package only decides whether a roll is allowed right now. */
  roll = (): void => {
    const socket = this.socket;
    const s = this.state;
    const blocked = rollBlocker(s);
    if (blocked) { this.dispatch({ type: 'notice', message: blocked }); return; }
    if (!socket || !s.roomId) return;
    this.dispatch({ type: 'roll_request' });
    socket.emit('ludo:roll', { roomId: s.roomId, playerId: s.playerId });
    this.armPendingTimer();
  };

  /**
   * Click on a token: if the shared rules allow it, draw the move at once and send it. If they do not, nothing is
   * sent and the player is told why (this is the local check a server round trip would otherwise make).
   */
  move = (tokenId: string): void => {
    const socket = this.socket;
    const before = this.state;
    const blocked = moveBlocker(before, tokenId);
    if (blocked) { this.dispatch({ type: 'notice', message: blocked }); return; }
    this.dispatch({ type: 'move_request', tokenId });
    if (!socket || !before.roomId) {
      this.dispatch({ type: 'pending_timeout' }); // no room to send to: undo the drawn move
      return;
    }
    socket.emit('ludo:move', { roomId: before.roomId, playerId: before.playerId, tokenId });
    this.armPendingTimer();
  };

  leaveQueue = (): void => {
    if (this.state.waiting?.kind !== 'queue' || !this.socket) return;
    this.socket.emit('matchmaking:leave', { playerId: this.opts.claims.playerId });
  };

  /** After leaving the queue: look for a match again. */
  findMatch = (): void => {
    if (this.state.waiting?.kind !== 'left') return;
    this.enter();
  };

  /** After a join gave up: try the room again. */
  retryJoin = (): void => {
    if (this.entry.kind !== 'join') return;
    this.clearJoinTimer();
    this.enter();
  };

  dismissNotice = (): void => this.dispatch({ type: 'notice', message: null });

  private armPendingTimer(): void {
    this.clearPendingTimer();
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      this.dispatch({ type: 'pending_timeout' });
    }, this.opts.pendingTimeoutMs);
  }
  /** The server answered: stop the timeout if what was waiting is the kind of thing that was answered. */
  private clearPendingTimerFor(kind: 'roll' | 'move'): void {
    if (this.state.pending && this.state.pending.kind !== kind) return; // an answer to someone else's action
    this.clearPendingTimer();
  }
  private clearPendingTimer(): void {
    if (this.pendingTimer) { clearTimeout(this.pendingTimer); this.pendingTimer = null; }
  }
  private clearJoinTimer(): void {
    if (this.joinTimer) { clearTimeout(this.joinTimer); this.joinTimer = null; }
  }
}
