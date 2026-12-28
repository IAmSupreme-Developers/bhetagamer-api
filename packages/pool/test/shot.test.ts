import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, simulateShot, canPlaceCue, checkShot, MAX_SHOT_POWER } from '../src/index';
import type { PoolState } from '../src/index';
import { deepFreeze, randomShot, rng } from './helpers';

function place(s: PoolState, id: string, x: number, y: number, inHole = false): PoolState {
  return { ...s, balls: s.balls.map(b => (b.id === id ? { ...b, x, y, inHole, visible: !inHole } : b)) };
}
/** A table with only the named balls on it (everything else potted) so a hand shot is easy to reason about. */
function table(keep: Record<string, [number, number]>, over: Partial<PoolState> = {}): PoolState {
  const s = initialState();
  return {
    ...s,
    ...over,
    balls: s.balls.map(b => (keep[b.id] ? { ...b, x: keep[b.id][0], y: keep[b.id][1] } : { ...b, inHole: true, visible: false })),
  };
}

test('rejections: game over, bad power, bad rotation', () => {
  const s = initialState();
  assert.deepEqual(simulateShot({ ...s, gameOver: true }, { power: 30, rotation: 0 }), { ok: false, reason: 'game_over' });
  for (const power of [0, -5, NaN, Infinity, '30' as never, undefined as never, null as never]) assert.deepEqual(simulateShot(s, { power, rotation: 0 }), { ok: false, reason: 'bad_power' });
  for (const rotation of [NaN, Infinity, '1' as never, undefined as never]) assert.deepEqual(simulateShot(s, { power: 30, rotation }), { ok: false, reason: 'bad_rotation' });
  assert.deepEqual(checkShot(null), { ok: false, reason: 'bad_power' });
});

test('power over the maximum is cut to the maximum', () => {
  const s = initialState();
  const a = simulateShot(s, { power: 500, rotation: 0.01 });
  const b = simulateShot(s, { power: MAX_SHOT_POWER, rotation: 0.01 });
  assert.ok(a.ok && b.ok);
  assert.deepEqual(a.state, b.state);
});

test('same input, same result; and the input is not changed', () => {
  const s = deepFreeze(initialState());
  const shot = deepFreeze({ power: 60, rotation: -0.03 });
  const a = simulateShot(s, shot);
  const b = simulateShot(s, shot);
  assert.deepEqual(a, b);
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
});

test('a shot that touches nothing is a foul and gives the opponent ball in hand', () => {
  const s = table({ w: [400, 400], y1: [1000, 700], r1: [1200, 150], b: [1300, 400] });
  const r = simulateShot(s, { power: 5, rotation: Math.PI }); // soft shot into the cushion behind
  assert.ok(r.ok);
  assert.equal(r.outcome.foul, true);
  assert.equal(r.state.ballInHand, true);
  assert.equal(r.state.turn, 1);
});

test('potting your own ball keeps the turn, assigns groups and scores', () => {
  // y1 sits in front of the top-left pocket (62, 62) with the cue ball lined up behind it.
  const s = table({ w: [300, 300], y1: [140, 140], r1: [1000, 700], b: [1300, 400] });
  const r = simulateShot(s, { power: 25, rotation: -2.356194490192345 }); // straight at the pocket through y1
  assert.ok(r.ok);
  assert.equal(r.state.balls[0].inHole, true, 'y1 potted');
  assert.equal(r.state.players[0].group, 'yellow');
  assert.equal(r.state.players[1].group, 'red');
  assert.equal(r.state.players[0].score, 1);
  assert.equal(r.outcome.foul, false);
  assert.equal(r.state.turn, 0, 'the same player shoots again');
  assert.ok(r.events.some(e => e.type === 'group_assigned' && e.group === 'yellow'));
});

test('hitting the other group first is a foul', () => {
  let s = table({ w: [400, 413], y1: [900, 413], r1: [600, 413], b: [1300, 700] });
  s = { ...s, players: [{ group: 'yellow', score: 2 }, { group: 'red', score: 0 }] };
  const r = simulateShot(s, { power: 10, rotation: 0 });
  assert.ok(r.ok);
  assert.equal(r.outcome.foul, true, 'red hit first by a yellow player');
});

test('hitting the black before 7 balls are potted is a foul (the original rule)', () => {
  let s = table({ w: [400, 413], r1: [1300, 700], b: [800, 413], y1: [1300, 150] });
  s = { ...s, players: [{ group: 'yellow', score: 3 }, { group: 'red', score: 0 }] };
  const r = simulateShot(s, { power: 10, rotation: 0 });
  assert.ok(r.ok);
  assert.equal(r.events.find(e => e.type === 'first_hit')?.type, 'first_hit');
  assert.equal(r.outcome.foul, true);
});

test('potting the black legally wins, on a foul the opponent wins', () => {
  // black in front of the top-left pocket, cue behind it
  const base = table({ w: [300, 300], b: [140, 140], y1: [1000, 700], r1: [1200, 700] });
  const legal = simulateShot({ ...base, players: [{ group: 'yellow', score: 7 }, { group: 'red', score: 0 }] }, { power: 25, rotation: -2.356194490192345 });
  assert.ok(legal.ok);
  assert.equal(legal.state.gameOver, true);
  assert.equal(legal.state.winner, 0);
  assert.equal(legal.outcome.foul, false);
  const early = simulateShot({ ...base, players: [{ group: 'yellow', score: 2 }, { group: 'red', score: 0 }] }, { power: 25, rotation: -2.356194490192345 });
  assert.ok(early.ok);
  assert.equal(early.state.gameOver, true);
  assert.equal(early.state.winner, 1, 'black potted too early: the opponent wins');
  assert.equal(simulateShot(legal.state, { power: 20, rotation: 0 }).ok, false, 'nothing after the game is over');
});

