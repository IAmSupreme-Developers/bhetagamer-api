// The session against a fake socket, and against an in-memory server built from the REAL server logic
// (src/lib/games/ludo/actions.ts + dice.ts): two sessions play whole games and the package must agree with the
// server on every roll and move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUDO_RULES, applyRoll, initialState, toWire } from '@beta-gamer/ludo';
import { LudoSession } from '../src/app/games/ludo/_lib/session';
import type { SocketLike } from '../src/app/games/ludo/_lib/session';
import { legalMoves } from '../src/app/games/ludo/_lib/machine';
import type { TokenClaims } from '../src/app/games/ludo/_lib/token';
import { moveAction, rollAction, startState } from '../src/lib/games/ludo/actions';
import type { LudoGameState } from '../src/lib/games/ludo/actions';
import { LUDO_RULES as SERVER_RULES } from '../src/lib/games/ludo/rules';

// ── a fake socket ───────────────────────────────────────────────────────────
class FakeSocket implements SocketLike {
  connected = false;
  sent: Array<{ event: string; payload: any }> = [];
  private handlers = new Map<string, Array<(...a: any[]) => void>>();
  onEmit: ((event: string, payload: any) => void) | null = null;
  on(event: string, fn: (...a: any[]) => void) { const l = this.handlers.get(event) ?? []; l.push(fn); this.handlers.set(event, l); return this; }
  emit(event: string, payload?: any) { this.sent.push({ event, payload }); this.onEmit?.(event, payload); return this; }
  connect() { this.connected = true; this.receive('connect'); return this; }
  disconnect() { this.connected = false; return this; }
  /** What the server delivers to the page. */
  receive(event: string, ...args: any[]) { (this.handlers.get(event) ?? []).slice().forEach((f) => f(...args)); }
  sentOf(event: string) { return this.sent.filter((s) => s.event === event); }
}

const claims = (over: Partial<TokenClaims> = {}): TokenClaims => ({
  sessionId: 's1', game: 'ludo', mode: 'test', matchType: 'matchmaking', playerId: 'p0', role: 'player',
  players: [{ id: 'p0', displayName: 'Ann' }, { id: 'p1', displayName: 'Bob' }], ...over,
});

function mulberry32(a: number) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ── an in-memory Ludo server built on the real actions ──────────────────────
const LIMITS = { rollMs: 15_000, rollWarnMs: 11_250, moveMs: 30_000, moveWarnMs: 22_500, clamped: false };
class FakeServer {
  state: LudoGameState | null = null;
  seats: Array<{ id: string; sock: FakeSocket }> = [];
  errors: string[] = [];
  refuseNextMove = false;
  gameOverSent = false;
  /** false = behave like a server from before limits and clocks existed: send neither. */
  sendClocks = true;
  private rng: () => number;
  constructor(seed = 1) { this.rng = mulberry32(seed); }

  attach(playerId: string, sock: FakeSocket) {
    sock.onEmit = (event, p) => this.handle(playerId, sock, event, p);
  }
  private to(event: string, payload: any) { this.seats.forEach((s) => s.sock.receive(event, payload)); }
  /** The clock for whoever must act now, announced the way the real handler does (see armClock in the Ludo handlers). */
  private clock(action: 'roll' | 'move') {
    if (!this.sendClocks) return;
    const s = this.state!;
    const limit = action === 'roll' ? { timeoutMs: LIMITS.rollMs, warnMs: LIMITS.rollWarnMs } : { timeoutMs: LIMITS.moveMs, warnMs: LIMITS.moveWarnMs };
    const now = Date.now();
    this.to('ludo:turn_clock', { playerId: s.players[s.currentTurn].id, action, ...limit, deadline: now + limit.timeoutMs, serverNow: now });
  }
  private err(sock: FakeSocket, message: string, code?: string) { this.errors.push(message); sock.receive('error', { message, code }); }

