import type { ArcheryConfig, Scene, ShotInput, ShotResult, RejectReason, Outcome } from './types';
import {
  ARROWS, BOWS, EYE_HEIGHT, GRAVITY, MAX_PITCH_DEG, MAX_STEPS, MAX_YAW_DEG, MIN_PITCH_DEG, RINGS, STEP,
  TARGET_RADIUS, findArrow, findBow,
} from './rules';
import type { ArrowSpec, BowSpec } from './rules';
import { cos, DEG, makeRng, mixSeed, round, sin, TWO_PI } from './mathx';

export interface Sway { yawDeg: number; pitchDeg: number }

/**
 * Hand sway at `holdMs` after reaching full draw, for one player (0 or 1) in this end. Public: it depends only
 * on the scene, so a client can draw the exact wobbling crosshair. Amplitude grows with draw and with a long hold.
 */
export function swayAt(scene: Scene, shooter: 0 | 1, bow: BowSpec, draw: number, holdMs: number): Sway {
  const rng = makeRng(scene.swaySeeds[shooter]);
  const f1 = 1.5 + 2 * rng(), f2 = 4 + 3 * rng(), f3 = 1.2 + 2 * rng(), f4 = 3.5 + 3 * rng();
  const p1 = TWO_PI * rng(), p2 = TWO_PI * rng(), p3 = TWO_PI * rng(), p4 = TWO_PI * rng();
  const t = holdMs / 1000;
  const tired = holdMs > 2000 ? 1 + (holdMs - 2000) / 2000 : 1;
  const amp = bow.swayDeg * (0.5 + draw) * tired;
  return {
    yawDeg: (amp * (sin(f1 * t + p1) + 0.5 * sin(f2 * t + p2))) / 1.5,
    pitchDeg: (0.8 * amp * (sin(f3 * t + p3) + 0.5 * sin(f4 * t + p4))) / 1.5,
  };
}

/** The secret per-shot aim error. Revealed (the seed) after the shot. */
export function residualFor(config: ArcheryConfig, arrow: ArrowSpec, secretSeed: number): Sway {
  const rng = makeRng(mixSeed(secretSeed, 7));
  const ang = TWO_PI * rng();
  const rad = config.residualMaxDeg * arrow.spread * rng();
  return { yawDeg: rad * cos(ang), pitchDeg: rad * sin(ang) };
}

export interface Flight {
  reached: boolean;       // false: landed on the floor, or never came down to the plane
  floor: boolean;         // landed on the floor before the plane
  t: number;
  x: number; y: number; z: number; // impact point (at the plane if reached)
  path: number[][];
}

/** Integrate one arrow. Second-order step (exact for gravity), quadratic drag against the air (wind-relative). */
export function flight(scene: Scene, drag: number, speed: number, yawDeg: number, pitchDeg: number, samplePath: boolean): Flight {
  const yr = yawDeg * DEG, pr = pitchDeg * DEG;
  const cp = cos(pr);
  let vx = speed * cp * sin(yr), vy = speed * sin(pr), vz = speed * cp * cos(yr);
  let x = 0, y = EYE_HEIGHT, z = 0;
  const D = scene.distance, wx = scene.wind.x, wz = scene.wind.z;
  const path: number[][] = samplePath ? [[0, x, y, z]] : [];
  const h = STEP, hh = 0.5 * h * h;
  for (let i = 1; i <= MAX_STEPS; i++) {
    const rx = vx - wx, rz = vz - wz;
    const sp = Math.sqrt(rx * rx + vy * vy + rz * rz);
    const ax = -drag * sp * rx, ay = -GRAVITY - drag * sp * vy, az = -drag * sp * rz;
    const nx = x + vx * h + ax * hh, ny = y + vy * h + ay * hh, nz = z + vz * h + az * hh;
    vx += ax * h; vy += ay * h; vz += az * h;
    const t = i * h;
    if (nz >= D) {
      const f = (D - z) / (nz - z);
      const ix = x + (nx - x) * f, iy = y + (ny - y) * f;
      if (iy <= 0) {
        const g = y / (y - ny);
        const fx = x + (nx - x) * g, fz = z + (nz - z) * g;
        if (samplePath) path.push([round(t - h + h * g, 4), fx, 0, fz]);
        return { reached: false, floor: true, t: t - h + h * g, x: fx, y: 0, z: fz, path };
      }
      if (samplePath) path.push([round(t - h + h * f, 4), ix, iy, D]);
      return { reached: true, floor: false, t: t - h + h * f, x: ix, y: iy, z: D, path };
    }
    if (ny <= 0) {
      const g = y / (y - ny);
      const fx = x + (nx - x) * g, fz = z + (nz - z) * g;
      if (samplePath) path.push([round(t - h + h * g, 4), fx, 0, fz]);
      return { reached: false, floor: true, t: t - h + h * g, x: fx, y: 0, z: fz, path };
    }
    x = nx; y = ny; z = nz;
    if (samplePath && i % 5 === 0) path.push([round(t, 4), x, y, z]);
    if (vz <= 0) break;
  }
  if (samplePath) path.push([MAX_STEPS * h, x, y, z]);
  return { reached: false, floor: false, t: MAX_STEPS * h, x, y, z, path };
}

export function ringFor(normDist: number): { ring: string; points: number } | null {
  for (const r of RINGS) if (normDist <= r.radiusNorm) return { ring: r.label, points: r.points };
  return null;
}

function finite(n: unknown): n is number { return typeof n === 'number' && isFinite(n); }

