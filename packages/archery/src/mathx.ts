// Deterministic math. Only + - * / sqrt and floor are used (all exact in IEEE 754), so every JS engine
// (V8, JavaScriptCore, Hermes) returns bit-identical results. Math.sin, Math.cos, Math.pow and friends
// are NOT used because engines may differ in the last bits.

export const PI = 3.141592653589793;
export const TWO_PI = 6.283185307179586;
export const HALF_PI = 1.5707963267948966;
export const DEG = 0.017453292519943295; // pi / 180

/** Sine of x (radians). Range reduction then a Taylor series evaluated in a fixed order. */
export function sin(x: number): number {
  const k = Math.floor(x / TWO_PI + 0.5);
  let r = x - k * TWO_PI; // [-pi, pi]
  if (r > HALF_PI) r = PI - r;
  else if (r < -HALF_PI) r = -PI - r;
  const r2 = r * r;
  // r * (1 - r2/6 * (1 - r2/20 * (1 - r2/42 * (1 - r2/72 * (1 - r2/110 * (1 - r2/156 * (1 - r2/210 * (1 - r2/272)))))))
  let s = 1 - r2 / 272;
  s = 1 - (r2 / 210) * s;
  s = 1 - (r2 / 156) * s;
  s = 1 - (r2 / 110) * s;
  s = 1 - (r2 / 72) * s;
  s = 1 - (r2 / 42) * s;
  s = 1 - (r2 / 20) * s;
  s = 1 - (r2 / 6) * s;
  return r * s;
}

/** Cosine of x (radians). */
export function cos(x: number): number {
  return sin(x + HALF_PI);
}

/** Mix two 32-bit integers into one (for deriving per-end and per-player seeds). */
export function mixSeed(a: number, b: number): number {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** mulberry32: a small seeded generator. Returns a function giving floats in [0, 1). */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Round to a fixed number of decimals (decimals <= 6) so wire values stay short. */
export function round(v: number, decimals: number): number {
  let m = 1;
  for (let i = 0; i < decimals; i++) m *= 10;
  return Math.round(v * m) / m;
}
