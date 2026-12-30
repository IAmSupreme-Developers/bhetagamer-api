import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, applyRoll, applyMove, removePlayer, status, cloneState } from '../src/engine';
import { legalTokenMoves } from '../src/movement';
import { LUDO_RULES, LUDO_RULES_CLASSIC } from '../src/rules';
import type { Applied, LudoEvent, LudoRules, LudoState } from '../src/types';
import { buildState } from './helpers/build-state';
import { LudoEngine } from '../reference/LudoEngine';
import { LUDO_RULES as REF_RULES } from '../reference/rules';
import { forceRoll } from './helpers/reference';
import { toWire } from '../src/wire';

type Ok = Extract<Applied, { ok: true }>;
const ok = (a: Applied): Ok => { assert.equal(a.ok, true, JSON.stringify(a)); return a as Ok; };
const roll = (s: LudoState, playerId: string, dice: number, r: LudoRules = LUDO_RULES) => ok(applyRoll(s, { playerId, dice }, r));
const move = (s: LudoState, playerId: string, tokenId: string, r: LudoRules = LUDO_RULES) => ok(applyMove(s, { playerId, tokenId }, r));
const reason = (a: Applied) => (a.ok ? 'ok' : a.reason);
const types = (e: LudoEvent[]) => e.map(x => x.type);
const pos = (s: LudoState, p: number, t: number) => s.players[p].tokens[t].position;

// ── initialState ────────────────────────────────────────────────────────────
test('initialState: shape, colours, token ids', () => {
  const s = initialState(['a', 'b', 'c']);
  assert.deepEqual(s.players.map(p => p.color), ['red', 'blue', 'yellow']);
  assert.deepEqual(s.players[1].tokens.map(t => t.id), ['blue_0', 'blue_1', 'blue_2', 'blue_3']);
  assert.ok(s.players.every(p => p.tokens.every(t => t.position === -1 && !t.finished)));
  assert.deepEqual([s.currentTurn, s.dice, s.rolled, s.consecutiveSixes, s.gameOver, s.winners], [0, null, false, 0, false, []]);
  assert.equal('movableTokens' in s, false);
  assert.equal('lastEvent' in s, false);
});
test('initialState: explicit colours, tokensPerPlayer, RangeError', () => {
  assert.deepEqual(initialState(['a', 'b'], ['green', 'yellow']).players.map(p => p.color), ['green', 'yellow']);
  assert.equal(initialState(['a'], undefined, { ...LUDO_RULES, tokensPerPlayer: 2 }).players[0].tokens.length, 2);
  assert.throws(() => initialState([]), RangeError);
  assert.throws(() => initialState(['a', 'b', 'c', 'd', 'e']), RangeError);
  assert.throws(() => initialState(['a', 'b'], ['red']), RangeError);
});
test('functions never mutate their input', () => {
  const s = buildState(['red', 'blue'], { 0: [5] });
  const before = JSON.stringify(s);
  const r = roll(s, 'p0', 4);
  move(r.state, 'p0', 'red_0');
  removePlayer(s, 'p0');
  assert.equal(JSON.stringify(s), before);
  const r2 = JSON.stringify(r.state);
  move(r.state, 'p0', 'red_0');
  assert.equal(JSON.stringify(r.state), r2);
});
test('cloneState is deep and keeps rank only when set', () => {
  const s = buildState(['red', 'blue']);
  s.players[0].rank = 1;
  const c = cloneState(s);
  assert.deepEqual(c, s);
  c.players[0].tokens[0].position = 3;
  assert.equal(s.players[0].tokens[0].position, -1);
  assert.equal('rank' in cloneState(buildState(['red'])).players[0], false);
});

