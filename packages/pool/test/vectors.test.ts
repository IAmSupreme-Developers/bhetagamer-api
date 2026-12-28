import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initialState, simulateShot } from '../src/index';
import type { PoolState } from '../src/index';

type C = { balls: number[][]; turn: 0 | 1; players: PoolState['players']; ballInHand: boolean; foul: boolean; gameOver: boolean; winner: 0 | 1 | null };
const file = JSON.parse(readFileSync(new URL('../vectors/pool.json', import.meta.url), 'utf8')) as { count: number; vectors: Array<{ before: C; shot: { power: number; rotation: number }; after: C }> };

function expand(c: C): PoolState {
  const base = initialState();
  return { ...c, balls: base.balls.map((b, i) => ({ ...b, x: c.balls[i][0], y: c.balls[i][1], inHole: c.balls[i][2] === 1, visible: c.balls[i][2] !== 1 })) };
}

test(`${file.count} vectors recorded from the original engine replay on the package`, () => {
  assert.ok(file.count >= 60);
  for (const [i, v] of file.vectors.entries()) {
    const r = simulateShot(expand(v.before), v.shot);
    assert.ok(r.ok, `vector ${i}`);
    assert.deepEqual(r.state.balls.map(b => (b.inHole ? 1 : 0)), v.after.balls.map(b => b[2]), `vector ${i}: potted set`);
    assert.equal(r.state.foul, v.after.foul, `vector ${i}: foul`);
    assert.equal(r.state.turn, v.after.turn);
    assert.equal(r.state.ballInHand, v.after.ballInHand);
    assert.equal(r.state.gameOver, v.after.gameOver);
    assert.equal(r.state.winner, v.after.winner);
    assert.deepEqual(r.state.players, v.after.players);
    r.state.balls.forEach((b, j) => {
      assert.ok(Math.abs(b.x - v.after.balls[j][0]) < 0.01 && Math.abs(b.y - v.after.balls[j][1]) < 0.01, `vector ${i}: ball ${j} position`);
    });
  }
});
