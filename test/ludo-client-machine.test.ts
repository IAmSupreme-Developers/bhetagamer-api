import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, toWire, applyRoll, applyMove, LUDO_RULES, RULES_VERSION } from '@beta-gamer/ludo';
import type { LudoWireState } from '@beta-gamer/ludo';
import {
  canRoll, compareRules, initialClientState, isMyTurn, legalMoves, moveBlocker, myRank, reduce, rollBlocker, sameJson, verdictFor,
} from '../src/app/games/ludo/_lib/machine';
import type { Action, ClientState } from '../src/app/games/ludo/_lib/machine';

// ── fixtures ────────────────────────────────────────────────────────────────
/** A wire state with the given token positions (index 0 = first player), turn, and pending die. */
function wire(positions: Record<number, number[]> = {}, o: { turn?: number; dice?: number; players?: number; sixes?: number } = {}): LudoWireState {
  const n = o.players ?? 2;
  const s = initialState(Array.from({ length: n }, (_, i) => `p${i}`));
  Object.entries(positions).forEach(([pi, list]) => list.forEach((pos, j) => { s.players[+pi].tokens[j].position = pos; s.players[+pi].tokens[j].finished = pos === 57; }));
  s.currentTurn = o.turn ?? 0;
  if (o.dice !== undefined) { s.dice = o.dice; s.rolled = true; }
  s.consecutiveSixes = o.sixes ?? 0;
  return toWire(s);
}
const PLAYERS = [{ id: 'p0', username: 'Ann' }, { id: 'p1', username: 'Bob' }];
const started = (state: LudoWireState, extra: object = {}): Action => ({ type: 'started', payload: { roomId: 'r1', players: PLAYERS, color: 'red', state, rules: LUDO_RULES, ...extra } });
const run = (s: ClientState, ...actions: Action[]) => actions.reduce(reduce, s);
const fresh = (id = 'p0', role: 'player' | 'spectator' = 'player') => initialClientState({ playerId: id, role });
/** What the server sends after p0 rolls `dice` from `before` (the package is the server's own rules). */
function serverRoll(before: LudoWireState, playerId: string, dice: number) {
  const r = applyRoll(before as any, { playerId, dice });
  assert.equal(r.ok, true);
  return { playerId, dice, state: toWire((r as any).state, { events: (r as any).events }) };
}
function serverMove(before: LudoWireState, playerId: string, tokenId: string) {
  const r = applyMove(before as any, { playerId, tokenId });
  assert.equal(r.ok, true);
  return { playerId, tokenId, state: toWire((r as any).state, { events: (r as any).events }), hasCapture: false };
}

// ── start, resume, spectate ─────────────────────────────────────────────────
test('game:started: playing, the seat, the players, the colour; the first snapshot is checked against the package', () => {
  const s = run(fresh(), { type: 'connected' }, started(wire()));
  assert.equal(s.phase, 'playing');
  assert.equal(s.roomId, 'r1');
  assert.equal(s.color, 'red');
  assert.deepEqual(s.players.map(p => p.username), ['Ann', 'Bob']);
  assert.deepEqual(s.agreement, { agreed: 1, disagreed: 0, last: null });
  assert.equal(s.shown, s.confirmed);
  assert.equal(isMyTurn(s), true);
});

test('game:reconnected restores the match and the AFK deadline', () => {
  const s = run(fresh(), { type: 'connected' }, { type: 'resumed', payload: { roomId: 'r1', playerId: 'p0', players: PLAYERS, color: 'red', state: wire({ 0: [5] }, { dice: 2 }), rules: LUDO_RULES, afkWarning: { playerId: 'p0', expiresAt: 99_000 } } });
  assert.equal(s.phase, 'playing');
  assert.equal(s.resuming, false);
  assert.deepEqual(s.afk, { playerId: 'p0', deadline: 99_000 });
  assert.deepEqual(legalMoves(s), ['red_0']);
});

test('a fresh visit: the reconnect probe fails quietly (no error, not closed)', () => {
  let s = run(fresh(), { type: 'connected' });
  assert.equal(s.resuming, true);
  s = reduce(s, { type: 'server_error', message: 'Reconnection failed' });
  assert.equal(s.notice, null);
  s = reduce(s, { type: 'resume_failed' });
  assert.equal(s.phase, 'connecting');
  assert.equal(s.fatal, null);
});