test('potting the cue ball is a foul', () => {
  const s = table({ w: [140, 140], y1: [1000, 700], r1: [1200, 700], b: [1300, 400] });
  const r = simulateShot(s, { power: 25, rotation: -2.356194490192345 });
  assert.ok(r.ok);
  assert.equal(r.state.balls[15].inHole, true);
  assert.equal(r.outcome.foul, true);
  assert.equal(r.state.ballInHand, true);
});

test('wrong-colour pot: foul, and the opponent gets the point (the original rule)', () => {
  let s = table({ w: [300, 300], r1: [140, 140], y1: [1000, 700], b: [1300, 400] });
  s = { ...s, players: [{ group: 'yellow', score: 1 }, { group: 'red', score: 0 }] };
  const r = simulateShot(s, { power: 25, rotation: -2.356194490192345 });
  assert.ok(r.ok);
  assert.equal(r.outcome.foul, true);
  assert.equal(r.state.players[1].score, 1);
  assert.equal(r.state.players[0].score, 1);
});

test('ball in hand: a legal spot is used, an illegal or missing one is ignored', () => {
  const s = { ...table({ w: [413, 413], y1: [600, 413], r1: [1300, 700], b: [1300, 150] }), ballInHand: true };
  assert.equal(canPlaceCue(s, { x: 300, y: 300 }), true);
  assert.equal(canPlaceCue(s, { x: 600, y: 430 }), false, 'touches y1');
  assert.equal(canPlaceCue(s, { x: 30, y: 30 }), false, 'outside the cushion / in the pocket');
  assert.equal(canPlaceCue({ ...s, ballInHand: false }, { x: 300, y: 300 }), false, 'only with ball in hand');
  const good = simulateShot(s, { power: 8, rotation: 0, cue: { x: 300, y: 413 } });
  assert.ok(good.ok);
  assert.equal(good.placed, true);
  assert.equal(good.events[0]?.type, 'first_hit');
  const bad = simulateShot(s, { power: 8, rotation: 0, cue: { x: 600, y: 430 } });
  assert.ok(bad.ok);
  assert.equal(bad.placed, false);
  const none = simulateShot({ ...s, ballInHand: false }, { power: 8, rotation: 0, cue: { x: 300, y: 413 } });
  assert.ok(none.ok);
  assert.equal(none.placed, false);
});

test('a ball in hand is cleared after a clean shot; after a foul it is set for the opponent', () => {
  const r = rng(5);
  let sawClean = false, sawFoul = false;
  for (let i = 0; i < 60; i++) {
    const res = simulateShot(initialState(), randomShot(r));
    assert.ok(res.ok);
    assert.equal(res.state.ballInHand, res.state.foul);
    if (res.state.foul) sawFoul = true; else sawClean = true;
  }
  assert.ok(sawClean && sawFoul);
});

test('random garbage never throws and never produces NaN', () => {
  const r = rng(99);
  for (let i = 0; i < 300; i++) {
    const res = simulateShot(initialState(), { power: (r() - 0.3) * 200, rotation: (r() - 0.5) * 50 });
    if (!res.ok) continue;
    for (const b of res.state.balls) { assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y)); assert.equal(b.visible, !b.inHole); }
  }
});

test('two balls on exactly the same spot do not give NaN', () => {
  let s = table({ w: [500, 413], y1: [700, 413], r1: [1300, 700], b: [1300, 150] });
  s = place(s, 'r1', 700, 413);
  const r = simulateShot(s, { power: 20, rotation: 0 });
  assert.ok(r.ok);
  for (const b of r.state.balls) assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y));
});

test('the trajectory starts at the start, ends at the rest position and numbers pots', () => {
  const r = simulateShot(initialState(), { power: 70, rotation: 0.001 }, { recordEvery: 3 });
  assert.ok(r.ok && r.trajectory);
  const t = r.trajectory!;
  assert.equal(t[0].t, 0);
  assert.equal(t.length >= 3, true);
  const last = t[t.length - 1];
  assert.equal(last.t, r.steps * (1 / 100));
  last.balls.forEach(b => { assert.equal(b.x, r.state.balls[b.index].x); assert.equal(b.y, r.state.balls[b.index].y); });
  assert.equal(simulateShot(initialState(), { power: 70, rotation: 0.001 }).ok && (simulateShot(initialState(), { power: 70, rotation: 0.001 }) as { trajectory?: unknown }).trajectory, undefined);
});

test('the black: hitting it first is a foul at 6 balls and legal at 7; potting it early loses, at 7 wins', () => {
  for (const [score, foul] of [[6, true], [7, false]] as const) {
    const s = { ...table({ w: [400, 413], b: [800, 413], y1: [1300, 700], r1: [1300, 150] }), players: [{ group: 'yellow' as const, score }, { group: 'red' as const, score: 0 }] as PoolState['players'] };
    const r = simulateShot(s, { power: 10, rotation: 0 });
    assert.ok(r.ok);
    assert.equal(r.outcome.foul, foul, `score ${score}`);
  }
  for (const [score, winner] of [[6, 1], [7, 0]] as const) {
    const s = { ...table({ w: [300, 300], b: [140, 140], y1: [1000, 700], r1: [1200, 700] }), players: [{ group: 'yellow' as const, score }, { group: 'red' as const, score: 0 }] as PoolState['players'] };
    const r = simulateShot(s, { power: 25, rotation: -2.356194490192345 });
    assert.ok(r.ok);
    assert.equal(r.state.winner, winner, `score ${score}`);
  }
});
