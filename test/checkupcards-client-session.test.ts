import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHKOBE_RULES, RULES_VERSION } from '@beta-gamer/chkobe';
import type { Card, ChkobeTable, Rank, Suit } from '@beta-gamer/chkobe';
import { ChkobeSession } from '../src/app/games/checkupcards/_lib/session';
import type { SocketLike } from '../src/app/games/checkupcards/_lib/session';
import type { TokenClaims } from '../src/app/games/checkupcards/_lib/token';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const card = (rank: Rank, suit: Suit): Card => ({ id: `${rank}_${suit}`, rank, suit, isJoker: false });
const ids = (cards: Card[]) => cards.map((c) => c.id);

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
  return { sessionId: 'sess1', game: 'chkobe', mode: 'live', matchType: 'matchmaking', playerId: 'me', role: 'player', players: [{ id: 'me', displayName: 'Ada' }], ...over };
}

function setup(c: TokenClaims, extra: Partial<ConstructorParameters<typeof ChkobeSession>[0]> = {}) {
  const sockets: FakeSocket[] = [];
  const session = new ChkobeSession({ claims: c, createSocket: () => { const s = new FakeSocket(); sockets.push(s); return s; }, ...extra });
  return { session, sockets, get socket() { return sockets[sockets.length - 1]; } };
}

const players = [{ id: 'me', username: 'Ada' }, { id: 'them', username: 'Bob' }];
function table(patch: Partial<ChkobeTable> = {}, top: Card = card('5', 'hearts'), counts: number[] = [3, 3]): ChkobeTable {
  return {
    discardPile: [card('9', 'clubs'), top], deckCount: 30, currentTurn: 0, activeSuit: null, pendingPickup: null,
    finishedPlayers: [], gameOver: false, winners: [],
    players: counts.map((handCount, i) => ({ id: i === 0 ? 'me' : i === 1 ? 'them' : `p${i + 1}`, handCount, declaredCheck: false })),
    ...patch,
  };
}
const HAND = [card('K', 'hearts'), card('2', 'clubs'), card('5', 'spades')];
const startedPayload = (over: Record<string, unknown> = {}) => ({
  roomId: 'r1', players, hand: HAND, publicState: table(), rules: CHKOBE_RULES, turnDirection: 'clockwise', rulesVersion: RULES_VERSION, ...over,
});

/** Connect, get told there is no match to resume, as a fresh visit does. */
function freshVisit(t: ReturnType<typeof setup>) {
  t.session.start();
  t.socket.open();
  t.socket.server('game:reconnect:failed', { reason: 'match_over' });
  t.socket.server('error', { message: 'Reconnection failed' });
}

test('matchmaking: asks for a seat back first, then queues, then plays a card to the end', async () => {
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

  t.socket.server('game:started', startedPayload());
  assert.equal(t.session.getState().phase, 'playing');
  assert.deepEqual(t.session.playable(), ['K_hearts', '5_spades']);

  t.session.play('K_hearts');
  assert.deepEqual(t.socket.sent('chkobe:play'), [{ roomId: 'r1', playerId: 'me', cardId: 'K_hearts' }]);
  assert.equal(t.session.getState().shown!.discardPile.at(-1)!.id, 'K_hearts', 'drawn before the server answers');

  t.socket.server('chkobe:move', { playerId: 'me', cardId: 'K_hearts', publicState: table({ currentTurn: 1 }, card('K', 'hearts'), [2, 3]), currentTurn: 1 });
  t.socket.server('chkobe:hand_update', { hand: [card('2', 'clubs'), card('5', 'spades')] });
  await sleep(60); // longer than the timeout: the answer must have cancelled it
  assert.equal(t.session.getState().pending, null);
  assert.equal(t.session.getState().notice, null);
  assert.deepEqual(ids(t.session.getState().shownHand), ['2_clubs', '5_spades']);

  t.socket.server('chkobe:move', { playerId: 'them', cardId: '2_hearts', publicState: table({ currentTurn: 0 }, card('2', 'hearts'), [2, 2]) });
  assert.deepEqual(t.session.playable(), ['2_clubs'], 'the 2♣ matches the new 2♥ by rank');
  t.socket.server('game:over', { winner: 'me', winners: ['me'], reason: 'victory' });
  assert.equal(t.session.getState().phase, 'over');
});

test('a second click while the first play is unanswered sends nothing', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', startedPayload());
  t.session.play('K_hearts');
  t.session.play('5_spades');
  t.session.draw();
  assert.equal(t.socket.sent('chkobe:play').length, 1);
  assert.equal(t.socket.sent('chkobe:draw').length, 0);
});

test('a card the shared rules refuse is never sent', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', startedPayload());
  t.session.play('2_clubs');
  assert.deepEqual(t.socket.sent('chkobe:play'), []);
  assert.match(t.session.getState().notice!, /cannot be played now/);
});