test('resume failing in the middle of a match means the match is gone', () => {
  const s = run(fresh(), started(wire()), { type: 'resume_failed' });
  assert.equal(s.phase, 'closed');
  assert.equal(s.fatal?.code, 'MATCH_OVER');
});

test('spectating: a viewer cannot roll or move, and sees the count', () => {
  const s = run(fresh('viewer', 'spectator'), { type: 'spectating', payload: { roomId: 'r1', players: PLAYERS, state: wire({ 0: [5] }, { dice: 2 }), rules: LUDO_RULES, spectatorCount: 3 } });
  assert.equal(s.phase, 'playing');
  assert.equal(s.role, 'spectator');
  assert.equal(s.spectators, 3);
  assert.deepEqual(legalMoves(s), []);
  assert.equal(canRoll(s), false);
  assert.equal(moveBlocker(s, 'red_0'), 'Not in a match.');
});

// ── the roll button and the die ─────────────────────────────────────────────
test('roll: allowed on my turn with no die pending, refused with the package reason otherwise', () => {
  const mine = run(fresh('p0'), started(wire()));
  assert.equal(rollBlocker(mine), null);
  assert.equal(rollBlocker(run(fresh('p1'), started(wire()))), 'Not your turn.');
  assert.equal(rollBlocker(run(fresh('p0'), started(wire({ 0: [5] }, { dice: 2 })))), 'Move a token first.');
  assert.equal(rollBlocker(fresh()), 'Not in a match.');
});

test('roll_request locks the button until the server answers; a second request does nothing', () => {
  let s = run(fresh(), started(wire()), { type: 'roll_request' });
  assert.deepEqual(s.pending, { kind: 'roll' });
  assert.equal(canRoll(s), false);
  assert.equal(rollBlocker(s), 'Waiting for the server…');
  const again = reduce(s, { type: 'roll_request' });
  assert.equal(again, s);
});

test('the server rolls: the state is replaced, the die is remembered, and the package agrees with the server', () => {
  const before = wire({ 0: [5] });
  let s = run(fresh(), started(before), { type: 'roll_request' });
  s = reduce(s, { type: 'rolled', payload: serverRoll(before, 'p0', 3) });
  assert.equal(s.pending, null);
  assert.deepEqual(s.lastRoll, { playerId: 'p0', dice: 3, seq: 1 });
  assert.equal(s.confirmed?.dice, 3);
  assert.deepEqual(legalMoves(s), ['red_0']);
  assert.equal(s.agreement.disagreed, 0);
  assert.equal(s.agreement.agreed, 2); // the first snapshot and this roll
});

test('a roll with nothing to move: turn passes, the die is still shown, nothing is movable', () => {
  const before = wire();
  const s = run(fresh(), started(before), { type: 'rolled', payload: serverRoll(before, 'p0', 3) });
  assert.equal(s.confirmed?.dice, null);
  assert.equal(s.confirmed?.currentTurn, 1);
  assert.equal(s.lastRoll?.dice, 3);
  assert.equal(isMyTurn(s), false);
  assert.equal(s.agreement.disagreed, 0);
});

test("another player's roll and move are checked too (the package replays every action)", () => {
  const w0 = wire({ 1: [20] }, { turn: 1 });
  let s = run(fresh('p0'), started(w0));
  const r = serverRoll(w0, 'p1', 4);
  s = reduce(s, { type: 'rolled', payload: r });
  s = reduce(s, { type: 'moved', payload: serverMove(r.state, 'p1', 'blue_0') });
  assert.equal(s.agreement.disagreed, 0);
  assert.equal(s.agreement.agreed, 3);
  assert.equal(s.confirmed?.players[1].tokens[0].position, 24);
});

// ── moving, optimistically ──────────────────────────────────────────────────
test('click a legal token: the move is drawn at once, nothing is final until the server confirms', () => {
  const before = wire({ 0: [5] }, { dice: 2 });
  let s = run(fresh(), started(before));
  assert.equal(moveBlocker(s, 'red_0'), null);
  s = reduce(s, { type: 'move_request', tokenId: 'red_0' });
  assert.equal(s.shown?.players[0].tokens[0].position, 7);
  assert.equal(s.confirmed?.players[0].tokens[0].position, 5);
  assert.equal(s.pending?.kind, 'move');
  assert.deepEqual(legalMoves(s), []); // no second click while it is in flight
});