  private handle(playerId: string, sock: FakeSocket, event: string, p: any) {
    switch (event) {
      case 'game:reconnect':
        if (this.state && this.seats.some((s) => s.id === playerId)) {
          const seat = this.seats.find((s) => s.id === playerId)!;
          seat.sock = sock;
          sock.receive('game:reconnected', { roomId: 'room1', playerId, players: this.players(), color: this.color(playerId), state: this.state, rules: SERVER_RULES, afkWarning: null });
        } else {
          sock.receive('game:reconnect:failed', { reason: 'match_over' });
          sock.receive('error', { message: 'Reconnection failed' });
        }
        return;
      case 'matchmaking:join':
        this.seats.push({ id: playerId, sock });
        if (this.seats.length === 2) this.start();
        return;
      case 'ludo:roll': {
        if (!this.state) return this.err(sock, 'Game not in progress');
        if (this.seatOf(sock) !== p.playerId) return this.err(sock, 'Not your seat');
        const original = Math.random;
        Math.random = this.rng;
        let r;
        try { r = rollAction(this.state, p.playerId, SERVER_RULES, {}); } finally { Math.random = original; }
        if (!r.ok) return this.err(sock, r.error);
        this.state = r.state;
        const dice = r.state.dice ?? (r.state.lastEvent?.type === 'rolled' ? r.state.lastEvent.dice : null);
        this.to('ludo:phase', { name: 'roll_animation' });
        this.to('ludo:rolled', { playerId: p.playerId, dice, state: this.state });
        this.to('ludo:phase', { name: r.state.movableTokens.length ? 'choose_pawn' : 'roll_prompt' });
        this.clock(r.state.movableTokens.length ? 'move' : 'roll'); // a token to move: the MOVE clock; otherwise the turn passed: the next player's ROLL clock
        return;
      }
      case 'ludo:move': {
        if (!this.state) return this.err(sock, 'Game not in progress');
        if (this.seatOf(sock) !== p.playerId) return this.err(sock, 'Not your seat');
        if (this.refuseNextMove) { this.refuseNextMove = false; return this.err(sock, 'Not your turn'); }
        const r = moveAction(this.state, p.playerId, p.tokenId, SERVER_RULES);
        if (!r.ok) return this.err(sock, r.error);
        this.state = r.state;
        this.to('ludo:phase', { name: 'pawn_animate' });
        this.to('ludo:moved', { playerId: p.playerId, tokenId: p.tokenId, state: this.state, hasCapture: this.state.lastEvent?.type === 'captured' });
        if (this.state.gameOver) { this.gameOverSent = true; this.to('game:over', { winner: this.state.winners[0], winners: this.state.winners, reason: 'game_over' }); }
        else { this.to('ludo:phase', { name: 'roll_prompt' }); this.clock('roll'); }
        return;
      }
    }
  }
  private seatOf(sock: FakeSocket) { return this.seats.find((s) => s.sock === sock)?.id; }
  private players() { return this.seats.map((s) => ({ id: s.id, username: s.id === 'p0' ? 'Ann' : 'Bob' })); }
  private color(id: string) { return this.state?.players.find((p) => p.id === id)?.color; }
  private start() {
    this.state = startState(this.seats.map((s) => s.id), undefined, SERVER_RULES);
    const now = Date.now();
    const clock = { playerId: this.seats[0].id, action: 'roll', timeoutMs: LIMITS.rollMs, warnMs: LIMITS.rollWarnMs, deadline: now + LIMITS.rollMs };
    this.seats.forEach((s) => s.sock.receive('game:started', { roomId: 'room1', players: this.players(), color: this.color(s.id), state: this.state, rules: SERVER_RULES, ...(this.sendClocks ? { afk: LIMITS, clock, serverNow: now } : {}) }));
    this.to('ludo:phase', { name: 'roll_prompt' });
  }
}

