import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARROWS, BOWS, generateScene, resolveArcheryRules, simulateShot, suggestedAim, swayAt, findBow } from '../src/index';
import type { Scene, ShotInput } from '../src/index';
import { cos, sin, makeRng } from '../src/mathx';

const calm = resolveArcheryRules({ residualMaxDeg: 0 });
function scene(over: Partial<Scene> = {}): Scene {
  return { ...generateScene(calm, 7, 0), distance: 70, targetX: 0, targetHeight: 1.5, windSpeed: 0, windDirDeg: 0, wind: { x: 0, z: 0 }, ...over };
}
const shot = (sc: Scene, i: Partial<ShotInput> = {}, cfg = calm, secret = 1) => {
  const r = simulateShot(cfg, sc, 0, { bowId: 'recurve', arrowId: 'aluminium', yawDeg: 0, pitchDeg: 3, draw: 1, holdMs: 1000, ...i }, secret);
  if (!r.ok) throw new Error(r.reason);
  return r.shot;
};

test('own sin and cos match Math to 1e-12', () => {
  for (let x = -60; x < 60; x += 0.0173) {
    assert.ok(Math.abs(sin(x) - Math.sin(x)) < 1e-12);
    assert.ok(Math.abs(cos(x) - Math.cos(x)) < 1e-12);
  }
});
test('rng is deterministic and in [0,1)', () => {
  const a = makeRng(5), b = makeRng(5);
  for (let i = 0; i < 100; i++) { const v = a(); assert.equal(v, b()); assert.ok(v >= 0 && v < 1); }
});

test('same input gives bit-identical results', () => {
  const sc = generateScene(calm, 99, 3);
  assert.deepEqual(shot(sc), shot(sc));
  assert.deepEqual(generateScene(calm, 99, 3), generateScene(calm, 99, 3));
});

test('more draw gives more range (lands higher on the plane for the same aim, floor when too weak)', () => {
  const sc = scene();
  const aim = suggestedAim(sc, 'recurve', 'aluminium', 1)!;
  const at = (draw: number) => shot(sc, { ...aim, draw });
  assert.equal(at(1).outcome, 'hit');
  assert.equal(at(0.5).outcome, 'low', 'half draw falls onto the floor');
  assert.ok(at(0.9).offsetY! < at(1).offsetY! || at(0.9).outcome === 'low');
});

test('a shot aimed far too high passes over, a flat weak one lands on the floor', () => {
  const sc = scene();
  assert.equal(shot(sc, { pitchDeg: 20 }).outcome, 'over');
  const low = shot(sc, { pitchDeg: 0, draw: 0.25 });
  assert.equal(low.outcome, 'low');
  assert.ok(low.impact.z < 70 && low.impact.y === 0);
});

test('an arrow that reaches the plane under the face is short', () => {
  const sc = scene();
  const aim = suggestedAim(sc, 'recurve', 'aluminium', 1)!;
  const s = shot(sc, { pitchDeg: aim.pitchDeg - 0.9 });
  assert.equal(s.outcome, 'short');
  assert.ok(s.impact.y > 0 && s.impact.z === 70);
});

test('wide yaw misses to the side', () => {
  const sc = scene();
  const aim = suggestedAim(sc, 'recurve', 'aluminium', 1)!;
  const s = shot(sc, { yawDeg: aim.yawDeg + 3, pitchDeg: aim.pitchDeg });
  assert.equal(s.outcome, 'wide');
});

test('tailwind lengthens the shot, headwind shortens it', () => {
  const base = suggestedAim(scene(), 'recurve', 'aluminium', 1)!;
  const hit = (z: number) => shot(scene({ wind: { x: 0, z }, windSpeed: Math.abs(z) }), { ...base }).offsetY!;
  const calmY = hit(0);
  assert.ok(hit(5) > calmY, 'tailwind: arrow arrives higher');
  assert.ok(hit(-5) < calmY, 'headwind: arrow arrives lower');
});

test('crosswind pushes downwind, and the drift stays inside the face for 5 m/s at 70 m', () => {
  const base = suggestedAim(scene(), 'recurve', 'aluminium', 1)!;
  const right = shot(scene({ wind: { x: 5, z: 0 }, windSpeed: 5 }), { ...base });
  const left = shot(scene({ wind: { x: -5, z: 0 }, windSpeed: 5 }), { ...base });
  assert.ok(right.offsetX! > 0.05 && left.offsetX! < -0.05);
  assert.ok(right.offsetX! < 0.61);
});