test('the server confirms the move: the prediction matched', () => {
  const before = wire({ 0: [5] }, { dice: 2 });
  let s = run(fresh(), started(before), { type: 'move_request', tokenId: 'red_0' });
  const predicted = (s.pending as any).predicted;
  const server = serverMove(before, 'p0', 'red_0');
  assert.deepEqual(predicted, server.state);
  s = reduce(s, { type: 'moved', payload: server });
  assert.equal(s.pending, null);
  assert.equal(s.shown, s.confirmed);
  assert.equal(s.agreement.disagreed, 0);
});

test('an illegal click is never sent: a token in base without a six, the wrong die, not your turn', () => {
  const s = run(fresh(), started(wire({ 0: [5] }, { dice: 2 })));
  assert.equal(moveBlocker(s, 'red_1'), 'That token cannot move 2.');
  assert.equal(moveBlocker(s, 'blue_0'), 'That token cannot move 2.');
  assert.equal(moveBlocker(s, 'nope'), 'That token cannot move 2.');
  assert.equal(reduce(s, { type: 'move_request', tokenId: 'red_1' }), s); // unchanged
  assert.equal(moveBlocker(run(fresh(), started(wire({ 0: [5] }))), 'red_0'), 'Roll the die first.');
  assert.equal(moveBlocker(run(fresh('p1'), started(wire({ 1: [5] }, { dice: 2 }))), 'blue_0'), 'Not your turn.');
});

test('the server refuses the move (error): snap back to the last server state and say why', () => {
  const before = wire({ 0: [5] }, { dice: 2 });
  let s = run(fresh(), started(before), { type: 'move_request', tokenId: 'red_0' });
  s = reduce(s, { type: 'server_error', message: 'Not your turn' });
  assert.equal(s.pending, null);
  assert.equal(s.shown, s.confirmed);
  assert.equal(s.shown?.players[0].tokens[0].position, 5);
  assert.equal(s.notice, 'Not your turn');
});

test('no answer in time: the move snaps back with an explanation; a roll just unlocks', () => {
  const before = wire({ 0: [5] }, { dice: 2 });
  let s = run(fresh(), started(before), { type: 'move_request', tokenId: 'red_0' }, { type: 'pending_timeout' });
  assert.equal(s.shown?.players[0].tokens[0].position, 5);
  assert.match(s.notice!, /undone/);
  s = run(fresh(), started(wire()), { type: 'roll_request' }, { type: 'pending_timeout' });
  assert.equal(s.pending, null);
  assert.equal(canRoll(s), true);
  assert.equal(reduce(s, { type: 'pending_timeout' }), s); // nothing pending: unchanged
});

test('losing the connection with a move in flight drops it (the server would refuse it anyway)', () => {
  const s = run(fresh(), started(wire({ 0: [5] }, { dice: 2 })), { type: 'move_request', tokenId: 'red_0' }, { type: 'disconnected' });
  assert.equal(s.pending, null);
  assert.equal(s.shown?.players[0].tokens[0].position, 5);
  assert.equal(s.connected, false);
});

// ── the package versus the server ───────────────────────────────────────────
test('if the server disagrees with the package, it is counted and described (not hidden)', () => {
  const before = wire({ 0: [5] }, { dice: 2 });
  const server = serverMove(before, 'p0', 'red_0');
  server.state.players[0].tokens[0].position = 99; // a server that moved the token somewhere else
  const s = run(fresh(), started(before), { type: 'moved', payload: server });
  assert.equal(s.agreement.disagreed, 1);
  assert.match(s.agreement.last!, /differs from the server/);
  assert.equal(s.confirmed?.players[0].tokens[0].position, 99); // the server still wins on screen
});