// ── Rejections: reasons and precedence ──────────────────────────────────────
test('rejection reasons and precedence (roll)', () => {
  const s = initialState(['p0', 'p1']);
  assert.equal(reason(applyRoll(s, { playerId: 'p1', dice: 3 })), 'not_your_turn');
  assert.equal(reason(applyRoll(s, { playerId: 'ghost', dice: 3 })), 'not_your_turn');
  for (const d of [0, 7, 1.5, NaN, -1, '3' as any, null as any]) assert.equal(reason(applyRoll(s, { playerId: 'p0', dice: d })), 'bad_dice', String(d));
  assert.equal(reason(applyRoll(s, { playerId: 'p1', dice: 99 })), 'not_your_turn'); // turn before dice
  const rolled = roll(buildState(['red', 'blue'], { 0: [3] }), 'p0', 2).state;
  assert.equal(reason(applyRoll(rolled, { playerId: 'p0', dice: 2 })), 'already_rolled');
  assert.equal(reason(applyRoll(rolled, { playerId: 'p0', dice: 99 })), 'already_rolled'); // already_rolled before bad_dice
  assert.equal(reason(applyRoll(rolled, { playerId: 'p1', dice: 2 })), 'not_your_turn');
  const over = { ...s, gameOver: true };
  assert.equal(reason(applyRoll(over, { playerId: 'p1', dice: 99 })), 'game_over');
});
test('rejection reasons and precedence (move)', () => {
  const s = buildState(['red', 'blue'], { 0: [3] });
  assert.equal(reason(applyMove(s, { playerId: 'p0', tokenId: 'red_0' })), 'roll_first');
  assert.equal(reason(applyMove(s, { playerId: 'p1', tokenId: 'red_0' })), 'not_your_turn');
  assert.equal(reason(applyMove(s, { playerId: 'ghost', tokenId: 'x' })), 'not_your_turn');
  const r = roll(s, 'p0', 2).state;
  assert.equal(reason(applyMove(r, { playerId: 'p0', tokenId: 'red_1' })), 'token_cannot_move'); // base token, no six
  assert.equal(reason(applyMove(r, { playerId: 'p0', tokenId: 'nope' })), 'token_cannot_move');
  assert.equal(reason(applyMove(r, { playerId: 'p0', tokenId: 'blue_0' })), 'token_cannot_move');
  assert.equal(reason(applyMove({ ...r, gameOver: true }, { playerId: 'p1', tokenId: 'x' })), 'game_over');
});