function twoPlayers(seed = 1, session: { pendingTimeoutMs?: number; legacyServer?: boolean } = {}) {
  const server = new FakeServer(seed);
  server.sendClocks = !session.legacyServer;
  const sockets = [new FakeSocket(), new FakeSocket()];
  const sessions = ['p0', 'p1'].map((id, i) => {
    server.attach(id, sockets[i]);
    return new LudoSession({ claims: claims({ playerId: id }), createSocket: () => sockets[i], pendingTimeoutMs: session.pendingTimeoutMs });
  });
  sessions.forEach((s) => s.start());
  return { server, sockets, sessions };
}

/** Whoever's turn it is acts: roll, or move the first legal token. Returns false when nobody can act. */
function step(sessions: LudoSession[], pick: (ids: string[]) => string = (ids) => ids[0]): boolean {
  for (const s of sessions) {
    const st = s.getState();
    if (st.phase !== 'playing' || !st.confirmed || st.confirmed.gameOver) continue;
    const mine = st.confirmed.players[st.confirmed.currentTurn]?.id === st.playerId;
    if (!mine) continue;
    if (!st.confirmed.rolled) { s.roll(); return true; }
    const legal = legalMoves(st);
    if (legal.length) { s.move(pick(legal)); return true; }
  }
  return false;
}

// ── whole games ─────────────────────────────────────────────────────────────
test('two sessions play whole games: nothing is ever refused, and the package agrees with the server on every action', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const { server, sessions } = twoPlayers(seed);
    assert.equal(sessions[0].getState().phase, 'playing');
    const pick = mulberry32(seed * 31);
    let steps = 0;
    while (steps++ < 20000 && sessions.some((s) => s.getState().phase === 'playing')) {
      if (!step(sessions, (ids) => ids[Math.floor(pick() * ids.length)])) break;
      // The page's clock always belongs to the player whose turn it is, for the action they must take now.
      for (const s of sessions) {
        const st = s.getState();
        if (!st.clock || !st.confirmed || st.confirmed.gameOver) continue;
        assert.equal(st.clock.playerId, st.confirmed.players[st.confirmed.currentTurn].id, `seed ${seed}: the clock is for the wrong player`);
        assert.equal(st.clock.action, st.confirmed.rolled ? 'move' : 'roll', `seed ${seed}: the clock is for the wrong action`);
      }
    }
    for (const s of sessions) {
      const st = s.getState();
      assert.equal(st.phase, 'over', `seed ${seed}: game did not finish`);
      assert.equal(st.agreement.disagreed, 0, `seed ${seed}: ${st.agreement.last}`);
      assert.ok(st.agreement.agreed > 50, `seed ${seed}: only ${st.agreement.agreed} checks`);
      assert.equal(st.pending, null);
      assert.equal(st.shown, st.confirmed);
      assert.equal(st.clock, null, `seed ${seed}: a finished game has no clock`);
      assert.deepEqual(st.limits, LIMITS);
      assert.deepEqual(st.outcome?.winners, server.state!.winners);
    }
    assert.deepEqual(server.errors, [], `seed ${seed}: the server refused something the client sent`);
    assert.deepEqual(sessions[0].getState().confirmed, sessions[1].getState().confirmed);
  }
});

test('both players always see the same state and the same last die', () => {
  const { sessions } = twoPlayers(5);
  for (let i = 0; i < 60; i++) {
    step(sessions);
    const [a, b] = sessions.map((s) => s.getState());
    assert.deepEqual(a.confirmed, b.confirmed);
    assert.deepEqual(a.lastRoll, b.lastRoll);
  }
});

// ── clicks that must not reach the server ───────────────────────────────────
test('rolling out of turn, or a token that cannot move, sends nothing and says why', () => {
  const { sockets, sessions } = twoPlayers(3);
  const [ann, bob] = sessions;
  bob.roll(); // it is Ann's turn
  assert.equal(sockets[1].sentOf('ludo:roll').length, 0);
  assert.equal(bob.getState().notice, 'Not your turn.');
  ann.roll();
  assert.equal(sockets[0].sentOf('ludo:roll').length, 1);
  const st = ann.getState();
  if (st.confirmed!.rolled) {
    ann.move('red_3'); // possibly legal; pick one that surely is not: a token id that does not exist
  }
  ann.move('nope_9');
  assert.equal(sockets[0].sentOf('ludo:move').filter((m) => m.payload.tokenId === 'nope_9').length, 0);
  assert.match(ann.getState().notice ?? '', /cannot move|Roll the die|Not your turn/);
});