export function validateInput(config: ArcheryConfig, input: ShotInput): RejectReason | null {
  if (!input || typeof input !== 'object') return 'bad_input';
  if (!finite(input.yawDeg) || !finite(input.pitchDeg) || !finite(input.draw) || !finite(input.holdMs)) return 'bad_input';
  if (input.yawDeg < -MAX_YAW_DEG || input.yawDeg > MAX_YAW_DEG) return 'bad_input';
  if (input.pitchDeg < MIN_PITCH_DEG || input.pitchDeg > MAX_PITCH_DEG) return 'bad_input';
  if (input.draw > 1 || input.holdMs < 0) return 'bad_input';
  if (typeof input.bowId !== 'string' || typeof input.arrowId !== 'string') return 'bad_equipment';
  if (!findBow(input.bowId) || !findArrow(input.arrowId)) return 'bad_equipment';
  if (input.draw < config.minDraw) return 'draw_too_low';
  return null;
}

/**
 * Resolve one shot. `shooter` picks the sway pattern. `secretSeed` is chosen by the server per shot and revealed
 * afterwards. `holdMs` is clamped to config.maxHoldMs. Same inputs always give the same result.
 */
export function simulateShot(
  config: ArcheryConfig, scene: Scene, shooter: 0 | 1, input: ShotInput, secretSeed: number,
): { ok: true; shot: ShotResult } | { ok: false; reason: RejectReason } {
  const bad = validateInput(config, input);
  if (bad) return { ok: false, reason: bad };
  const bow = findBow(input.bowId)!, arrow = findArrow(input.arrowId)!;
  const hold = Math.min(input.holdMs, config.maxHoldMs);
  const sway = swayAt(scene, shooter, bow, input.draw, hold);
  const res = residualFor(config, arrow, secretSeed);
  const yaw = input.yawDeg + sway.yawDeg + res.yawDeg;
  const pitch = input.pitchDeg + sway.pitchDeg + res.pitchDeg;
  const speed = bow.maxSpeed * Math.sqrt(input.draw);
  const f = flight(scene, arrow.drag, speed, yaw, pitch, true);
  let outcome: Outcome;
  let ring: string | null = null, points = 0;
  let normDist: number | null = null, offsetX: number | null = null, offsetY: number | null = null;
  if (f.floor) outcome = 'low';
  else if (!f.reached) outcome = f.y > 0 ? 'over' : 'low';
  else {
    const dx = f.x - scene.targetX, dy = f.y - scene.targetHeight;
    offsetX = dx; offsetY = dy;
    normDist = Math.sqrt(dx * dx + dy * dy) / TARGET_RADIUS;
    const r = ringFor(normDist);
    if (r) { outcome = 'hit'; ring = r.ring; points = r.points; }
    else if (Math.abs(dy) > Math.abs(dx)) outcome = dy > 0 ? 'over' : 'short';
    else outcome = 'wide';
  }
  return {
    ok: true,
    shot: {
      outcome, ring, points, normDist, offsetX, offsetY,
      impact: { x: f.x, y: f.y, z: f.z }, flightMs: Math.round(f.t * 1000), speed,
      launchYawDeg: yaw, launchPitchDeg: pitch,
      swayYawDeg: sway.yawDeg, swayPitchDeg: sway.pitchDeg,
      residualYawDeg: res.yawDeg, residualPitchDeg: res.pitchDeg, path: f.path,
    },
  };
}

/** Height of the arrow at the target plane for a pitch, or -Infinity if it does not get there. */
function planeHeight(scene: Scene, arrow: ArrowSpec, speed: number, yaw: number, pitch: number): { y: number; x: number } {
  const f = flight(scene, arrow.drag, speed, yaw, pitch, false);
  return f.reached ? { y: f.y, x: f.x } : { y: f.floor ? -1e9 : 1e9, x: 0 };
}

/**
 * The aim (degrees) that puts the arrow in the centre with no sway and no secret error. Used for tutorials, bots
 * and tests. Returns null if the target is out of reach with this equipment and draw.
 */
export function suggestedAim(scene: Scene, bowId: string, arrowId: string, draw: number): { yawDeg: number; pitchDeg: number } | null {
  const bow = findBow(bowId), arrow = findArrow(arrowId);
  if (!bow || !arrow || !finite(draw) || draw <= 0 || draw > 1) return null;
  const speed = bow.maxSpeed * Math.sqrt(draw);
  const H = scene.targetHeight;
  let yaw = (scene.targetX / scene.distance) / DEG;
  let pitch = 0;
  for (let pass = 0; pass < 5; pass++) {
    // first pitch (1 degree scan upward) that reaches the plane at or above the target height, then bisect below it
    let lo = MIN_PITCH_DEG, hi = NaN;
    for (let p = MIN_PITCH_DEG; p <= 50; p += 1) {
      const r = planeHeight(scene, arrow, speed, yaw, p);
      if (r.y >= H) { hi = p; break; }
      lo = p;
    }
    if (!(hi === hi)) return null;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (planeHeight(scene, arrow, speed, yaw, mid).y >= H) hi = mid; else lo = mid;
    }
    pitch = (lo + hi) / 2;
    const at = planeHeight(scene, arrow, speed, yaw, pitch);
    yaw -= ((at.x - scene.targetX) / scene.distance) / DEG;
  }
  if (Math.abs(yaw) > MAX_YAW_DEG || pitch > MAX_PITCH_DEG) return null;
  return { yawDeg: yaw, pitchDeg: pitch };
}

export { BOWS, ARROWS };