// ── Appendix A scenarios on the package ─────────────────────────────────────
test('A1-A4 (Q1): a six with no movable token passes the turn and carries consecutiveSixes', () => {
  let s = buildState(['red', 'blue'], { 0: [57, 57, 57, 55] });
  let r = roll(s, 'p0', 6);
  assert.deepEqual([r.state.currentTurn, r.state.consecutiveSixes, r.state.dice, r.state.rolled], [1, 1, null, false]);
  assert.deepEqual(types(r.events), ['rolled', 'turn_passed']);
  assert.deepEqual(r.events[1], { type: 'turn_passed', from: 0, to: 1, reason: 'no_moves' });
  r = roll(r.state, 'p1', 6);
  assert.equal(r.state.consecutiveSixes, 2);
  assert.equal(legalTokenMoves(r.state).length, 4);
  r = move(r.state, 'p1', 'blue_0');
  assert.deepEqual([r.state.currentTurn, r.state.consecutiveSixes], [1, 2]);
  r = roll(r.state, 'p1', 6);
  assert.deepEqual([r.state.consecutiveSixes, r.state.dice, r.state.currentTurn], [0, null, 0]);
  assert.deepEqual(r.events[1], { type: 'turn_passed', from: 1, to: 0, reason: 'three_sixes' });
});
test('B1-B2 (Q2): sixesToStart 2 cannot work as designed', () => {
  const rules = { ...LUDO_RULES, sixesToStart: 2 };
  let r = roll(initialState(['p0', 'p1'], undefined, rules), 'p0', 6, rules);
  assert.deepEqual([r.state.currentTurn, r.state.consecutiveSixes], [1, 1]);
  r = roll(r.state, 'p1', 6, rules);
  assert.equal(r.state.consecutiveSixes, 2);
  assert.equal(legalTokenMoves(r.state, rules).length, 4);
});
test('C1-C2 (Q3): a player finishing with an extra roll keeps the turn for a phantom roll', () => {
  let s = buildState(['red', 'blue', 'yellow'], { 0: [57, 57, 57, 50] });
  let r = roll(s, 'p0', 6);
  r = move(r.state, 'p0', 'red_3');
  assert.deepEqual(types(r.events), ['moved', 'finished']);
  assert.equal(r.state.players[0].rank, 1);
  assert.deepEqual([r.state.currentTurn, r.state.gameOver], [0, false]);
  const r2 = roll(r.state, 'p0', 3); // a rolled event for a finished player
  assert.deepEqual([r2.state.currentTurn, r2.state.dice], [1, null]);
  assert.deepEqual(r2.events[0], { type: 'rolled', playerId: 'p0', dice: 3 });
});
test('D (Q4/Q5): homeStraightLen is fixed at 5; boardSize is ignored', () => {
  // overrides are not part of LudoRules any more (typed literals); a stray field is ignored by the engine
  const stray = { ...LUDO_RULES, homeStraightLen: 4, boardSize: 56 } as unknown as LudoRules;
  const s = buildState(['red', 'blue'], { 0: [50] }, { dice: 5, rolled: true });
  // Unlike the original (which stopped at 56 forever with 4), the package always uses 5.
  assert.equal(pos(move(s, 'p0', 'red_0', stray).state, 0, 0), 56);
  const s6 = buildState(['red', 'blue'], { 0: [50] }, { dice: 6, rolled: true, consecutiveSixes: 1 });
  assert.equal(move(s6, 'p0', 'red_0', stray).state.players[0].tokens[0].finished, true);
});
test('F: from the last ring cell, 5 gives 56 and 6 finishes', () => {
  const a = move(buildState(['red', 'blue'], { 0: [50] }, { dice: 5 }), 'p0', 'red_0');
  assert.deepEqual([pos(a.state, 0, 0), a.state.players[0].tokens[0].finished], [56, false]);
  const b = move(buildState(['red', 'blue'], { 0: [50] }, { dice: 6, consecutiveSixes: 1 }), 'p0', 'red_0');
  assert.deepEqual([pos(b.state, 0, 0), b.state.players[0].tokens[0].finished], [57, true]);
});
test('E (Q8): CLASSIC blocks the path across 51 to 0', () => {
  const s = buildState(['red', 'blue'], { 0: [51, 51], 1: [49] }, { currentTurn: 1 });
  const r = roll(s, 'p1', 6, LUDO_RULES_CLASSIC);
  assert.deepEqual(legalTokenMoves(r.state, LUDO_RULES_CLASSIC), ['blue_1', 'blue_2', 'blue_3']);
  assert.equal(reason(applyMove(r.state, { playerId: 'p1', tokenId: 'blue_0' }, LUDO_RULES_CLASSIC)), 'token_cannot_move');
});
test('CAP1: capture on a non-safe cell, red keeps the turn, other token on a safe cell stays', () => {
  const s = buildState(['red', 'blue'], { 0: [5], 1: [9, 8] }, { dice: 4 });
  const r = move(s, 'p0', 'red_0');
  assert.deepEqual(types(r.events), ['moved', 'captured']);
  assert.deepEqual(r.events[1], { type: 'captured', playerId: 'p0', tokenId: 'red_0', capturedTokenId: 'blue_0' });
  assert.deepEqual([pos(r.state, 1, 0), pos(r.state, 1, 1), r.state.currentTurn], [-1, 8, 0]);
});
test('CAP2: no capture on a safe square, turn passes', () => {
  const r = move(buildState(['red', 'blue'], { 0: [5], 1: [-1, 8] }, { dice: 3 }), 'p0', 'red_0');
  assert.deepEqual(types(r.events), ['moved', 'turn_passed']);
  assert.deepEqual([pos(r.state, 1, 1), r.state.currentTurn], [8, 1]);
  assert.deepEqual(r.events[1], { type: 'turn_passed', from: 0, to: 1, reason: 'move_done' });
});
test('every safe square protects', () => {
  for (const sq of LUDO_RULES.safeSquares) {
    // a blue token on sq; a red token 2 behind it (red local = sq or so); red local steps: red position p -> p+2 = sq
    const p = ((sq - 2) % 52 + 52) % 52;
    if (p > 50) continue; // red never stands on 51 (cell before its start)
    const r = move(buildState(['red', 'blue'], { 0: [p], 1: [sq] }, { dice: 2 }), 'p0', 'red_0');
    assert.equal(pos(r.state, 1, 0), sq, `safe ${sq}`);
  }
});
test('MULTI (Q6): all opponent tokens captured, events list each, last named last', () => {
  const r = move(buildState(['red', 'blue', 'yellow'], { 0: [5], 1: [9], 2: [9] }, { dice: 4 }), 'p0', 'red_0');
  assert.deepEqual([pos(r.state, 1, 0), pos(r.state, 2, 0)], [-1, -1]);
  const caps = r.events.filter(e => e.type === 'captured') as any[];
  assert.deepEqual(caps.map(e => e.capturedTokenId), ['blue_0', 'yellow_0']);
});
test('STACK1: own stack with stackActivatesSafeZone emits stacked', () => {
  const r = move(buildState(['red', 'blue'], { 0: [5, 9] }, { dice: 4 }), 'p0', 'red_0', LUDO_RULES_CLASSIC);
  assert.deepEqual(r.events.find(e => e.type === 'stacked'), { type: 'stacked', playerId: 'p0', tokenId: 'red_0', position: 9, stackSize: 2 });
  assert.deepEqual(types(r.events), ['moved', 'stacked', 'turn_passed']);
});
test('STACK2: opponent stack blocks the destination (CLASSIC)', () => {
  const r = roll(buildState(['red', 'blue'], { 0: [5], 1: [9, 9] }), 'p0', 4, LUDO_RULES_CLASSIC);
  assert.equal(legalTokenMoves(r.state, LUDO_RULES_CLASSIC).indexOf('red_0'), -1);
});
test('STACK3 (Q7): zone alone does not protect an opponent stack; block flag stops landing', () => {
  const base = () => buildState(['red', 'blue'], { 0: [5], 1: [9, 9] }, { dice: 4 });
  for (const ov of [{ stackActivatesSafeZone: true }, {}]) {
    const r = move(base(), 'p0', 'red_0', { ...LUDO_RULES, ...ov });
    assert.deepEqual([pos(r.state, 1, 0), pos(r.state, 1, 1)], [-1, -1]);
  }
  assert.equal(reason(applyMove(base(), { playerId: 'p0', tokenId: 'red_0' }, { ...LUDO_RULES, stackActivatesSafeZone: true, stackBlocksPath: true })), 'token_cannot_move');
});
test('EXIT: leaving base with a six, red keeps the turn, running sixes feed the next roll', () => {
  let r = roll(initialState(['p0', 'p1', 'p2', 'p3']), 'p0', 6);
  r = move(r.state, 'p0', 'red_0');
  assert.deepEqual(r.events[0], { type: 'moved', playerId: 'p0', tokenId: 'red_0', from: -1, to: 0 });
  assert.deepEqual([r.state.currentTurn, r.state.consecutiveSixes], [0, 1]);
  r = roll(r.state, 'p0', 2);
  assert.deepEqual([legalTokenMoves(r.state), r.state.consecutiveSixes], [['red_0'], 0]);
});
test('WIN: last two ranks, gameOver, winners order, status', () => {
  const r = move(buildState(['red', 'blue'], { 0: [57, 57, 57, 56] }, { dice: 1 }), 'p0', 'red_3');
  assert.equal(r.state.gameOver, true);
  assert.deepEqual(r.state.winners, ['p0', 'p1']);
  assert.deepEqual([r.state.players[0].rank, r.state.players[1].rank], [1, 2]);
  assert.deepEqual(types(r.events), ['moved', 'finished']); // no turn_passed when the game ends
  assert.deepEqual(status(r.state), { over: true, winner: 'p0', winners: ['p0', 'p1'], reason: 'game_over' });
  assert.deepEqual(status(buildState(['red', 'blue'])), { over: false });
  assert.equal(reason(applyRoll(r.state, { playerId: 'p0', dice: 1 })), 'game_over');
});
test('ranks with 3 and 4 players; finished players are skipped', () => {
  // 4 players: p0 finishes first, then p1, then p2; p3 gets the last rank
  const fin = (s: LudoState, who: number) => {
    const id = `p${who}`;
    s.currentTurn = who; s.dice = 1; s.rolled = true;
    return move(s, id, `${s.players[who].color}_3`).state;
  };
  let s = buildState(['red', 'blue', 'yellow', 'green'], { 0: [57, 57, 57, 56], 1: [57, 57, 57, 56], 2: [57, 57, 57, 56], 3: [10] });
  s = fin(s, 0);
  assert.equal(s.players[0].rank, 1);
  assert.equal(s.currentTurn, 1); // red finished; turn moved on, skipping nobody yet
  s = fin(s, 1);
  assert.equal(s.players[1].rank, 2);
  assert.equal(s.currentTurn, 2);
  s = fin(s, 2);
  assert.deepEqual([s.players[2].rank, s.players[3].rank, s.gameOver], [3, 4, true]);
  assert.deepEqual(s.winners, ['p0', 'p1', 'p2', 'p3']);
  // three players: skipping a finished player in nextTurn
  let t = buildState(['red', 'blue', 'yellow'], { 0: [10], 1: [57, 57, 57, 57], 2: [10] }, { dice: 2 });
  t = move(t, 'p0', 'red_0').state;
  assert.equal(t.currentTurn, 2); // blue is finished, skipped
});
test('three consecutive sixes: forfeits, resets the count, next player is up', () => {
  const rules = LUDO_RULES;
  let s = buildState(['red', 'blue'], { 0: [3] });
  s = move(roll(s, 'p0', 6).state, 'p0', 'red_0').state;
  s = move(roll(s, 'p0', 6).state, 'p0', 'red_0').state;
  assert.equal(s.consecutiveSixes, 2);
  const r = roll(s, 'p0', 6, rules);
  assert.deepEqual([r.state.consecutiveSixes, r.state.dice, r.state.rolled, r.state.currentTurn], [0, null, false, 1]);
  assert.deepEqual(types(r.events), ['rolled', 'turn_passed']);
});
test('six extra roll; non-six passes; flags off change that', () => {
  const s = buildState(['red', 'blue'], { 0: [3] });
  const six = move(roll(s, 'p0', 6).state, 'p0', 'red_0');
  assert.equal(six.state.currentTurn, 0);
  const noExtra = move(roll(s, 'p0', 6, { ...LUDO_RULES, sixGrantsExtraRoll: false }).state, 'p0', 'red_0', { ...LUDO_RULES, sixGrantsExtraRoll: false });
  assert.equal(noExtra.state.currentTurn, 1);
  const cap = buildState(['red', 'blue'], { 0: [5], 1: [9] }, { dice: 4 });
  assert.equal(move(cap, 'p0', 'red_0', { ...LUDO_RULES, captureGrantsExtraRoll: false }).state.currentTurn, 1);
});
test('finishGrantsExtraRoll on and off', () => {
  const mk = () => buildState(['red', 'blue'], { 0: [50, -1, -1, -1] }, { dice: 6, consecutiveSixes: 1 });
  const off = move(mk(), 'p0', 'red_0', { ...LUDO_RULES, sixGrantsExtraRoll: false });
  assert.equal(off.state.currentTurn, 1);
  const on = move(mk(), 'p0', 'red_0', { ...LUDO_RULES, sixGrantsExtraRoll: false, finishGrantsExtraRoll: true });
  assert.equal(on.state.currentTurn, 0);
});
test('maxConsecutiveSixes forfeits at the configured count', () => {
  const r2 = { ...LUDO_RULES, maxConsecutiveSixes: 2 };
  let s = buildState(['red', 'blue'], { 0: [3] });
  s = move(roll(s, 'p0', 6, r2).state, 'p0', 'red_0', r2).state;
  const r = roll(s, 'p0', 6, r2);
  assert.deepEqual([r.state.dice, r.state.currentTurn, r.state.consecutiveSixes], [null, 1, 0]);
  // FAST preset never forfeits at 3
  const fast = { ...LUDO_RULES, maxConsecutiveSixes: 99 };
  let f = buildState(['red', 'blue'], { 0: [3] });
  for (let i = 0; i < 5; i++) f = move(roll(f, 'p0', 6, fast).state, 'p0', 'red_0', fast).state;
  assert.equal(f.consecutiveSixes, 5);
});
test('tokensPerPlayer changes the token count and the finish condition', () => {
  const rules = { ...LUDO_RULES, tokensPerPlayer: 1 };
  const s = buildState(['red', 'blue'], { 0: [56], 1: [3] }, { dice: 1, tokensPerPlayer: 1 });
  const r = move(s, 'p0', 'red_0', rules);
  assert.deepEqual([r.state.gameOver, r.state.winners], [true, ['p0', 'p1']]);
});