test('an unanswered play is rolled back after the timeout, and a server error rolls it back at once', async () => {
  const t = setup(claims(), { moveTimeoutMs: 25 });
  freshVisit(t);
  t.socket.server('game:started', startedPayload());
  t.session.play('K_hearts');
  await sleep(60);
  assert.equal(t.session.getState().pending, null);
  assert.deepEqual(ids(t.session.getState().shownHand), ['K_hearts', '2_clubs', '5_spades']);
  assert.match(t.session.getState().notice!, /did not answer/);

  t.session.dismissNotice();
  t.session.play('K_hearts');
  t.socket.server('error', { message: 'Invalid card' });
  assert.equal(t.session.getState().pending, null);
  assert.equal(t.session.getState().notice, 'Invalid card');
  await sleep(60);
  assert.equal(t.session.getState().notice, 'Invalid card', 'the cancelled timer did not fire a second rollback');
});

test('a J asks for a suit: the play is sent with it, and without one it is not sent', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', startedPayload({ hand: [card('J', 'clubs'), card('2', 'clubs')] }));
  t.session.play('J_clubs');
  assert.deepEqual(t.socket.sent('chkobe:play'), []);
  t.session.play('J_clubs', 'spades');
  assert.deepEqual(t.socket.sent('chkobe:play'), [{ roomId: 'r1', playerId: 'me', cardId: 'J_clubs', declaredSuit: 'spades' }]);
});

test('Check: pressing it before the second-to-last card sends declareCheck with the play', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', startedPayload({ hand: [card('K', 'hearts'), card('2', 'hearts')], publicState: table({}, card('5', 'hearts'), [2, 3]) }));
  t.session.toggleCheck();
  assert.equal(t.session.getState().wantsCheck, true);
  t.session.play('K_hearts');
  assert.deepEqual(t.socket.sent('chkobe:play'), [{ roomId: 'r1', playerId: 'me', cardId: 'K_hearts', declareCheck: true }]);
});

test('drawing: sends chkobe:draw, shows nothing early, and the answer (table, then hand) settles it', async () => {
  const t = setup(claims(), { moveTimeoutMs: 30 });
  freshVisit(t);
  t.socket.server('game:started', startedPayload());
  t.session.draw();
  assert.deepEqual(t.socket.sent('chkobe:draw'), [{ roomId: 'r1', playerId: 'me' }]);
  assert.equal(t.session.getState().shownHand.length, 3);
  t.socket.server('chkobe:drew', { playerId: 'me', count: 1, publicState: table({ currentTurn: 1 }, card('5', 'hearts'), [4, 3]), currentTurn: 1 });
  t.socket.server('chkobe:hand_update', { hand: [...HAND, card('Q', 'spades')] });
  await sleep(60);
  assert.equal(t.session.getState().pending, null);
  assert.equal(t.session.getState().notice, null);
  assert.equal(t.session.getState().shownHand.length, 4);
});

test('an unanswered draw is given up after the timeout, without touching the cards', async () => {
  const t = setup(claims(), { moveTimeoutMs: 25 });
  freshVisit(t);
  t.socket.server('game:started', startedPayload());
  t.session.draw();
  await sleep(60);
  assert.equal(t.session.getState().pending, null);
  assert.equal(t.session.getState().shownHand.length, 3);
});

test('private host: creates the room (with the code from the token), shows the count as people join', () => {
  const t = setup(claims({ matchType: 'private', roomCode: 'ABC123', players: [{ id: 'me', displayName: 'Ada' }, { id: 'them', displayName: 'Bob' }] }));
  freshVisit(t);
  assert.deepEqual(t.socket.sent('hosted:create'), [{ username: 'Ada', playerId: 'me', sessionId: 'sess1' }]);
  assert.equal(t.session.getState().waiting?.kind, 'host');
  t.socket.server('private:created', { roomId: 'r9', roomCode: 'ABC123', playerId: 'me' });
  assert.equal(t.session.getState().waiting?.roomCode, 'ABC123');
  assert.equal(t.session.getState().waiting?.playerCount, 1);
  t.socket.server('private:player_joined', { playerId: 'them', username: 'Bob', playerCount: 2 });
  assert.equal(t.session.getState().waiting?.playerCount, 2);
  t.socket.server('game:started', startedPayload());
  assert.equal(t.session.getState().phase, 'playing');
});

