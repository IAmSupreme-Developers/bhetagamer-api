// Harness for the original engine (Appendix C of the plan). Test-only.
import { LudoEngine } from '../../reference/LudoEngine';

// A non-bot roll calls Math.random twice: bias check (ignored), then the die = floor(r * 6) + 1.
export function forceRoll(engine: LudoEngine, playerId: string, dice: number) {
  const queue = [0.5, (dice - 1) / 6 + 0.01];
  const original = Math.random;
  let i = 0;
  Math.random = () => queue[i++] ?? 0.5;
  try {
    return engine.rollDice(playerId);
  } finally {
    Math.random = original;
  }
}

export function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
