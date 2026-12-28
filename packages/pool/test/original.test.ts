import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulateShot, initialState } from '../src/index';
import type { PoolState } from '../src/index';
import { originalNext, originalShot, randomShot, rng } from './helpers';

const GAMES = Number(process.env.POOL_DIFF_GAMES ?? 120);
const SHOTS = 14;

// The package against the ORIGINAL server simulation (reference/server/HeadlessPool.ts + the shared lib), shot by shot. Each shot is
// played by both from the same state (the original's), so a tiny float difference cannot snowball into a different game.
test(`differential: ${GAMES} games x ${SHOTS} shots against the original`, () => {
  const r = rng(20261228);
  let shots = 0, maxPos = 0, maxTraj = 0, withPots = 0, fouls = 0, wins = 0;
  for (let g = 0; g < GAMES; g++) {
    let s: PoolState = initialState();
    for (let k = 0; k < SHOTS && !s.gameOver; k++) {
      const shot = randomShot(r);
      const o = originalNext(s, shot);
      const p = simulateShot(s, shot, { recordEvery: 3 });
      assert.ok(p.ok);
      shots++;
      assert.deepEqual(p.state.balls.map(b => b.inHole), o.state.balls.map(b => b.inHole), `game ${g} shot ${k}: potted set`);
      assert.equal(p.state.foul, o.state.foul, `game ${g} shot ${k}: foul`);
      assert.equal(p.state.turn, o.state.turn);
      assert.equal(p.state.ballInHand, o.state.ballInHand);
      assert.equal(p.state.gameOver, o.state.gameOver);
      assert.equal(p.state.winner, o.state.winner);
      assert.deepEqual(p.state.players, o.state.players);
      p.state.balls.forEach((b, i) => {
        const q = o.state.balls[i];
        assert.equal(b.id, q.id); assert.equal(b.color, q.color);
        assert.equal(b.visible, !b.inHole);
        // The original keeps a re-entered cue ball invisible when no spot was placed (its `visible` flag stays false from the pot);
        // the package says visible = !inHole. Everything else must agree.
        if (b.index !== 15) assert.equal(b.visible, q.visible);
        maxPos = Math.max(maxPos, Math.abs(b.x - q.x), Math.abs(b.y - q.y));
      });
      // the trajectory the original recorded for clients
      const ot = originalShot(s, shot);
      assert.equal(p.trajectory!.length, ot.trajectory.length, 'same number of frames');
      p.trajectory!.forEach((f, i) => {
        const of = ot.trajectory[i];
        assert.equal(f.t, of.t);
        assert.deepEqual(f.pocketed, of.pocketed);
        f.balls.forEach((b, j) => { maxTraj = Math.max(maxTraj, Math.abs(b.x - of.balls[j].x), Math.abs(b.y - of.balls[j].y)); });
      });
      if (p.state.balls.some(b => b.inHole && b.index !== 15)) withPots++;
      if (p.state.foul) fouls++;
      if (p.state.gameOver) wins++;
      s = o.state;
    }
  }
  assert.ok(maxPos < 0.01, `final positions differ by up to ${maxPos}`);
  assert.ok(maxTraj < 0.01, `frame positions differ by up to ${maxTraj}`);
  assert.ok(withPots > shots / 10 && fouls > shots / 10, 'the random shots reach pots and fouls');
  console.log(`  ${shots} shots, ${withPots} with pots, ${fouls} fouls, ${wins} wins; worst position difference ${maxPos.toExponential(2)} px`);
});

test('the original is not order-sensitive here: the package keeps the canonical index order', () => {
  const s = initialState();
  assert.deepEqual(s.balls.map(b => b.index), Array.from({ length: 16 }, (_, i) => i));
  assert.deepEqual(s.balls.map(b => b.id), ['y1','y2','y3','y4','y5','y6','y7','r1','r2','r3','r4','r5','r6','r7','b','w']);
});
