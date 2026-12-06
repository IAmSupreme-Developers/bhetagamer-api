import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARROWS, BOWS, generateScene, resolveArcheryRules, flight } from '../src/index';
import { oracleFlight } from './oracle';

test('package flight agrees with an independent RK4 simulation to 2 cm at the target plane', () => {
  const cfg = resolveArcheryRules({});
  let worst = 0, n = 0;
  for (let seed = 1; seed <= 40; seed++) for (const b of BOWS) for (const a of ARROWS) {
    const sc = generateScene(cfg, seed, seed % 9);
    for (const [pitch, yaw, draw] of [[4, 0.3, 1], [6.5, -1, 0.9], [9, 1.5, 0.8]] as const) {
      const speed = b.maxSpeed * Math.sqrt(draw);
      const mine = flight(sc, a.drag, speed, yaw, pitch, false);
      const ref = oracleFlight({ distance: sc.distance, windX: sc.wind.x, windZ: sc.wind.z, drag: a.drag, speed, yawDeg: yaw, pitchDeg: pitch });
      assert.equal(mine.reached, ref.reached, `${b.id}/${a.id} seed ${seed} pitch ${pitch}`);
      if (!mine.reached) continue;
      const err = Math.max(Math.abs(mine.x - ref.x), Math.abs(mine.y - ref.y));
      worst = Math.max(worst, err); n++;
      assert.ok(err < 0.02, `${b.id}/${a.id} seed ${seed} pitch ${pitch}: ${err}`);
    }
  }
  assert.ok(n > 100, 'enough shots reached the plane to compare: ' + n);
  console.log('oracle: compared', n, 'shots, worst error', worst.toFixed(5), 'm');
});
