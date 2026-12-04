import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULES_VERSION } from '@beta-gamer/tictactoe';
import { TictactoeSession } from '../src/app/games/tictactoe/_lib/session';
import type { SocketLike } from '../src/app/games/tictactoe/_lib/session';
import type { TokenClaims } from '../src/app/games/tictactoe/_lib/token';

const _ = null;
const X = 'X' as const;
const O = 'O' as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakeSocket implements SocketLike {
  connected = false;
  handlers = new Map<string, Array<(...a: any[]) => void>>();
  emitted: Array<{ event: string; args: any[] }> = [];
  connectCalls = 0;
  disconnectCalls = 0;
  on(event: string, fn: (...a: any[]) => void) { (this.handlers.get(event) ?? this.handlers.set(event, []).get(event)!).push(fn); return this; }
  emit(event: string, ...args: any[]) { this.emitted.push({ event, args }); return this; }
  connect() { this.connectCalls++; return this; }
  disconnect() { this.disconnectCalls++; this.connected = false; return this; }
  /** Pretend the server sent this. */
  server(event: string, ...args: any[]) { (this.handlers.get(event) ?? []).forEach((h) => h(...args)); }
  open() { this.connected = true; this.server('connect'); }
  sent(event: string) { return this.emitted.filter((e) => e.event === event).map((e) => e.args[0]); }
}

function claims(over: Partial<TokenClaims> = {}): TokenClaims {
  return { sessionId: 'sess1', game: 'tictactoe', mode: 'live', matchType: 'matchmaking', playerId: 'me', role: 'player', players: [{ id: 'me', displayName: 'Ada' }], ...over };
}

function setup(c: TokenClaims, extra: Partial<ConstructorParameters<typeof TictactoeSession>[0]> = {}) {
  const sockets: FakeSocket[] = [];
  const session = new TictactoeSession({ claims: c, createSocket: () => { const s = new FakeSocket(); sockets.push(s); return s; }, ...extra });
  return { session, sockets, get socket() { return sockets[sockets.length - 1]; } };
}

const players = [{ id: 'me', username: 'Ada' }, { id: 'them', username: 'Bob' }];
const startedPayload = { roomId: 'r1', players, board: new Array(9).fill(null), currentTurn: 0, playerId: 'me', mark: 'X', rulesVersion: RULES_VERSION };

/** Connect, get told there is no match to resume, as a fresh visit does. */
function freshVisit(t: ReturnType<typeof setup>) {
  t.session.start();
  t.socket.open();
  t.socket.server('game:reconnect:failed', { reason: 'match_over' });
  t.socket.server('error', { message: 'Reconnection failed' });
}

test('matchmaking: asks for a seat back first, then queues, then plays a move to the end', async () => {
  const t = setup(claims(), { moveTimeoutMs: 30 });
  t.session.start();
  assert.equal(t.socket.connectCalls, 1);
  t.socket.open();
  assert.deepEqual(t.socket.sent('game:reconnect'), [{ playerId: 'me' }]);
  assert.deepEqual(t.socket.sent('matchmaking:join'), []); // not before the answer

  t.socket.server('game:reconnect:failed', { reason: 'match_over' });
  t.socket.server('error', { message: 'Reconnection failed' });
  assert.deepEqual(t.socket.sent('matchmaking:join'), [{ username: 'Ada', playerId: 'me', sessionId: 'sess1' }]);
  assert.equal(t.session.getState().phase, 'waiting');
  assert.equal(t.session.getState().waiting?.kind, 'queue');
  assert.equal(t.session.getState().notice, null, 'the failed probe is not an error to show');

  t.socket.server('game:started', startedPayload);
  assert.equal(t.session.getState().phase, 'playing');

  t.session.play(4);
  assert.deepEqual(t.socket.sent('game:move'), [{ roomId: 'r1', position: 4, playerId: 'me' }]);
  assert.equal(t.session.getState().shown[4], X, 'drawn before the server answers');

  t.socket.server('game:move:made', { position: 4, mark: 'X', board: [_, _, _, _, X, _, _, _, _], currentTurn: 1 });
  await sleep(60); // longer than the move timeout: the answer must have cancelled it
  assert.equal(t.session.getState().pending, null);
  assert.equal(t.session.getState().notice, null);
  assert.equal(t.session.getState().shown[4], X);

  t.socket.server('game:over', { winner: 'them', reason: 'victory', winningLine: [0, 1, 2] });
  assert.equal(t.session.getState().phase, 'over');
  t.session.stop();
});