test('private joiner: retries while the host has not opened the room, then stops when the game starts', async () => {
  const t = setup(claims({ matchType: 'private', roomCode: 'ABC123', players: [{ id: 'host', displayName: 'Hal' }, { id: 'me', displayName: 'Ada' }] }), { joinRetryMs: 20, joinRetries: 5 });
  freshVisit(t);
  assert.deepEqual(t.socket.sent('private:join'), [{ username: 'Ada', playerId: 'me', roomCode: 'ABC123', sessionId: 'sess1' }]);
  t.socket.server('error', { message: 'Room not found', code: 'ROOM_NOT_FOUND' });
  await sleep(35);
  assert.equal(t.socket.sent('private:join').length, 2, 'it asked again');
  t.socket.server('private:player_joined', { playerId: 'me', username: 'Ada', playerCount: 2 });
  assert.equal(t.session.getState().waiting?.playerCount, 2);
  t.socket.server('game:started', startedPayload());
  await sleep(40);
  assert.equal(t.socket.sent('private:join').length, 2, 'no more asking once the game began');
});

test('private joiner: a full room is not retried', async () => {
  const t = setup(claims({ matchType: 'private', roomCode: 'ABC123', players: [{ id: 'host', displayName: 'Hal' }, { id: 'me', displayName: 'Ada' }] }), { joinRetryMs: 15 });
  freshVisit(t);
  t.socket.server('error', { message: 'Room is full', code: 'ROOM_FULL' });
  await sleep(40);
  assert.equal(t.socket.sent('private:join').length, 1);
  assert.equal(t.session.getState().waiting?.joinProblem, 'full');
});

test('hosted: connects and waits; nothing is emitted but the seat probe', () => {
  const t = setup(claims({ matchType: 'hosted' }));
  freshVisit(t);
  assert.equal(t.session.getState().waiting?.kind, 'hosted');
  assert.deepEqual(t.socket.emitted.map((e) => e.event), ['game:reconnect']);
});

test('spectator: watches the given room, never probes for a seat, cannot play or resign', () => {
  const t = setup(claims({ role: 'spectator', playerId: 'spectator_1' }), { spectateRoomId: 'room-7' });
  t.session.start();
  t.socket.open();
  assert.deepEqual(t.socket.sent('game:reconnect'), []);
  assert.deepEqual(t.socket.sent('game:spectate'), [{ roomId: 'room-7', username: 'Player' }]);
  t.socket.server('game:spectate:joined', { roomId: 'room-7', players, publicState: table(), rules: CHKOBE_RULES, spectatorCount: 1 });
  t.socket.server('spectators:count', { count: 3 });
  assert.equal(t.session.getState().spectators, 3);
  t.session.play('K_hearts');
  t.session.draw();
  t.session.resign();
  assert.deepEqual([t.socket.sent('chkobe:play'), t.socket.sent('chkobe:draw'), t.socket.sent('game:resign')], [[], [], []]);
});

test('a spectator token with no ?room= is a clear dead end and opens no socket', () => {
  const t = setup(claims({ role: 'spectator', playerId: 'spectator_1' }));
  assert.equal(t.session.getState().fatal?.code, 'MISSING_ROOM');
  t.session.start();
  assert.equal(t.sockets.length, 0);
});

test('an unsupported match type is a dead end and opens no socket', () => {
  const t = setup(claims({ matchType: 'weird' }));
  assert.equal(t.session.getState().fatal?.code, 'UNSUPPORTED');
  t.session.start();
  assert.equal(t.sockets.length, 0);
});

test('resign is sent in a two-player game and never in a bigger one', () => {
  const two = setup(claims());
  freshVisit(two);
  two.socket.server('game:started', startedPayload());
  two.session.resign();
  assert.deepEqual(two.socket.sent('game:resign'), [{ roomId: 'r1', playerId: 'me' }]);

  const four = setup(claims());
  freshVisit(four);
  const names = [...players, { id: 'p3', username: 'Cy' }, { id: 'p4', username: 'Di' }];
  four.socket.server('game:started', startedPayload({ players: names, publicState: table({}, card('5', 'hearts'), [3, 3, 3, 3]) }));
  four.session.resign();
  assert.deepEqual(four.socket.sent('game:resign'), [], 'the server\'s resign handler is only safe for two players');
});

test('AFK warning from the server, and it clears on the next play or draw (the server sends no cleared event)', () => {
  const t = setup(claims(), { now: () => 1000 });
  freshVisit(t);
  t.socket.server('game:started', startedPayload());
  t.socket.server('chkobe:afk_warning', { playerId: 'me', secondsRemaining: 30, expiresAt: 31_000 });
  assert.deepEqual(t.session.getState().afk, { playerId: 'me', deadline: 31_000 });
  t.socket.server('chkobe:drew', { playerId: 'them', count: 1, publicState: table({ currentTurn: 0 }, card('5', 'hearts'), [3, 4]) });
  assert.equal(t.session.getState().afk, null);
});