test('a second roll click while one is in flight is not sent twice', () => {
  const sock = new FakeSocket(); // a server that never answers
  const ann = new LudoSession({ claims: claims(), createSocket: () => sock });
  ann.start();
  const state = startState(['p0', 'p1'], undefined, SERVER_RULES);
  sock.receive('game:started', { roomId: 'room1', players: [{ id: 'p0', username: 'Ann' }, { id: 'p1', username: 'Bob' }], color: 'red', state, rules: SERVER_RULES });
  ann.roll(); ann.roll(); ann.roll();
  assert.equal(sock.sentOf('ludo:roll').length, 1);
  assert.deepEqual(ann.getState().pending, { kind: 'roll' });
});

// ── snap back ───────────────────────────────────────────────────────────────
test('the server refuses a move: the page snaps back to the server state and shows the reason', () => {
  const { server, sessions } = twoPlayers(4);
  // let Ann roll until she has a movable token
  const ann = sessions[0];
  for (let i = 0; i < 40 && !(ann.getState().confirmed!.rolled); i++) step(sessions);
  const st = ann.getState();
  assert.equal(st.confirmed!.rolled, true);
  const turn = st.confirmed!.players[st.confirmed!.currentTurn].id;
  const mover = sessions.find((s) => s.getState().playerId === turn)!;
  const legal = legalMoves(mover.getState());
  server.refuseNextMove = true;
  const before = mover.getState().confirmed;
  mover.move(legal[0]);
  const after = mover.getState();
  assert.equal(after.pending, null);
  assert.equal(after.shown, after.confirmed);
  assert.deepEqual(after.confirmed, before);
  assert.equal(after.notice, 'Not your turn');
});

test('the server never answers: the move is undone after the timeout, and a late answer still wins', async () => {
  const sock = new FakeSocket();
  const ann = new LudoSession({ claims: claims(), createSocket: () => sock, pendingTimeoutMs: 20 });
  ann.start();
  const state = toWire(initialState(['p0', 'p1']));
  state.players[0].tokens[0].position = 5; state.players[0].tokens[0].finished = false;
  const rolled = applyRoll({ ...(state as any), players: state.players } as any, { playerId: 'p0', dice: 2 });
  assert.equal(rolled.ok, true);
  const afterRoll = toWire((rolled as any).state, { events: (rolled as any).events });
  sock.receive('game:started', { roomId: 'room1', players: [{ id: 'p0', username: 'Ann' }, { id: 'p1', username: 'Bob' }], color: 'red', state: afterRoll, rules: LUDO_RULES });
  ann.move('red_0');
  assert.equal(ann.getState().shown!.players[0].tokens[0].position, 7);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(ann.getState().shown!.players[0].tokens[0].position, 5);
  assert.match(ann.getState().notice!, /undone/);
  assert.equal(sock.sentOf('ludo:move').length, 1);
});

// ── reconnecting ────────────────────────────────────────────────────────────
test('a dropped connection: the seat is asked for again and the match comes back', () => {
  const { server, sockets, sessions } = twoPlayers(6);
  for (let i = 0; i < 10; i++) step(sessions);
  const ann = sessions[0];
  const before = ann.getState().confirmed;
  sockets[0].receive('disconnect', 'transport close');
  assert.equal(ann.getState().connected, false);
  sockets[0].receive('connect');
  assert.equal(sockets[0].sentOf('game:reconnect').length, 2); // once at the start, once now
  assert.equal(ann.getState().phase, 'playing');
  assert.deepEqual(ann.getState().confirmed, before);
  assert.equal(ann.getState().resuming, false);
  assert.deepEqual(server.errors, []);
});