test('a server move the package would refuse is a disagreement too', () => {
  const before = wire({ 0: [5] }, { dice: 2 });
  const s = run(fresh(), started(before), { type: 'moved', payload: { playerId: 'p0', tokenId: 'red_3', state: wire({ 0: [5, -1, -1, 7] }) } });
  assert.equal(s.agreement.disagreed, 1);
  assert.match(s.agreement.last!, /package rejects/);
});

test('a server that lists different legal moves than the package derives is flagged at the snapshot', () => {
  const bad = wire({ 0: [5] }, { dice: 2 });
  bad.movableTokens = ['red_0', 'red_1'];
  const s = run(fresh(), started(bad));
  assert.equal(s.agreement.disagreed, 1);
  assert.match(s.agreement.last!, /legal moves differ/);
});

test('rules: a newer server major turns local checks off; the server decides (its movable list is used)', () => {
  const major = parseInt(RULES_VERSION.split('.')[0], 10);
  assert.equal(compareRules(undefined), 'unknown');
  assert.equal(compareRules(RULES_VERSION), 'same');
  assert.equal(compareRules(`${major}.9.9`), 'same'); // minor and patch never matter
  assert.equal(compareRules(`${major + 1}.0.0`), 'server_newer');
  if (major > 0) assert.equal(compareRules(`${major - 1}.0.0`), 'client_newer');
  assert.equal(compareRules('nonsense'), 'unknown');
  assert.equal(compareRules(7), 'unknown');
  const w = wire({ 0: [5, 9] }, { dice: 2 });
  const s = run(fresh(), started(w, { rulesVersion: `${major + 1}.0.0` }));
  assert.equal(s.prediction, false);
  assert.equal(s.rulesRelation, 'server_newer');
  assert.deepEqual(legalMoves(s), w.movableTokens);
  assert.equal(moveBlocker(s, w.movableTokens[0]), null);
  assert.equal(s.agreement.agreed + s.agreement.disagreed, 0); // no checking at all
});

// ── the rest of a match ─────────────────────────────────────────────────────
test('AFK warning: the deadline comes from the seconds remaining on THIS clock; any roll or move clears it', () => {
  let s = run(fresh(), started(wire()), { type: 'afk_warning', payload: { playerId: 'p0', secondsRemaining: 4, expiresAt: 1 }, at: 10_000 });
  assert.deepEqual(s.afk, { playerId: 'p0', deadline: 14_000 });
  s = reduce(s, { type: 'afk_warning', payload: { playerId: 'p0' }, at: 1 }); // malformed: ignored
  assert.deepEqual(s.afk, { playerId: 'p0', deadline: 14_000 });
  s = reduce(s, { type: 'rolled', payload: serverRoll(wire(), 'p0', 3) });
  assert.equal(s.afk, null);
});

test('a player forfeits for inactivity: the state is replaced, they leave the list, and everyone is told', () => {
  const before = wire({}, { players: 3 });
  const players3 = [...PLAYERS, { id: 'p2', username: 'Cy' }];
  let s = run(fresh('p0'), { type: 'started', payload: { roomId: 'r1', players: players3, color: 'red', state: before, rules: LUDO_RULES } });
  const after = toWire({ ...(before as any), players: before.players.filter(p => p.id !== 'p1'), currentTurn: 1 } as any);
  s = reduce(s, { type: 'forfeited', payload: { playerId: 'p1', reason: 'afk_timeout', state: after } });
  assert.deepEqual(s.players.map(p => p.id), ['p0', 'p2']);
  assert.equal(s.confirmed?.players.length, 2);
  assert.match(s.notice!, /Bob was removed/);
  assert.equal(s.phase, 'playing');
});

test('I am the one who forfeited: the page closes with an explanation', () => {
  const before = wire({}, { players: 3 });
  const s = run(fresh('p0'), started(before), { type: 'forfeited', payload: { playerId: 'p0', reason: 'afk_timeout', state: before } });
  assert.equal(s.phase, 'closed');
  assert.equal(s.fatal?.code, 'FORFEITED');
});