test('table events: check called, penalty, forfeit, and an opponent going offline then back', () => {
  const t = setup(claims());
  freshVisit(t);
  const three = [...players, { id: 'p3', username: 'Cy' }];
  t.socket.server('game:started', startedPayload({ players: three, publicState: table({}, card('5', 'hearts'), [3, 3, 3]) }));
  t.socket.server('chkobe:check_declared', { playerId: 'them' });
  t.socket.server('chkobe:check_penalty', { playerId: 'them' });
  t.socket.server('player:disconnected', { playerId: 'them' });
  assert.deepEqual(t.session.getState().offlinePlayers, ['them']);
  t.socket.server('player:reconnected', { playerId: 'them' });
  assert.deepEqual(t.session.getState().offlinePlayers, []);
  t.socket.server('chkobe:player_forfeited', { playerId: 'p3', reason: 'afk_timeout', publicState: table({}, card('5', 'hearts'), [3, 3]) });
  assert.equal(t.session.getState().shown!.players.length, 2);
  assert.equal(t.session.getState().feed.length, 3);
});

test('mid-match drop: plays are not sent while offline; on return the seat is asked for again', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', startedPayload());
  t.socket.connected = false;
  t.socket.server('disconnect', 'transport close');
  assert.equal(t.session.getState().connected, false);
  t.session.play('K_hearts');
  assert.deepEqual(t.socket.sent('chkobe:play'), []);
  t.socket.open();
  assert.equal(t.socket.sent('game:reconnect').length, 2);
  t.socket.server('game:reconnected', { roomId: 'r1', players, hand: HAND, publicState: table(), rules: CHKOBE_RULES, rulesVersion: RULES_VERSION });
  assert.equal(t.session.getState().phase, 'playing');
  assert.equal(t.session.getState().resuming, false);
  assert.deepEqual(t.session.playable(), ['K_hearts', '5_spades']);
});

test('mid-match drop, and the match is gone when we come back: closed, and no queueing', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', startedPayload());
  t.socket.server('disconnect', 'transport close');
  t.socket.open();
  t.socket.server('game:reconnect:failed', { reason: 'match_over' });
  assert.equal(t.session.getState().phase, 'closed');
  assert.equal(t.socket.sent('matchmaking:join').length, 1, 'only the first, original join');
  assert.equal(t.socket.disconnectCalls, 1);
});

test('when the server closes the connection, the client reconnects (socket.io will not)', () => {
  const t = setup(claims());
  t.session.start();
  t.socket.open();
  t.socket.server('disconnect', 'io server disconnect');
  assert.equal(t.socket.connectCalls, 2);
});

test('an expired token is fatal: message, socket closed, nothing else processed', () => {
  const t = setup(claims());
  t.session.start();
  const s = t.socket;
  s.server('connect_error', { message: 'Unauthorized', data: { code: 'TOKEN_EXPIRED' } });
  assert.equal(t.session.getState().fatal?.code, 'TOKEN_EXPIRED');
  assert.equal(s.disconnectCalls, 1);
  s.server('game:started', startedPayload());
  assert.equal(t.session.getState().phase, 'closed');
});

test('a network error is not fatal: socket.io keeps retrying', () => {
  const t = setup(claims());
  t.session.start();
  t.socket.server('connect_error', { message: 'xhr poll error' });
  assert.equal(t.session.getState().fatal, null);
  assert.equal(t.socket.disconnectCalls, 0);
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
});

test('stop closes the socket and ignores late events; start again (StrictMode) gets a clean new socket', () => {
  const t = setup(claims());
  t.session.start();
  const first = t.socket;
  t.session.stop();
  assert.equal(first.disconnectCalls, 1);
  first.server('game:started', startedPayload());
  assert.equal(t.session.getState().phase, 'connecting', 'the late event from the old socket was ignored');
  t.session.start();
  assert.equal(t.sockets.length, 2);
  assert.notEqual(t.socket, first);
});

test('subscribers are told about changes, and can unsubscribe', () => {
  const t = setup(claims());
  let calls = 0;
  const off = t.session.subscribe(() => { calls++; });
  t.session.start();
  t.socket.open();
  assert.ok(calls >= 1);
  const before = calls;
  off();
  t.socket.server('game:reconnect:failed', {});
  assert.equal(calls, before);
});

test('what the client sends never includes the token or rules facts: plays carry only room, player, card and the choices the player made', () => {
  const t = setup(claims());
  freshVisit(t);
  t.socket.server('game:started', startedPayload());
  t.session.play('K_hearts');
  for (const e of t.socket.emitted) {
    const text = JSON.stringify(e.args);
    assert.ok(!/token|rules|sess\.|eyJ/i.test(text.replace(/sessionId/g, '')), `${e.event}: ${text}`);
  }
  assert.deepEqual(Object.keys(t.socket.sent('chkobe:play')[0]).sort(), ['cardId', 'playerId', 'roomId']);
});
