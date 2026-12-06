import type { ArcheryConfig } from './types';

export const GRAVITY = 9.81;
export const STEP = 0.01;           // s, integration step
export const MAX_STEPS = 4000;      // 40 s flight cap
export const EYE_HEIGHT = 1.6;      // m, arrow release height
export const TARGET_RADIUS = 0.61;  // m, outer edge of the 1.22 m face
export const MAX_YAW_DEG = 30;
export const MIN_PITCH_DEG = -10;
export const MAX_PITCH_DEG = 60;

export interface Ring { label: string; radiusNorm: number; points: number }
/** Same table as the original server game: a hit scores the first ring whose radiusNorm >= distance. */
export const RINGS: Ring[] = [
  { label: 'X', radiusNorm: 0.06, points: 10 },
  { label: '10', radiusNorm: 0.12, points: 10 },
  { label: '9', radiusNorm: 0.2, points: 9 },
  { label: '8', radiusNorm: 0.28, points: 8 },
  { label: '7', radiusNorm: 0.38, points: 7 },
  { label: '6', radiusNorm: 0.48, points: 6 },
  { label: '5', radiusNorm: 0.58, points: 5 },
  { label: '4', radiusNorm: 0.68, points: 4 },
  { label: '3', radiusNorm: 0.78, points: 3 },
  { label: '2', radiusNorm: 0.88, points: 2 },
  { label: '1', radiusNorm: 1.0, points: 1 },
];

export interface BowSpec { id: string; name: string; maxSpeed: number; swayDeg: number }
export interface ArrowSpec { id: string; name: string; drag: number; spread: number }

/** Launch speed = maxSpeed * sqrt(draw). swayDeg = hand sway amplitude at half draw. */
export const BOWS: BowSpec[] = [
  { id: 'recurve', name: 'Recurve', maxSpeed: 65, swayDeg: 0.12 },
  { id: 'compound', name: 'Compound', maxSpeed: 78, swayDeg: 0.1 },
  { id: 'longbow', name: 'Longbow', maxSpeed: 52, swayDeg: 0.16 },
];
/** drag: quadratic drag coefficient (1/m). spread: multiplies the secret residual error. */
export const ARROWS: ArrowSpec[] = [
  { id: 'carbon', name: 'Carbon', drag: 0.0016, spread: 1.15 },
  { id: 'aluminium', name: 'Aluminium', drag: 0.0022, spread: 1.0 },
  { id: 'wood', name: 'Wood', drag: 0.003, spread: 0.85 },
];

export const DEFAULT_CONFIG: ArcheryConfig = {
  ends: 6, minPauseMs: 2000, readyTimeoutMs: 10000, shotClockMs: 30000,
  maxAutoShots: 2, autoShotDraw: 0.3, shootOutMaxEnds: 10, escalation: 0.25,
  distanceMin: 50, distanceMax: 80, targetHeightMin: 1.0, targetHeightMax: 2.0,
  targetOffsetMax: 3, maxWindSpeed: 5, residualMaxDeg: 0.15, minDraw: 0.2, maxHoldMs: 8000,
};

const BOUNDS: Record<keyof ArcheryConfig, [number, number, boolean]> = {
  ends: [1, 20, true], minPauseMs: [0, 60000, true], readyTimeoutMs: [1000, 120000, true],
  shotClockMs: [3000, 300000, true], maxAutoShots: [1, 10, true], autoShotDraw: [0.05, 1, false],
  shootOutMaxEnds: [0, 50, true], escalation: [0, 1, false],
  distanceMin: [10, 150, false], distanceMax: [10, 150, false],
  targetHeightMin: [0.3, 6, false], targetHeightMax: [0.3, 6, false],
  targetOffsetMax: [0, 20, false], maxWindSpeed: [0, 20, false],
  residualMaxDeg: [0, 2, false], minDraw: [0.01, 1, false], maxHoldMs: [1000, 60000, false],
};

/** Merge tenant overrides into the defaults. Never throws: bad or unknown values are ignored, numbers are clamped. */
export function resolveArcheryRules(overrides?: unknown): ArcheryConfig {
  const out: ArcheryConfig = { ...DEFAULT_CONFIG };
  if (overrides && typeof overrides === 'object') {
    const src = overrides as Record<string, unknown>;
    for (const key of Object.keys(BOUNDS) as Array<keyof ArcheryConfig>) {
      const v = src[key];
      if (typeof v !== 'number' || !isFinite(v)) continue;
      const [lo, hi, int] = BOUNDS[key];
      let n = Math.min(hi, Math.max(lo, v));
      if (int) n = Math.round(n);
      out[key] = n;
    }
  }
  if (out.distanceMax < out.distanceMin) out.distanceMax = out.distanceMin;
  if (out.targetHeightMax < out.targetHeightMin) out.targetHeightMax = out.targetHeightMin;
  if (out.autoShotDraw < out.minDraw) out.autoShotDraw = out.minDraw;
  return out;
}

export function findBow(id: string): BowSpec | undefined { return BOWS.find((b) => b.id === id); }
export function findArrow(id: string): ArrowSpec | undefined { return ARROWS.find((a) => a.id === id); }
