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

// ── the clock: limits from the server, and a countdown counted on this device ─────────────────────
import { CLOCK_MARGIN_MS, afkCountdown } from '../src/app/games/ludo/_lib/machine';

const LIMITS = { rollMs: 15_000, rollWarnMs: 11_250, moveMs: 30_000, moveWarnMs: 22_500, clamped: false };
// The server says "it is 1,000,000 here; the clock for p0's roll runs out at 1,015,000". This device's clock read 500 when that arrived.
const SERVER_CLOCK = { playerId: 'p0', action: 'roll', timeoutMs: 15_000, warnMs: 11_250, deadline: 1_015_000, serverNow: 1_000_000 };
const startedAt = (at: number, extra: object = {}): Action => ({ ...(started(wire(), { afk: LIMITS, clock: SERVER_CLOCK, serverNow: 1_000_000, ...extra }) as any), at });

test('game:started carries the effective limits and the running clock; both are adopted', () => {
  const s = run(fresh(), startedAt(500));
  assert.deepEqual(s.limits, LIMITS);
  assert.deepEqual(s.clock, { playerId: 'p0', action: 'roll', timeoutMs: 15_000, warnMs: 11_250, deadline: 15_500 });
});

test('a server that sends neither (an older one) leaves both empty and everything else works', () => {
  const s = run(fresh(), started(wire()));
  assert.equal(s.limits, null);
  assert.equal(s.clock, null);
  assert.equal(afkCountdown(s, 123), null);
});

test('malformed limits or clock are ignored, never half-applied', () => {
  for (const bad of [null, 'x', 5, {}, { rollMs: 15_000 }, { ...LIMITS, rollMs: 'x' }, { ...LIMITS, moveMs: -1 }, { ...LIMITS, rollWarnMs: NaN }]) {
    assert.equal(run(fresh(), started(wire(), { afk: bad })).limits, null, JSON.stringify(bad));
  }
  for (const bad of [null, 'x', {}, { ...SERVER_CLOCK, action: 'jump' }, { ...SERVER_CLOCK, playerId: 7 }, { ...SERVER_CLOCK, deadline: 'soon' }, { ...SERVER_CLOCK, timeoutMs: Infinity }]) {
    assert.equal(run(fresh(), startedAt(500, { clock: bad })).clock, null, JSON.stringify(bad));
  }
  assert.equal(run(fresh(), { ...(started(wire(), { clock: SERVER_CLOCK }) as any) }).clock, null, 'no serverNow: nothing to convert with');
  assert.equal(run(fresh(), started(wire(), { clock: SERVER_CLOCK, serverNow: 1_000_000 })).clock, null, 'no arrival time: nothing to convert with');
});

test('the countdown: full turn, then the warning window, then zero, counted on this device', () => {
  const s = run(fresh(), startedAt(500));
  const at = (now: number) => afkCountdown(s, now)!;
  assert.equal(CLOCK_MARGIN_MS, 500);
  // remaining = clock deadline (15,500) - now - 500 margin = 15,000 - now
  assert.deepEqual([at(500).remainingMs, at(500).secondsLeft, at(500).warning, at(500).expired], [14_500, 15, false, false]);
  assert.equal(at(500).action, 'roll');
  assert.equal(at(500).source, 'clock');
  assert.ok(Math.abs(at(500).fraction! - 14_500 / 15_000) < 1e-9);
  assert.equal(at(11_000).warning, false);            // 4,000 left: the server has not warned yet (it warns at 3,750 left)
  assert.deepEqual([at(11_250).warning, at(11_250).secondsLeft], [true, 4]); // exactly where the server's warning fires
  assert.deepEqual([at(14_000).warning, at(14_000).secondsLeft, at(14_000).expired], [true, 1, false]);
  assert.deepEqual([at(15_000).expired, at(15_000).secondsLeft, at(15_000).remainingMs, at(15_000).fraction], [true, 0, 0, 0]);
  assert.deepEqual([at(99_999).expired, at(99_999).secondsLeft], [true, 0]); // long past: never negative
});

test('zero is reached BEFORE the server’s deadline, so nobody sees time left and is then removed', () => {
  const s = run(fresh(), startedAt(500));
  const serverDeadlineOnThisClock = s.clock!.deadline; // 15,500
  assert.equal(afkCountdown(s, serverDeadlineOnThisClock - CLOCK_MARGIN_MS)!.expired, true);
  assert.equal(afkCountdown(s, serverDeadlineOnThisClock - CLOCK_MARGIN_MS - 1)!.expired, false);
  assert.ok(afkCountdown(s, serverDeadlineOnThisClock - CLOCK_MARGIN_MS)!.remainingMs === 0);
});