test('suggestedAim hits the centre with no sway and no residual, for every bow, arrow, wind and scene', () => {
  let n = 0;
  for (let seed = 1; seed <= 25; seed++) for (const b of BOWS) for (const a of ARROWS) for (const d of [1, 0.85]) {
    const sc = generateScene(calm, seed, seed % 8);
    const aim = suggestedAim(sc, b.id, a.id, d);
    if (!aim) { assert.ok(d < 1, 'full draw must always reach'); continue; }
    const sw = swayAt(sc, 0, b, d, 1000);
    const r = simulateShot(calm, sc, 0, { bowId: b.id, arrowId: a.id, yawDeg: aim.yawDeg - sw.yawDeg, pitchDeg: aim.pitchDeg - sw.pitchDeg, draw: d, holdMs: 1000 }, 1);
    assert.ok(r.ok && r.shot.ring === 'X', `${b.id}/${a.id} seed ${seed} d ${d}: ${r.ok && r.shot.normDist}`);
    n++;
  }
  assert.ok(n > 300);
});

test('the secret residual error means a perfect aim is not a guaranteed bullseye, and it is bounded', () => {
  const cfg = resolveArcheryRules({});
  const sc = scene({ distance: 70 });
  const aim = suggestedAim(sc, 'recurve', 'aluminium', 1)!;
  const sw = swayAt(sc, 0, findBow('recurve')!, 1, 1000);
  let notX = 0, worst = 0;
  for (let s = 1; s <= 200; s++) {
    const r = shot(sc, { yawDeg: aim.yawDeg - sw.yawDeg, pitchDeg: aim.pitchDeg - sw.pitchDeg }, cfg, s);
    if (r.ring !== 'X') notX++;
    worst = Math.max(worst, r.normDist ?? 9);
    assert.ok(Math.abs(r.residualYawDeg) <= 0.15 * 1.15 + 1e-9);
  }
  assert.ok(notX > 100, 'most perfect shots are not X');
  assert.ok(worst < 1, 'a perfect aim always stays on the face');
});

test('sway grows with a long hold and with draw, and is the same for the same scene', () => {
  const sc = scene(); const bow = findBow('recurve')!;
  const peak = (hold: number) => { let m = 0; for (let t = hold; t < hold + 3000; t += 20) { const s = swayAt(sc, 0, bow, 1, t); m = Math.max(m, Math.abs(s.yawDeg)); } return m; };
  assert.ok(peak(6000) > peak(0));
  assert.deepEqual(swayAt(sc, 1, bow, 0.7, 1234), swayAt(sc, 1, bow, 0.7, 1234));
});

test('input validation reasons', () => {
  const sc = scene();
  const ok: ShotInput = { bowId: 'recurve', arrowId: 'wood', yawDeg: 0, pitchDeg: 3, draw: 1, holdMs: 0 };
  const reason = (i: any) => { const r = simulateShot(calm, sc, 0, i, 1); return r.ok ? 'ok' : r.reason; };
  assert.equal(reason(ok), 'ok');
  assert.equal(reason({ ...ok, bowId: 'cannon' }), 'bad_equipment');
  assert.equal(reason({ ...ok, arrowId: 5 }), 'bad_equipment');
  assert.equal(reason({ ...ok, draw: 0.05 }), 'draw_too_low');
  assert.equal(reason({ ...ok, draw: 1.2 }), 'bad_input');
  assert.equal(reason({ ...ok, yawDeg: 45 }), 'bad_input');
  assert.equal(reason({ ...ok, pitchDeg: NaN }), 'bad_input');
  assert.equal(reason({ ...ok, holdMs: -5 }), 'bad_input');
  assert.equal(reason(null), 'bad_input');
});

test('scene ranges and shoot-out escalation', () => {
  const cfg = resolveArcheryRules({});
  for (let seed = 1; seed <= 50; seed++) for (let e = 0; e < 14; e++) {
    const sc = generateScene(cfg, seed, e);
    assert.ok(sc.distance >= cfg.distanceMin && sc.distance <= cfg.distanceMax + 15);
    assert.ok(sc.targetHeight >= cfg.targetHeightMin && sc.targetHeight <= cfg.targetHeightMax);
    assert.ok(Math.abs(sc.targetX) <= cfg.targetOffsetMax);
    assert.ok(sc.windSpeed <= cfg.maxWindSpeed * 2 + 1e-9);
    assert.equal(sc.difficulty, e >= cfg.ends ? e - cfg.ends + 1 : 0);
    assert.ok(Math.abs(Math.sqrt(sc.wind.x ** 2 + sc.wind.z ** 2) - sc.windSpeed) < 0.01);
  }
  let reg = 0, so = 0;
  for (let seed = 1; seed <= 300; seed++) { reg += generateScene(cfg, seed, 0).windSpeed; so += generateScene(cfg, seed, 12).windSpeed; }
  assert.ok(so > reg, 'later shoot-out ends are windier on average');
});

test('pickup positions differ between ends (no fixed layout)', () => {
  const cfg = resolveArcheryRules({});
  const a = generateScene(cfg, 1, 0), b = generateScene(cfg, 1, 1);
  assert.notDeepEqual(a.bowPickups, b.bowPickups);
  assert.equal(a.bowPickups.length, BOWS.length);
  assert.equal(a.arrowPickups.length, ARROWS.length);
});
