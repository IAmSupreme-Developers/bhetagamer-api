import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoShot, initialState, simulateShot, canPlaceCue, AUTO_SHOT_POWER, MAX_SHOT_POWER, atan2 } from '../src/index';
import type { PoolState } from '../src/index';
import { deepFreeze, randomShot, rng } from './helpers';

test('an automatic shot on a fresh table is deterministic, plain and legal', () => {
  const s = deepFreeze(initialState());
  const a = autoShot(s);
  assert.deepEqual(a, autoShot(s));
  assert.equal(a.power, AUTO_SHOT_POWER);
  assert.ok(a.power < MAX_SHOT_POWER / 2);
  assert.equal(a.cue, undefined, 'no ball in hand at the start');
  const r = simulateShot(s, a);
  assert.ok(r.ok);
  assert.equal(r.events.some(e => e.type === 'first_hit'), true, 'it hits a ball');
  assert.equal(r.outcome.foul, false, 'the break is not a foul');
});

test('with ball in hand it places the cue ball on a legal spot', () => {
  const r = rng(11);
  let s = initialState();
  let seen = 0;
  for (let i = 0; i < 80 && !s.gameOver; i++) {
    if (s.ballInHand) {
      const a = autoShot(s);
      assert.ok(a.cue, 'a spot is chosen');
      assert.equal(canPlaceCue(s, a.cue!), true);
      const res = simulateShot(s, a);
      assert.ok(res.ok && res.placed);
      seen++;
      s = res.state;
    } else {
      const res = simulateShot(s, randomShot(r));
      assert.ok(res.ok);
      s = res.state;
    }
  }
  assert.ok(seen > 3, 'the random play reached ball in hand several times');
});

test('it aims at the nearest ball of the player\'s own group', () => {
  const s0 = initialState();
  const s: PoolState = {
    ...s0,
    balls: s0.balls.map(b => (b.id === 'w' ? { ...b, x: 300, y: 413 } : b.id === 'r1' ? { ...b, x: 600, y: 413 } : b.id === 'y1' ? { ...b, x: 500, y: 600 } : b)),
    players: [{ group: 'red', score: 0 }, { group: 'yellow', score: 0 }],
  };
  const a = autoShot(s);
  const dx = 600 - 300, dy = 0;
  assert.ok(Math.abs(a.rotation - atan2(dy, dx)) < 1e-12, 'straight at r1, not at the nearer yellow');
});

test('after 7 balls are potted it goes for the black', () => {
  const s0 = initialState();
  const s: PoolState = {
    ...s0,
    balls: s0.balls.map(b => (b.id === 'w' ? { ...b, x: 300, y: 413 } : b.id === 'b' ? { ...b, x: 900, y: 413 } : b.id === 'r1' ? { ...b, x: 500, y: 300 } : b)),
    players: [{ group: 'red', score: 7 }, { group: 'yellow', score: 0 }],
  };
  assert.ok(Math.abs(autoShot(s).rotation) < 1e-12);
  const six: PoolState = { ...s, players: [{ group: 'red', score: 6 }, { group: 'yellow', score: 0 }] };
  assert.ok(Math.abs(autoShot(six).rotation - atan2(300 - 413, 500 - 300)) < 1e-12, 'at 6 it still goes for its own group (r1)');
});

test('it never throws, even with almost nothing left on the table', () => {
  const s0 = initialState();
  const bare: PoolState = { ...s0, balls: s0.balls.map(b => (b.id === 'w' || b.id === 'b' ? b : { ...b, inHole: true, visible: false })), players: [{ group: 'red', score: 3 }, { group: 'yellow', score: 3 }] };
  const a = autoShot(bare);
  assert.ok(Number.isFinite(a.rotation));
  const allGone: PoolState = { ...bare, balls: bare.balls.map(b => (b.id === 'w' ? b : { ...b, inHole: true })) };
  assert.ok(Number.isFinite(autoShot(allGone).rotation));
});