test('a wrong device clock does not matter: only the offset measured at arrival is used', () => {
  const same = (skew: number) => {
    const s = run(fresh(), startedAt(500 + skew));
    return afkCountdown(s, 500 + skew + 3_000)!; // three seconds after arrival, on that device's own clock
  };
  const base = same(0);
  for (const skew of [-1_000_000, 600_000, 86_400_000]) {
    const c = same(skew);
    assert.deepEqual([c.remainingMs, c.secondsLeft, c.warning], [base.remainingMs, base.secondsLeft, base.warning], `skew ${skew}`);
  }
});

test('ludo:turn_clock replaces the clock; the move clock carries its own (longer) limit; a malformed event changes nothing', () => {
  let s = run(fresh(), startedAt(500));
  s = reduce(s, { type: 'turn_clock', payload: { playerId: 'p1', action: 'move', timeoutMs: 30_000, warnMs: 22_500, deadline: 2_030_000, serverNow: 2_000_000 }, at: 700 });
  assert.deepEqual(s.clock, { playerId: 'p1', action: 'move', timeoutMs: 30_000, warnMs: 22_500, deadline: 30_700 });
  const c = afkCountdown(s, 700)!;
  assert.deepEqual([c.playerId, c.action, c.secondsLeft, c.warning], ['p1', 'move', 30, false]); // 29,500 remaining, ceil -> 30
  const before = s;
  assert.equal(reduce(s, { type: 'turn_clock', payload: { nope: true }, at: 1 }), before);
  assert.equal(reduce(s, { type: 'turn_clock', payload: null, at: 1 }), before);
});

test('the clock ends with the turn: a roll, a move, a forfeit and the end of the game all clear it', () => {
  const w0 = wire({ 0: [5] });
  const base = run(fresh(), startedAt(500, {}), { type: 'turn_clock', payload: { ...SERVER_CLOCK }, at: 500 });
  assert.notEqual(base.clock, null);
  const r = serverRoll(w0, 'p0', 3);
  assert.equal(reduce(run(fresh(), started(w0), { type: 'turn_clock', payload: SERVER_CLOCK, at: 500 }), { type: 'rolled', payload: r }).clock, null);
  const dice2 = wire({ 0: [5] }, { dice: 2 });
  const withClockState = run(fresh(), started(dice2), { type: 'turn_clock', payload: SERVER_CLOCK, at: 500 });
  assert.notEqual(withClockState.clock, null);
  assert.equal(reduce(withClockState, { type: 'moved', payload: serverMove(dice2, 'p0', 'red_0') }).clock, null);
  assert.equal(reduce(withClockState, { type: 'forfeited', payload: { playerId: 'p1', reason: 'afk_timeout', state: dice2 } }).clock, null);
  assert.equal(reduce(withClockState, { type: 'game_over', payload: { winner: 'p0', winners: [], reason: 'afk_timeout' } }).clock, null);
  assert.equal(afkCountdown(reduce(withClockState, { type: 'game_over', payload: { winner: 'p0', winners: [], reason: 'afk_timeout' } }), 1), null, 'no countdown once the game is over');
});

test('reconnect and spectate resume the countdown from the clock the server sent', () => {
  const resumed = run(fresh(), { type: 'resumed', at: 2_000, payload: { roomId: 'r1', playerId: 'p0', players: PLAYERS, color: 'red', state: wire(), rules: LUDO_RULES, afk: LIMITS, clock: { ...SERVER_CLOCK, deadline: 1_009_000 }, serverNow: 1_004_000 } });
  assert.equal(afkCountdown(resumed, 2_000)!.remainingMs, 5_000 - CLOCK_MARGIN_MS); // 5 s were left when it reconnected
  const watching = run(fresh('viewer', 'spectator'), { type: 'spectating', at: 100, payload: { roomId: 'r1', players: PLAYERS, state: wire(), rules: LUDO_RULES, afk: LIMITS, clock: SERVER_CLOCK, serverNow: 1_000_000, spectatorCount: 1 } });
  assert.deepEqual(watching.limits, LIMITS);
  assert.equal(watching.clock?.playerId, 'p0');
});

test('without a clock the server’s warning event is the fallback, and a clock wins when both exist', () => {
  const warned = run(fresh(), started(wire()), { type: 'afk_warning', payload: { playerId: 'p0', secondsRemaining: 4, expiresAt: 1 }, at: 10_000 });
  const f = afkCountdown(warned, 10_000)!;
  assert.deepEqual([f.source, f.action, f.secondsLeft, f.warning, f.fraction], ['warning', null, 4, true, null]);
  const both = run(warned, { type: 'turn_clock', payload: { ...SERVER_CLOCK, deadline: 1_015_000 }, at: 500 });
  assert.equal(afkCountdown(both, 10_000)!.source, 'clock');
});

test('the countdown shows only while a match is being played', () => {
  assert.equal(afkCountdown(fresh(), 0), null);
  assert.equal(afkCountdown(run(fresh(), startedAt(500), { type: 'game_over', payload: {} }), 0), null);
});
