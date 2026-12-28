// Records test vectors FROM THE ORIGINAL engine (reference/server/HeadlessPool.ts), so they are independent evidence for the package.
// Run: pnpm gen:vectors. The output is frozen in vectors/pool.json and replayed by test/vectors.test.ts (and by other repos).
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { initialState } from '../src/index';
import type { PoolState } from '../src/index';
import { originalNext, randomShot, rng } from '../test/helpers';

const r = rng(1228);
const vectors: unknown[] = [];
const round = (v: number) => Math.round(v * 1000) / 1000;
const compactOut = (s: PoolState) => ({
  balls: s.balls.map(b => [round(b.x), round(b.y), b.inHole ? 1 : 0]),
  turn: s.turn, players: s.players, ballInHand: s.ballInHand, foul: s.foul, gameOver: s.gameOver, winner: s.winner,
});
const compact = (s: PoolState) => ({
  balls: s.balls.map(b => [b.x, b.y, b.inHole ? 1 : 0]),
  turn: s.turn, players: s.players, ballInHand: s.ballInHand, foul: s.foul, gameOver: s.gameOver, winner: s.winner,
});
for (let g = 0; g < 14; g++) {
  let s = initialState();
  for (let k = 0; k < 6 && !s.gameOver; k++) {
    const shot = randomShot(r);
    const o = originalNext(s, shot);
    vectors.push({ before: compact(s), shot, after: compactOut(o.state) });
    s = o.state;
  }
}
const out = { source: 'recorded from reference/server/HeadlessPool.ts (the original server simulation)', count: vectors.length, vectors };
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'vectors', 'pool.json'), JSON.stringify(out));
console.log(`${vectors.length} vectors`);
