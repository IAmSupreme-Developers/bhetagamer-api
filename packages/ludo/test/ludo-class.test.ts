import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ludo, applyMove, applyRoll, cellFor, initialState, legalTokenMoves, status, toWire } from '../src/index';
import { LUDO_RULES_CLASSIC } from '../src/rules';
import { buildState } from './helpers/build-state';

test('README usage example: the printed values are true', () => {
  const game = new Ludo({ playerIds: ['ann', 'bo'] });
  const rolled = game.roll({ playerId: 'ann', dice: 6 });
  assert.equal(rolled.ok, true);
  assert.deepEqual(game.legalMoves(), ['red_0', 'red_1', 'red_2', 'red_3']);
  game.move({ playerId: 'ann', tokenId: 'red_0' });
  assert.equal(game.state().players[0].tokens[0].position, 0);
  assert.deepEqual(cellFor('red', 0), [6, 1]);
  assert.deepEqual(game.status(), { over: false });
  assert.deepEqual(game.move({ playerId: 'bo', tokenId: 'blue_0' }), { ok: false, reason: 'not_your_turn' });
});

test('class mirrors the functions step by step (including rejections, which change nothing)', () => {
  const game = new Ludo({ playerIds: ['a', 'b', 'c'] });
  let s = initialState(['a', 'b', 'c']);
  const script: Array<['roll' | 'move', string, number | string]> = [
    ['move', 'a', 'red_0'], ['roll', 'b', 3], ['roll', 'a', 6], ['roll', 'a', 2], ['move', 'a', 'red_9'],
    ['move', 'a', 'red_0'], ['roll', 'a', 5], ['move', 'a', 'red_0'], ['roll', 'b', 0], ['roll', 'b', 4],
  ];
  for (const [kind, playerId, arg] of script) {
    const before = JSON.stringify(game.state());
    const viaClass = kind === 'roll' ? game.roll({ playerId, dice: arg as number }) : game.move({ playerId, tokenId: arg as string });
    const viaFn = kind === 'roll' ? applyRoll(s, { playerId, dice: arg as number }) : applyMove(s, { playerId, tokenId: arg as string });
    assert.deepEqual(viaClass, viaFn);
    if (viaFn.ok) s = viaFn.state; else assert.equal(JSON.stringify(game.state()), before);
    assert.deepEqual(game.state(), s);
    assert.deepEqual(game.legalMoves(), legalTokenMoves(s));
    assert.deepEqual(game.status(), status(s));
    assert.equal(game.turn(), s.players[s.currentTurn].id);
    assert.equal(game.isGameOver(), s.gameOver);
  }
});

test('constructor: colours, rules override, from a state; bad input throws', () => {
  assert.deepEqual(new Ludo({ playerIds: ['a', 'b'], colors: ['green', 'yellow'] }).state().players.map(p => p.color), ['green', 'yellow']);
  assert.throws(() => new Ludo({ playerIds: [] }), RangeError);
  const st = buildState(['red', 'blue'], { 0: [5], 1: [9, 9] }, { dice: 4 });
  assert.deepEqual(new Ludo({ state: st }).legalMoves(), ['red_0']);
  assert.deepEqual(new Ludo({ state: st, rules: LUDO_RULES_CLASSIC }).legalMoves(), []); // the blue stack blocks
  assert.throws(() => new Ludo({ state: { ...st, currentTurn: 9 } }), /bad_current_turn/);
  assert.throws(() => new Ludo({ state: null as never }), RangeError);
});

test('load replaces the state, validates, and is atomic on failure', () => {
  const game = new Ludo({ playerIds: ['a', 'b'] });
  game.roll({ playerId: 'a', dice: 6 });
  const before = game.state();
  assert.throws(() => game.load({ ...before, dice: 9 }), RangeError);
  assert.deepEqual(game.state(), before);
  const other = buildState(['red', 'blue'], { 0: [57, 57, 57, 56] }, { dice: 1 });
  game.load(other);
  assert.deepEqual(game.state(), other);
  game.move({ playerId: 'p0', tokenId: 'red_3' });
  assert.equal(game.isGameOver(), true);
  assert.deepEqual(game.status(), { over: true, winner: 'p0', winners: ['p0', 'p1'], reason: 'game_over' });
});

test('state() is a copy: editing it never changes the game; load() copies its input', () => {
  const game = new Ludo({ playerIds: ['a', 'b'] });
  const s = game.state();
  s.players[0].tokens[0].position = 30;
  s.currentTurn = 1;
  assert.equal(game.state().players[0].tokens[0].position, -1);
  assert.equal(game.turn(), 'a');
  const src = buildState(['red', 'blue']);
  game.load(src);
  src.players[0].tokens[0].position = 12;
  assert.equal(game.state().players[0].tokens[0].position, -1);
});

test('the class is never part of state: state() and toWire(state) are plain JSON', () => {
  const game = new Ludo({ playerIds: ['a', 'b'] });
  game.roll({ playerId: 'a', dice: 6 });
  const s = game.state();
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  assert.deepEqual(JSON.parse(JSON.stringify(toWire(s))), toWire(s));
  assert.equal(Object.getPrototypeOf(s), Object.prototype);
});

test('every game mirror: a full scripted game through the class ends with the right winners', () => {
  const game = new Ludo({ state: buildState(['red', 'blue'], { 0: [57, 57, 57, 56], 1: [57, 57, 57, 50] }) });
  assert.equal(game.roll({ playerId: 'p0', dice: 1 }).ok, true);
  assert.equal(game.move({ playerId: 'p0', tokenId: 'red_3' }).ok, true);
  assert.equal(game.isGameOver(), true);
  assert.deepEqual(game.roll({ playerId: 'p1', dice: 6 }), { ok: false, reason: 'game_over' });
});