test('a second click while the first move is unanswered sends nothing', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', startedPayload);
  t.session.play(4);
  t.session.play(0);
  assert.equal(t.socket.sent('game:move').length, 1);
  t.session.stop();
});

test('a move the shared rules refuse is never sent', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', { ...startedPayload, board: [_, _, _, _, O, _, _, _, _], currentTurn: 0 });
  t.session.play(4);
  assert.equal(t.socket.sent('game:move').length, 0);
  assert.equal(t.session.getState().notice, 'That square is already taken.');
  t.session.stop();
});

test('an unanswered move is rolled back after the timeout', async () => {
  const t = setup(claims(), { moveTimeoutMs: 20 });
  freshVisit(t);
  t.socket.server('game:started', startedPayload);
  t.session.play(4);
  assert.equal(t.session.getState().shown[4], X);
  await sleep(50);
  assert.equal(t.session.getState().shown[4], null);
  assert.equal(t.session.getState().pending, null);
  assert.match(t.session.getState().notice ?? '', /did not answer/);
  t.session.stop();
});

test('a server error on a move rolls it back at once and cancels the timeout', async () => {
  const t = setup(claims(), { moveTimeoutMs: 20 });
  freshVisit(t);
  t.socket.server('game:started', startedPayload);
  t.session.play(4);
  t.socket.server('error', { message: 'Not your turn' });
  assert.equal(t.session.getState().shown[4], null);
  assert.equal(t.session.getState().notice, 'Not your turn');
  const noticeBefore = t.session.getState();
  await sleep(50);
  assert.equal(t.session.getState(), noticeBefore, 'the cancelled timeout did not fire');
  t.session.stop();
});

test('private host: creates the room after the failed probe and shows the code', () => {
  const t = setup(claims({ matchType: 'private', roomCode: 'ABC123' }));
  freshVisit(t);
  assert.deepEqual(t.socket.sent('hosted:create'), [{ username: 'Ada', playerId: 'me', sessionId: 'sess1' }]);
  assert.deepEqual(t.session.getState().waiting, { kind: 'host', roomCode: 'ABC123' });
  t.socket.server('private:created', { roomId: 'r9', roomCode: 'ABC123', playerId: 'me' });
  assert.equal(t.session.getState().roomId, 'r9');
  t.session.stop();
});

test('private joiner: retries while the host has not opened the room, then stops when the game starts', async () => {
  const t = setup(claims({ matchType: 'private', roomCode: 'ABC123', playerId: 'p2', players: [{ id: 'p1' }, { id: 'p2', displayName: 'Bob' }] }), { joinRetryMs: 15, joinRetries: 3 });
  t.session.start();
  t.socket.open();
  t.socket.server('game:reconnect:failed', { reason: 'match_over' });
  assert.deepEqual(t.socket.sent('private:join'), [{ username: 'Bob', playerId: 'p2', roomCode: 'ABC123', sessionId: 'sess1' }]);

  t.socket.server('error', { message: 'Room not found', code: 'ROOM_NOT_FOUND' });
  assert.equal(t.session.getState().waiting?.joinProblem, 'not_found');
  await sleep(40);
  assert.equal(t.socket.sent('private:join').length, 2, 'tried again');

  t.socket.server('game:started', { ...startedPayload, mark: 'O', playerId: 'p2' });
  await sleep(40);
  assert.equal(t.socket.sent('private:join').length, 2, 'no more tries once the game started');
  t.session.stop();
});

test('private joiner: gives up after the retry budget, and a full room is not retried', async () => {
  const t = setup(claims({ matchType: 'private', roomCode: 'ABC123', playerId: 'p2', players: [{ id: 'p1' }, { id: 'p2' }] }), { joinRetryMs: 10, joinRetries: 2 });
  t.session.start();
  t.socket.open();
  t.socket.server('game:reconnect:failed', {});
  for (let i = 0; i < 5; i++) { t.socket.server('error', { message: 'Room not found', code: 'ROOM_NOT_FOUND' }); await sleep(25); }
  assert.equal(t.socket.sent('private:join').length, 3, 'first try plus two retries');
  t.session.retryJoin();
  assert.equal(t.socket.sent('private:join').length, 4, 'the Try again button asks once more');
  t.socket.server('error', { message: 'Room is full', code: 'ROOM_FULL' });
  await sleep(30);
  assert.equal(t.socket.sent('private:join').length, 4);
  assert.equal(t.session.getState().waiting?.joinProblem, 'full');
  t.session.stop();
});