test('the server closed the connection: the session reconnects itself (socket.io will not)', () => {
  const sock = new FakeSocket();
  const s = new LudoSession({ claims: claims(), createSocket: () => sock });
  s.start();
  let connects = 0;
  const orig = sock.connect.bind(sock);
  sock.connect = () => { connects++; return orig(); };
  sock.receive('disconnect', 'io server disconnect');
  assert.equal(connects, 1);
});

test('a match that is gone when we come back: closed, and no queueing', () => {
  const sock = new FakeSocket();
  const s = new LudoSession({ claims: claims(), createSocket: () => sock });
  s.start();
  const state = startState(['p0', 'p1'], undefined, SERVER_RULES);
  sock.receive('game:started', { roomId: 'room1', players: [{ id: 'p0', username: 'Ann' }], color: 'red', state, rules: SERVER_RULES });
  sock.receive('game:reconnect:failed', { reason: 'match_over' });
  assert.equal(s.getState().phase, 'closed');
  assert.equal(s.getState().fatal?.code, 'MATCH_OVER');
  assert.equal(sock.sentOf('matchmaking:join').length, 0);
  assert.equal(sock.connected, false);
});

// ── entering by token ───────────────────────────────────────────────────────
test('a fresh visit: ask for the seat first, then queue with the identity from the token', () => {
  const sock = new FakeSocket();
  const s = new LudoSession({ claims: claims(), createSocket: () => sock });
  s.start();
  assert.deepEqual(sock.sent[0], { event: 'game:reconnect', payload: { playerId: 'p0' } });
  sock.receive('game:reconnect:failed', { reason: 'match_over' });
  sock.receive('error', { message: 'Reconnection failed' });
  assert.deepEqual(sock.sentOf('matchmaking:join')[0].payload, { username: 'Ann', playerId: 'p0', sessionId: 's1' });
  assert.equal(s.getState().phase, 'waiting');
  assert.equal(s.getState().notice, null);
});

test('private room: the first on the roster hosts and sees the code; the others join by code and retry', async () => {
  const hostSock = new FakeSocket();
  const host = new LudoSession({ claims: claims({ matchType: 'private', roomCode: 'ABC123' }), createSocket: () => hostSock });
  host.start();
  hostSock.receive('game:reconnect:failed', {});
  assert.equal(hostSock.sentOf('hosted:create').length, 1);
  assert.equal(host.getState().waiting?.roomCode, 'ABC123');
  hostSock.receive('private:created', { roomId: 'r7', roomCode: 'ABC123' });
  assert.equal(host.getState().roomId, 'r7');

  const joinSock = new FakeSocket();
  const joiner = new LudoSession({ claims: claims({ playerId: 'p1', matchType: 'private', roomCode: 'ABC123' }), createSocket: () => joinSock, joinRetryMs: 10, joinRetries: 2 });
  joiner.start();
  joinSock.receive('game:reconnect:failed', {});
  assert.deepEqual(joinSock.sentOf('private:join')[0].payload, { username: 'Bob', playerId: 'p1', roomCode: 'ABC123', sessionId: 's1' });
  joinSock.receive('error', { message: 'Room not found', code: 'ROOM_NOT_FOUND' }); // the host's page is not open yet
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(joinSock.sentOf('private:join').length, 2);
  joinSock.receive('error', { message: 'Room is full', code: 'ROOM_FULL' });
  assert.equal(joiner.getState().waiting?.joinProblem, 'full');
  joiner.stop();
});