// ── removePlayer ────────────────────────────────────────────────────────────
test('REMOVE: current, later and earlier player', () => {
  const s = buildState(['red', 'blue', 'yellow', 'green'], {}, { currentTurn: 2 });
  const a = removePlayer(s, 'p2');
  assert.deepEqual([a.players.map(p => p.id), a.currentTurn], [['p0', 'p1', 'p3'], 2]);
  const b = removePlayer(a, 'p0');
  assert.deepEqual([b.players.map(p => p.id), b.currentTurn], [['p1', 'p3'], 1]);
  const later = removePlayer(s, 'p3');
  assert.deepEqual([later.players.length, later.currentTurn], [3, 2]);
});
test('removePlayer of the current player clears the roll, resets sixes, skips finished players', () => {
  const s = buildState(['red', 'blue', 'yellow'], { 1: [57, 57, 57, 57], 2: [3] }, { currentTurn: 0, dice: 4, rolled: true, consecutiveSixes: 2 });
  const r = removePlayer(s, 'p0');
  assert.deepEqual([r.dice, r.rolled, r.consecutiveSixes, r.currentTurn], [null, false, 0, 1]);
  // idx 0 -> seat 0 is now blue (finished) -> skipped to yellow (index 1)
  assert.equal(r.players[r.currentTurn].id, 'p2');
  assert.equal(r.gameOver, false); // no gameOver or winners from removal
  assert.deepEqual(r.winners, []);
});
test('removePlayer of a non-current player leaves dice and rolled alone; unknown id is a no-op', () => {
  const s = buildState(['red', 'blue', 'yellow'], {}, { currentTurn: 2, dice: 3, rolled: true, consecutiveSixes: 1 });
  const r = removePlayer(s, 'p0');
  assert.deepEqual([r.dice, r.rolled, r.consecutiveSixes, r.currentTurn], [3, true, 1, 1]);
  assert.deepEqual(removePlayer(s, 'nobody'), s);
  assert.notEqual(removePlayer(s, 'nobody'), s);
});