test('game over: ranks, the verdict from my side, and the reason', () => {
  const w = wire({ 0: [57, 57, 57, 56] }, { dice: 1 });
  let s = run(fresh('p0'), started(w), { type: 'moved', payload: serverMove(w, 'p0', 'red_3') });
  assert.equal(s.confirmed?.gameOver, true);
  assert.equal(myRank(s), 1);
  s = reduce(s, { type: 'game_over', payload: { winner: 'p0', winners: ['p0', 'p1'], reason: 'game_over' } });
  assert.equal(s.phase, 'over');
  assert.equal(verdictFor(s), 'win');
  assert.equal(verdictFor({ ...s, playerId: 'p1' }), 'lose');
  assert.equal(verdictFor({ ...s, role: 'spectator' }), 'ended');
  assert.deepEqual(s.outcome?.winners, ['p0', 'p1']);
});

test('connect errors: expired and invalid tokens are fatal, network trouble is not', () => {
  assert.equal(reduce(fresh(), { type: 'connect_error', code: 'TOKEN_EXPIRED', message: 'x' }).fatal?.code, 'TOKEN_EXPIRED');
  assert.equal(reduce(fresh(), { type: 'connect_error', code: 'TOKEN_INVALID', message: 'x' }).fatal?.code, 'TOKEN_INVALID');
  assert.equal(reduce(fresh(), { type: 'connect_error', message: 'Unauthorized' }).fatal?.code, 'UNAUTHORIZED');
  const net = reduce(fresh(), { type: 'connect_error', message: 'xhr poll error' });
  assert.equal(net.fatal, null);
  assert.equal(net.connected, false);
});

test('joining a private room: not found, full, started are shown against the waiting room', () => {
  let s = run(fresh(), { type: 'connected' }, { type: 'waiting', kind: 'join', roomCode: 'ABC123' });
  s = reduce(s, { type: 'server_error', message: 'Room not found', code: 'ROOM_NOT_FOUND' });
  assert.equal(s.waiting?.joinProblem, 'not_found');
  s = reduce(s, { type: 'server_error', message: 'Room is full', code: 'ROOM_FULL' });
  assert.equal(s.waiting?.joinProblem, 'full');
  assert.equal(reduce(s, { type: 'server_error', message: 'x', code: 'PLAYER_NOT_IN_SESSION' }).fatal?.code, 'PLAYER_NOT_IN_SESSION');
});

test('waiting rooms, peers going offline and online, the host seeing the code', () => {
  let s = run(fresh(), { type: 'waiting', kind: 'queue' });
  assert.deepEqual(s.waiting, { kind: 'queue' });
  s = reduce(s, { type: 'room_created', roomId: 'r9', roomCode: 'ZZZ999' });
  assert.deepEqual([s.waiting?.kind, s.waiting?.roomCode, s.roomId], ['host', 'ZZZ999', 'r9']);
  s = run(s, { type: 'peer_offline', playerId: 'p1' }, { type: 'peer_offline', playerId: 'p1' });
  assert.deepEqual(s.offlinePlayers, ['p1']);
  assert.deepEqual(reduce(s, { type: 'peer_online', playerId: 'p1' }).offlinePlayers, []);
});

test('a new game:started replaces everything from the last match', () => {
  const over = run(fresh(), started(wire()), { type: 'game_over', payload: { winner: 'p0', winners: ['p0'], reason: 'game_over' } });
  const s = reduce(over, started(wire({ 1: [3] })));
  assert.equal(s.phase, 'playing');
  assert.equal(s.outcome, null);
  assert.equal(s.confirmed?.players[1].tokens[0].position, 3);
});

test('state stays plain JSON through a whole exchange, and the reducer never mutates its input', () => {
  const before = wire({ 0: [5] }, { dice: 2 });
  let s = run(fresh(), started(before), { type: 'move_request', tokenId: 'red_0' });
  const frozen = JSON.stringify(s);
  reduce(s, { type: 'server_error', message: 'x' });
  reduce(s, { type: 'moved', payload: serverMove(before, 'p0', 'red_0') });
  assert.equal(JSON.stringify(s), frozen);
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
});

test('sameJson ignores key order and undefined, but not values', () => {
  assert.equal(sameJson({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }), true);
  assert.equal(sameJson({ a: 1, x: undefined }, { a: 1 }), true);
  assert.equal(sameJson({ a: 1 }, { a: 2 }), false);
  assert.equal(sameJson([1, 2], [2, 1]), false);
  assert.equal(sameJson({ a: 1 }, [1]), false);
});