test('hosted: connects and waits; nothing is emitted but the seat probe', () => {
  const t = setup(claims({ matchType: 'hosted', roomCode: 'ABC123' }));
  freshVisit(t);
  assert.deepEqual(t.socket.emitted.map((e) => e.event), ['game:reconnect']);
  assert.equal(t.session.getState().waiting?.kind, 'hosted');
  t.socket.server('game:started', startedPayload);
  assert.equal(t.session.getState().phase, 'playing');
  t.session.stop();
});

test('spectator: watches the given room, never probes for a seat, cannot move or resign', () => {
  const t = setup(claims({ role: 'spectator', playerId: 'spectator_1', players: [] }), { spectateRoomId: 'room-7' });
  t.session.start();
  t.socket.open();
  assert.deepEqual(t.socket.emitted.map((e) => e.event), ['game:spectate']);
  assert.deepEqual(t.socket.sent('game:spectate'), [{ roomId: 'room-7', username: 'Player' }]);
  t.socket.server('game:spectate:joined', { roomId: 'room-7', players, board: [X, _, _, _, O, _, _, _, _], currentTurn: 0, spectatorCount: 1 });
  assert.equal(t.session.getState().phase, 'playing');
  t.session.play(1);
  t.session.resign();
  assert.equal(t.socket.sent('game:move').length, 0);
  assert.equal(t.socket.sent('game:resign').length, 0);
  t.socket.server('game:move:made', { board: [X, _, _, _, O, X, _, _, _], currentTurn: 1 });
  assert.equal(t.session.getState().shown[5], X);
  t.session.stop();
});

test('spectator token with no ?room= is a clear dead end and opens no socket', () => {
  const t = setup(claims({ role: 'spectator', playerId: 'spectator_1' }));
  assert.equal(t.session.getState().fatal?.code, 'MISSING_ROOM');
  t.session.start();
  assert.equal(t.sockets.length, 0);
});

test('unsupported match type is a dead end and opens no socket', () => {
  const t = setup(claims({ matchType: 'mystery' }));
  assert.equal(t.session.getState().fatal?.code, 'UNSUPPORTED');
  t.session.start();
  assert.equal(t.sockets.length, 0);
});

test('expired token: fatal message, socket closed, nothing else is processed', () => {
  const t = setup(claims());
  t.session.start();
  t.socket.server('connect_error', Object.assign(new Error('unauthorized: invalid or expired session token'), { data: { code: 'TOKEN_EXPIRED' } }));
  assert.equal(t.session.getState().fatal?.code, 'TOKEN_EXPIRED');
  assert.equal(t.socket.disconnectCalls, 1);
  t.socket.server('game:started', startedPayload);
  assert.equal(t.session.getState().phase, 'closed');
});

test('a network error is not fatal: socket.io keeps retrying', () => {
  const t = setup(claims());
  t.session.start();
  t.socket.server('connect_error', new Error('xhr poll error'));
  assert.equal(t.session.getState().fatal, null);
  assert.equal(t.socket.disconnectCalls, 0);
  t.session.stop();
});

test('mid-match drop: moves are not sent while offline; on return the seat is asked for again', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', startedPayload);
  t.socket.connected = false;
  t.socket.server('disconnect', 'transport close');
  assert.equal(t.session.getState().connected, false);
  t.session.play(4);
  assert.equal(t.socket.sent('game:move').length, 0);

  t.socket.open();
  assert.equal(t.socket.sent('game:reconnect').length, 2);
  t.socket.server('game:reconnected', { roomId: 'r1', playerId: 'me', players, board: [X, O, _, _, _, _, _, _, _], currentTurn: 0, mark: 'X', rulesVersion: RULES_VERSION, afkWarning: null });
  const s = t.session.getState();
  assert.equal(s.phase, 'playing');
  assert.equal(s.connected, true);
  assert.equal(s.confirmed[1], O);
  t.session.play(4);
  assert.equal(t.socket.sent('game:move').length, 1);
  t.session.stop();
});