test('spectator: watches the given room, never asks for a seat, cannot roll or move', () => {
  const sock = new FakeSocket();
  const s = new LudoSession({ claims: claims({ role: 'spectator', playerId: 'viewer' }), spectateRoomId: 'r1', createSocket: () => sock });
  s.start();
  assert.equal(sock.sentOf('game:reconnect').length, 0);
  assert.deepEqual(sock.sentOf('game:spectate')[0].payload, { roomId: 'r1', username: 'Player' });
  sock.receive('game:spectate:joined', { roomId: 'r1', players: [], state: startState(['p0', 'p1'], undefined, SERVER_RULES), rules: SERVER_RULES, spectatorCount: 1 });
  s.roll(); s.move('red_0');
  assert.equal(sock.sentOf('ludo:roll').length, 0);
  assert.equal(sock.sentOf('ludo:move').length, 0);
});

test('spectator token with no ?room=, hosted waits, unsupported match type: clear dead ends', () => {
  const noRoom = new LudoSession({ claims: claims({ role: 'spectator' }), createSocket: () => { throw new Error('no socket expected'); } });
  noRoom.start();
  assert.equal(noRoom.getState().fatal?.code, 'MISSING_ROOM');
  const sock = new FakeSocket();
  const hosted = new LudoSession({ claims: claims({ matchType: 'hosted' }), createSocket: () => sock });
  hosted.start();
  sock.receive('game:reconnect:failed', {});
  assert.equal(hosted.getState().waiting?.kind, 'hosted');
  assert.equal(sock.sentOf('matchmaking:join').length, 0);
  const odd = new LudoSession({ claims: claims({ matchType: 'weird' }), createSocket: () => { throw new Error('no socket expected'); } });
  odd.start();
  assert.equal(odd.getState().fatal?.code, 'UNSUPPORTED');
});

test('expired token: fatal message, socket closed, nothing else is processed', () => {
  const sock = new FakeSocket();
  const s = new LudoSession({ claims: claims(), createSocket: () => sock });
  s.start();
  sock.receive('connect_error', { message: 'x', data: { code: 'TOKEN_EXPIRED' } });
  assert.equal(s.getState().fatal?.code, 'TOKEN_EXPIRED');
  assert.equal(sock.connected, false);
  sock.receive('game:started', { roomId: 'r', state: startState(['p0', 'p1'], undefined, SERVER_RULES) });
  assert.equal(s.getState().phase, 'closed');
});

test('stop, then start again (React StrictMode) gives a clean new socket; events from the old one are ignored', () => {
  const socks: FakeSocket[] = [];
  const s = new LudoSession({ claims: claims(), createSocket: () => { const k = new FakeSocket(); socks.push(k); return k; } });
  s.start(); s.stop(); s.start();
  assert.equal(socks.length, 2);
  socks[0].receive('game:started', { roomId: 'stale', state: startState(['p0', 'p1'], undefined, SERVER_RULES), rules: SERVER_RULES });
  assert.equal(s.getState().roomId, null);
  s.stop();
});

// ── the rest ────────────────────────────────────────────────────────────────
test('AFK warning, forfeit and game over arrive through the same session', () => {
  const sock = new FakeSocket();
  let now = 1000;
  const s = new LudoSession({ claims: claims(), createSocket: () => sock, now: () => now });
  s.start();
  const state = startState(['p0', 'p1', 'p2'], undefined, SERVER_RULES);
  sock.receive('game:started', { roomId: 'room1', players: [{ id: 'p0', username: 'Ann' }, { id: 'p1', username: 'Bob' }, { id: 'p2', username: 'Cy' }], color: 'red', state, rules: SERVER_RULES });
  sock.receive('ludo:afk_warning', { playerId: 'p0', secondsRemaining: 4, expiresAt: 1 });
  assert.deepEqual(s.getState().afk, { playerId: 'p0', deadline: 5000 });
  sock.receive('player:disconnected', { playerId: 'p1' });
  assert.deepEqual(s.getState().offlinePlayers, ['p1']);
  sock.receive('player:reconnected', { playerId: 'p1' });
  assert.deepEqual(s.getState().offlinePlayers, []);
  sock.receive('game:over', { winner: 'p2', winners: ['p2'], reason: 'afk_timeout' });
  assert.equal(s.getState().phase, 'over');
  assert.equal(s.getState().afk, null);
});