// ── events ──────────────────────────────────────────────────────────────────
test('events: roll, move order, turn_passed reasons', () => {
  const s = buildState(['red', 'blue'], { 0: [5], 1: [9] });
  const r = roll(s, 'p0', 4);
  assert.deepEqual(r.events, [{ type: 'rolled', playerId: 'p0', dice: 4 }]);
  const m = move(r.state, 'p0', 'red_0');
  assert.deepEqual(types(m.events), ['moved', 'captured']);
  const none = roll(buildState(['red', 'blue']), 'p0', 3);
  assert.deepEqual(none.events[1], { type: 'turn_passed', from: 0, to: 1, reason: 'no_moves' });
});
test('JSON round trip of states and events', () => {
  let s = initialState(['a', 'b', 'c']);
  s = roll(s, 'a', 6).state;
  const m = move(s, 'a', 'red_0');
  assert.deepEqual(JSON.parse(JSON.stringify(m.state)), m.state);
  assert.deepEqual(JSON.parse(JSON.stringify(m.events)), m.events);
});
test('dice is an input: applyRoll accepts every die 1 to 6 for a fresh game', () => {
  for (let d = 1; d <= 6; d++) assert.equal(applyRoll(initialState(['a', 'b']), { playerId: 'a', dice: d }).ok, true);
});

