import type { ArcheryConfig, Scene, Pickup } from './types';
import { ARROWS, BOWS } from './rules';
import { cos, DEG, makeRng, mixSeed, round, sin } from './mathx';

function placeSlots(ids: string[], rng: () => number): Pickup[] {
  return ids.map((id) => ({ id, x: round(0.05 + 0.9 * rng(), 3), y: round(0.05 + 0.9 * rng(), 3) }));
}

/** Everything the players see for one end: target, wind, sway patterns and pickup positions. Same inputs, same scene. */
export function generateScene(config: ArcheryConfig, matchSeed: number, end: number): Scene {
  const seed = mixSeed(matchSeed, end + 1);
  const rng = makeRng(seed);
  const level = end >= config.ends ? end - config.ends + 1 : 0;
  const windMax = config.maxWindSpeed * Math.min(2, 1 + config.escalation * level);
  const distBonus = Math.min(level * 3, 15);
  const distance = round(config.distanceMin + (config.distanceMax - config.distanceMin) * rng() + distBonus, 1);
  const targetHeight = round(config.targetHeightMin + (config.targetHeightMax - config.targetHeightMin) * rng(), 2);
  const targetX = round((rng() * 2 - 1) * config.targetOffsetMax, 2);
  const windSpeed = round(windMax * rng(), 2);
  const windDirDeg = round(360 * rng(), 1);
  const a = windDirDeg * DEG;
  const wind = { x: round(windSpeed * sin(a), 3), z: round(windSpeed * cos(a), 3) };
  const swaySeeds: [number, number] = [Math.floor(rng() * 4294967296) >>> 0, Math.floor(rng() * 4294967296) >>> 0];
  const bowPickups = placeSlots(BOWS.map((b) => b.id), rng);
  const arrowPickups = placeSlots(ARROWS.map((a2) => a2.id), rng);
  return { end, seed, difficulty: level, distance, targetX, targetHeight, windSpeed, windDirDeg, wind, swaySeeds, bowPickups, arrowPickups };
}
