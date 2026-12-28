import { BALL_SIZE, CUE_INDEX } from './constants';
import { atan2 } from './mathx';
import { dist } from './physics';
import { canPlaceCue } from './shot';
import type { PoolState, Shot } from './types';

/** Power of an automatic shot: a firm, ordinary tap, nowhere near the maximum. */
export const AUTO_SHOT_POWER = 25;

/**
 * The shot the server plays for a player who ran out of time (config.maxAutoShots). Deterministic and deliberately plain: it aims
 * straight at the nearest ball the player may legally hit first and taps it. It does not look for pots, so it keeps the player in the
 * match without playing it for them. With ball in hand the cue ball goes to the first free spot on a fixed scan of the table.
 */
export function autoShot(state: PoolState): Shot {
  let cue: { x: number; y: number } | undefined;
  let cx = state.balls[CUE_INDEX].x;
  let cy = state.balls[CUE_INDEX].y;
  if (state.ballInHand) {
    const spot = firstFreeSpot(state);
    if (spot) { cue = spot; cx = spot.x; cy = spot.y; }
  }

  const me = state.players[state.turn];
  const cleared = me.score >= 7; // the rules let the black be hit once 7 balls are potted
  let best = -1;
  let bestD = Infinity;
  for (const b of state.balls) {
    if (b.inHole || b.index === CUE_INDEX) continue;
    const legal = cleared && me.group !== null ? b.color === 'black'
      : me.group === null ? b.color !== 'black'
      : b.color === me.group;
    if (!legal) continue;
    const d = dist({ x: cx, y: cy }, b);
    if (d < bestD) { bestD = d; best = b.index; }
  }
  if (best === -1) { // nothing legal is left (should not happen): hit the nearest ball of any kind
    for (const b of state.balls) {
      if (b.inHole || b.index === CUE_INDEX) continue;
      const d = dist({ x: cx, y: cy }, b);
      if (d < bestD) { bestD = d; best = b.index; }
    }
  }
  const t = state.balls[best === -1 ? 0 : best];
  const shot: Shot = { power: AUTO_SHOT_POWER, rotation: atan2(t.y - cy, t.x - cx) };
  if (cue) shot.cue = cue;
  return shot;
}

/** Where the cue ball starts a game, then a fixed scan of the table: the first spot that is legal. */
function firstFreeSpot(state: PoolState): { x: number; y: number } | null {
  const home = { x: state.balls[CUE_INDEX].x, y: state.balls[CUE_INDEX].y };
  const start = { x: 413, y: 413 };
  if (canPlaceCue(state, start)) return start;
  for (let y = 150; y <= 675; y += BALL_SIZE) {
    for (let x = 150; x <= 700; x += BALL_SIZE) {
      const p = { x, y };
      if (canPlaceCue(state, p)) return p;
    }
  }
  return canPlaceCue(state, home) ? home : null;
}