// ── Q10: the finish counter ─────────────────────────────────────────────────
test('Q10: next rank is derived from the ranks in the state; the original keeps an in-memory counter (they differ only after a ranked player is removed)', () => {
  const start = buildState(['red', 'blue', 'yellow'], { 0: [57, 57, 57, 56], 1: [57, 57, 57, 56], 2: [5] });
  const ids = ['p0', 'p1', 'p2'];

  // package: p0 finishes (rank 1), p0 is removed, p1 finishes
  let s = move(roll(start, 'p0', 1).state, 'p0', 'red_3').state;
  assert.equal(s.players[0].rank, 1);
  s = removePlayer(s, 'p0'); // p0 is not the current player (the turn passed to p1)
  s = move(roll(s, 'p1', 1).state, 'p1', 'blue_3').state;
  assert.deepEqual(s.players.map(p => [p.id, p.rank]), [['p1', 1], ['p2', 2]], 'package: derived from state, so the removed rank 1 is free again');
  assert.equal(s.gameOver, true);

  // original, in memory: the counter still counts the removed player
  const ref = new LudoEngine(REF_RULES, ids);
  ref.loadState(JSON.parse(JSON.stringify(toWire(start))));
  forceRoll(ref, 'p0', 1); ref.moveToken('p0', 'red_3');
  ref.removePlayer('p0');
  forceRoll(ref, 'p1', 1); ref.moveToken('p1', 'blue_3');
  assert.deepEqual(ref.getState().players.map(p => [p.id, p.rank]), [['p1', 2], ['p2', 3]], 'original: stale in-memory counter');

  // original after a Redis-style rehydrate (loadState derives the counter): same as the package
  const ref2 = new LudoEngine(REF_RULES, ids);
  ref2.loadState(JSON.parse(JSON.stringify(toWire(start))));
  forceRoll(ref2, 'p0', 1); ref2.moveToken('p0', 'red_3');
  ref2.removePlayer('p0');
  ref2.loadState(ref2.getState());
  forceRoll(ref2, 'p1', 1); ref2.moveToken('p1', 'blue_3');
  assert.deepEqual(ref2.getState().players.map(p => [p.id, p.rank]), [['p1', 1], ['p2', 2]]);
});