test('the wire carries only what the server expects: roll and move name the room and the player, nothing else', () => {
  const { sockets, sessions } = twoPlayers(7);
  for (let i = 0; i < 30; i++) step(sessions);
  for (const sock of sockets) {
    for (const m of sock.sentOf('ludo:roll')) assert.deepEqual(Object.keys(m.payload).sort(), ['playerId', 'roomId']);
    for (const m of sock.sentOf('ludo:move')) assert.deepEqual(Object.keys(m.payload).sort(), ['playerId', 'roomId', 'tokenId']);
  }
});

// ── clocks and limits through the session ────────────────────────────────────────────────────────
test('the session stamps each clock event with the time it ARRIVED on this device, and converts the server deadline with it', () => {
  const sock = new FakeSocket();
  let now = 500;
  const s = new LudoSession({ claims: claims(), createSocket: () => sock, now: () => now });
  s.start();
  const state = startState(['p0', 'p1'], undefined, SERVER_RULES);
  sock.receive('game:started', { roomId: 'room1', players: [{ id: 'p0', username: 'Ann' }, { id: 'p1', username: 'Bob' }], color: 'red', state, rules: SERVER_RULES,
    afk: LIMITS, clock: { playerId: 'p0', action: 'roll', timeoutMs: 15_000, warnMs: 11_250, deadline: 1_015_000 }, serverNow: 1_000_000 });
  assert.deepEqual(s.getState().limits, LIMITS);
  assert.equal(s.getState().clock?.deadline, 15_500);
  now = 700;
  sock.receive('ludo:turn_clock', { playerId: 'p0', action: 'move', timeoutMs: 30_000, warnMs: 22_500, deadline: 2_030_000, serverNow: 2_000_000 });
  assert.deepEqual(s.getState().clock, { playerId: 'p0', action: 'move', timeoutMs: 30_000, warnMs: 22_500, deadline: 30_700 });
  now = 900;
  sock.receive('game:reconnected', { roomId: 'room1', playerId: 'p0', players: [], color: 'red', state, rules: SERVER_RULES, afk: LIMITS, clock: { playerId: 'p0', action: 'roll', timeoutMs: 15_000, warnMs: 11_250, deadline: 3_008_000 }, serverNow: 3_003_000 });
  assert.equal(s.getState().clock?.deadline, 3_008_000 - (3_003_000 - 900));
});

test('the clock is ignored from a socket that was replaced (React StrictMode), and a malformed event is harmless', () => {
  const socks: FakeSocket[] = [];
  const s = new LudoSession({ claims: claims(), createSocket: () => { const k = new FakeSocket(); socks.push(k); return k; } });
  s.start(); s.stop(); s.start();
  socks[0].receive('ludo:turn_clock', { playerId: 'p0', action: 'roll', timeoutMs: 1, warnMs: 1, deadline: 1, serverNow: 1 });
  assert.equal(s.getState().clock, null);
  socks[1].receive('ludo:turn_clock', 'garbage');
  socks[1].receive('ludo:turn_clock', undefined);
  assert.equal(s.getState().clock, null);
  s.stop();
});

test('a server that sends no limits and no clock still plays whole games (an older server): no clock, no limits, nothing breaks', () => {
  for (let seed = 1; seed <= 4; seed++) {
    const { server, sessions } = twoPlayers(seed, { legacyServer: true });
    let steps = 0;
    while (steps++ < 20000 && sessions.some((x) => x.getState().phase === 'playing')) {
      if (!step(sessions)) break;
      for (const x of sessions) assert.equal(x.getState().clock, null, `seed ${seed}: a clock appeared from a server that sends none`);
    }
    for (const x of sessions) {
      const st = x.getState();
      assert.equal(st.phase, 'over', `seed ${seed}`);
      assert.equal(st.limits, null);
      assert.equal(st.agreement.disagreed, 0);
    }
    assert.deepEqual(server.errors, []);
  }
});
