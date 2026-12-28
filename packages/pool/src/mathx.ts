// Deterministic math. Only + - * / sqrt and floor are used (all exact in IEEE 754), so every JS engine (V8, JavaScriptCore, Hermes)
// returns bit-identical results. Math.sin, Math.cos, Math.atan2 and Math.pow are NOT used: engines may differ in the last bits.

export const PI = 3.141592653589793;
export const TWO_PI = 6.283185307179586;
export const HALF_PI = 1.5707963267948966;

/** Sine of x (radians). Range reduction, then a Taylor series evaluated in a fixed order. */
export function sin(x: number): number {
  const k = Math.floor(x / TWO_PI + 0.5);
  let r = x - k * TWO_PI; // [-pi, pi]
  if (r > HALF_PI) r = PI - r;
  else if (r < -HALF_PI) r = -PI - r;
  const r2 = r * r;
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

/** Arc tangent for any x. Halves the angle twice (atan x = 2 atan(x / (1 + sqrt(1 + x^2)))) then a series. */
function atan(x: number): number {
  const neg = x < 0;
  let a = neg ? -x : x;
  let inv = false;
  if (a > 1) { a = 1 / a; inv = true; }
  a = a / (1 + Math.sqrt(1 + a * a));
  a = a / (1 + Math.sqrt(1 + a * a)); // a <= tan(pi/16) = 0.199
  const a2 = a * a;
  let s = 1 / 31;
  s = 1 / 29 - a2 * s;
  s = 1 / 27 - a2 * s;
  s = 1 / 25 - a2 * s;
  s = 1 / 23 - a2 * s;
  s = 1 / 21 - a2 * s;
  s = 1 / 19 - a2 * s;
  s = 1 / 17 - a2 * s;
  s = 1 / 15 - a2 * s;
  s = 1 / 13 - a2 * s;
  s = 1 / 11 - a2 * s;
  s = 1 / 9 - a2 * s;
  s = 1 / 7 - a2 * s;
  s = 1 / 5 - a2 * s;
  s = 1 / 3 - a2 * s;
  s = 1 - a2 * s;
  let r = 4 * a * s;
  if (inv) r = HALF_PI - r;
  return neg ? -r : r;
}

/** Angle of the vector (x, y) in (-pi, pi], like Math.atan2. */
export function atan2(y: number, x: number): number {
  if (x === 0 && y === 0) return 0;
  if (x > 0) return atan(y / x);
  if (x < 0) return y >= 0 ? atan(y / x) + PI : atan(y / x) - PI;
  return y > 0 ? HALF_PI : -HALF_PI;
}

/** Round to a fixed number of decimals (decimals <= 6) so wire values stay short. */
export function round(v: number, decimals: number): number {
  let m = 1;
  for (let i = 0; i < decimals; i++) m *= 10;
  return Math.round(v * m) / m;
}