// ── placesPaid: an optional rule, off unless set ─────────────────────────────
const fin = (s: LudoState, who: number, rules: LudoRules) => {
  s.currentTurn = who; s.dice = 1; s.rolled = true;
  return move(s, `p${who}`, `${s.players[who].color}_3`, rules);
};
const fourToFinish = () => buildState(['red', 'blue', 'yellow', 'green'], { 0: [57, 57, 57, 56], 1: [57, 57, 57, 56], 2: [57, 57, 57, 56], 3: [10] });

test('placesPaid 1: the match ends at the first finisher, the rest get no rank, and nothing else changes', () => {
  const rules = { ...LUDO_RULES, placesPaid: 1 };
  const r = fin(fourToFinish(), 0, rules);
  assert.equal(r.state.gameOver, true);
  assert.deepEqual(r.state.winners, ['p0']);
  assert.deepEqual(r.state.players.map(p => p.rank), [1, undefined, undefined, undefined]);
  assert.deepEqual(types(r.events), ['moved', 'finished']); // no turn_passed when the game ends
  assert.deepEqual(status(r.state), { over: true, winner: 'p0', winners: ['p0'], reason: 'game_over' });
  assert.equal(reason(applyRoll(r.state, { playerId: 'p1', dice: 3 }, rules)), 'game_over');
});

test('placesPaid 2: play goes on after the first finisher and ends at the second', () => {
  const rules = { ...LUDO_RULES, placesPaid: 2 };
  let s = fin(fourToFinish(), 0, rules).state;
  assert.deepEqual([s.gameOver, s.winners], [false, ['p0']]);
  s = fin(s, 1, rules).state;
  assert.deepEqual([s.gameOver, s.winners], [true, ['p0', 'p1']]);
  assert.deepEqual(s.players.map(p => p.rank), [1, 2, undefined, undefined]);
});

test('placesPaid that covers every place but the last is exactly the original game: the last player still gets the last rank', () => {
  const three = () => buildState(['red', 'blue', 'yellow'], { 0: [57, 57, 57, 56], 1: [57, 57, 57, 56], 2: [10] });
  for (const placesPaid of [undefined, 2, 3, 9]) {
    const rules = placesPaid === undefined ? LUDO_RULES : { ...LUDO_RULES, placesPaid };
    let s = fin(three(), 0, rules).state;
    assert.equal(s.gameOver, false, `placesPaid ${placesPaid}: one finished of three`);
    s = fin(s, 1, rules).state;
    assert.deepEqual([s.gameOver, s.winners, s.players.map(p => p.rank)], [true, ['p0', 'p1', 'p2'], [1, 2, 3]], `placesPaid ${placesPaid}`);
  }
  // two players: the first finisher also decides the second place
  const two = move(buildState(['red', 'blue'], { 0: [57, 57, 57, 56] }, { dice: 1 }), 'p0', 'red_3', { ...LUDO_RULES, placesPaid: 1 });
  assert.deepEqual([two.state.winners, two.state.players.map(p => p.rank)], [['p0', 'p1'], [1, 2]]);
});

test('placesPaid is not set by default and never changes a game that does not set it', () => {
  assert.equal('placesPaid' in LUDO_RULES, false);
  assert.equal('placesPaid' in LUDO_RULES_CLASSIC, false);
  const r = fin(fourToFinish(), 0, LUDO_RULES);
  assert.deepEqual([r.state.gameOver, r.state.winners], [false, ['p0']], 'the original game plays on to the last place');
});
