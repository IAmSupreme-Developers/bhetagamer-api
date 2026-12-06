// An independent, slow reference for the arrow flight: RK4 with a 0.5 ms step, written separately from src/physics.ts.
// It uses Math.sin/cos on purpose (tests may). It does not know about scoring, sway or the match.
export interface OracleOut { x: number; y: number; z: number; reached: boolean }

export function oracleFlight(opts: {
  distance: number; windX: number; windZ: number; drag: number; speed: number; yawDeg: number; pitchDeg: number;
}): OracleOut {
  const yr = (opts.yawDeg * Math.PI) / 180, pr = (opts.pitchDeg * Math.PI) / 180;
  let s = [0, 1.6, 0, opts.speed * Math.cos(pr) * Math.sin(yr), opts.speed * Math.sin(pr), opts.speed * Math.cos(pr) * Math.cos(yr)];
  const f = (u: number[]): number[] => {
    const rx = u[3]! - opts.windX, ry = u[4]!, rz = u[5]! - opts.windZ;
    const n = Math.sqrt(rx * rx + ry * ry + rz * rz);
    return [u[3]!, u[4]!, u[5]!, -opts.drag * n * rx, -9.81 - opts.drag * n * ry, -opts.drag * n * rz];
  };
  const h = 0.0005;
  for (let i = 0; i < 80000; i++) {
    const k1 = f(s);
    const k2 = f(s.map((v, j) => v + 0.5 * h * k1[j]!));
    const k3 = f(s.map((v, j) => v + 0.5 * h * k2[j]!));
    const k4 = f(s.map((v, j) => v + h * k3[j]!));
    const n = s.map((v, j) => v + (h / 6) * (k1[j]! + 2 * k2[j]! + 2 * k3[j]! + k4[j]!));
    if (n[1]! <= 0) return { x: n[0]!, y: 0, z: n[2]!, reached: false };
    if (n[2]! >= opts.distance) {
      const t = (opts.distance - s[2]!) / (n[2]! - s[2]!);
      return { x: s[0]! + (n[0]! - s[0]!) * t, y: s[1]! + (n[1]! - s[1]!) * t, z: opts.distance, reached: true };
    }
    s = n;
  }
  return { x: s[0]!, y: s[1]!, z: s[2]!, reached: false };
}