test('mid-match drop, and the match is gone when we come back: closed, and no queueing', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', startedPayload);
  t.socket.server('disconnect', 'transport close');
  t.socket.open();
  t.socket.server('game:reconnect:failed', { reason: 'match_over' });
  assert.equal(t.session.getState().phase, 'closed');
  assert.equal(t.socket.sent('matchmaking:join').length, 1, 'only the original queueing');
  assert.equal(t.socket.disconnectCalls, 1);
});

test('when the server closes the connection, the client reconnects (socket.io will not)', () => {
  const t = setup(claims());
  t.session.start();
  t.socket.open();
  const before = t.socket.connectCalls;
  t.socket.server('disconnect', 'io server disconnect');
  assert.equal(t.socket.connectCalls, before + 1);
  t.session.stop();
});

test('queue: leave, then find a match again', () => {
  const t = setup(claims());
  freshVisit(t);
  t.session.leaveQueue();
  assert.deepEqual(t.socket.sent('matchmaking:leave'), [{ playerId: 'me' }]);
  t.socket.server('matchmaking:left');
  assert.equal(t.session.getState().waiting?.kind, 'left');
  t.session.findMatch();
  assert.equal(t.socket.sent('matchmaking:join').length, 2);
  assert.equal(t.session.getState().waiting?.kind, 'queue');
  t.session.stop();
});

test('resign is sent for the room I am in', () => {
  const t = setup(claims());
  freshVisit(t);
  t.session.resign();
  assert.equal(t.socket.sent('game:resign').length, 0, 'not in a match yet');
  t.socket.server('game:started', startedPayload);
  t.session.resign();
  assert.deepEqual(t.socket.sent('game:resign'), [{ roomId: 'r1', playerId: 'me' }]);
  t.session.stop();
});

test('AFK warning, cleared; opponent offline then back', () => {
  const t = setup(claims(), { now: () => 1_000_000 });
  freshVisit(t);
  t.socket.server('game:started', startedPayload);
  t.socket.server('tictactoe:afk_warning', { playerId: 'me', secondsRemaining: 40, expiresAt: 1_040_000 });
  assert.equal(t.session.getState().afk?.deadline, 1_040_000);
  t.socket.server('tictactoe:afk_warning_cleared');
  assert.equal(t.session.getState().afk, null);
  t.socket.server('player:disconnected', { playerId: 'them' });
  assert.deepEqual(t.session.getState().offlinePlayers, ['them']);
  t.socket.server('player:reconnected', { playerId: 'them' });
  assert.deepEqual(t.session.getState().offlinePlayers, []);
  t.session.stop();
});

test('stop closes the socket and ignores late events; start again (StrictMode) gets a clean new socket', () => {
  const t = setup(claims());
  t.session.start();
  const first = t.socket;
  first.open();
  t.session.stop();
  assert.equal(first.disconnectCalls, 1);
  first.server('game:started', startedPayload);
  assert.equal(t.session.getState().phase, 'connecting', 'events from the stopped socket are ignored');

  t.session.start();
  assert.equal(t.sockets.length, 2);
  assert.equal(t.session.getState().connected, false);
  t.socket.open();
  assert.equal(t.session.getState().connected, true);
  first.server('game:started', startedPayload);
  assert.equal(t.session.getState().phase, 'connecting', 'and so are events from the old one');
  t.session.stop();
});

test('subscribers are told about changes, and can unsubscribe', () => {
  const t = setup(claims());
  let calls = 0;
  const off = t.session.subscribe(() => { calls++; });
  t.session.start();
  t.socket.open();
  assert.ok(calls >= 1);
  const seen = calls;
  off();
  t.socket.server('game:reconnect:failed', {});
  assert.equal(calls, seen);
  t.session.stop();
});

test('the session never sends the token or any rules facts: moves carry only roomId, position and playerId', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', startedPayload);
  t.session.play(0);
  assert.deepEqual(Object.keys(t.socket.sent('game:move')[0]).sort(), ['playerId', 'position', 'roomId']);
  t.session.stop();
});
