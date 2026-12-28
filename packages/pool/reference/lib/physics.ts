/** Pure physics helpers — no game state, no side effects */
import { DELTA, BALL_SIZE, BORDER, HOLE_RADIUS, GAME_W, GAME_H, POCKETS } from './constants';

export interface Vec2 { x: number; y: number; }

export function vec(x: number, y: number): Vec2 { return { x, y }; }
export function vecCopy(v: Vec2): Vec2 { return { x: v.x, y: v.y }; }
export function dist(a: Vec2, b: Vec2) { return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2); }

export function isInPocket(pos: Vec2): boolean {
  return POCKETS.some(p => dist(pos, p) < HOLE_RADIUS + (p.x === 750 ? 6 : 0));
}

export function isOutsideBorder(pos: Vec2): boolean {
  return pos.x - BALL_SIZE / 2 < BORDER ||
         pos.x + BALL_SIZE / 2 > GAME_W - BORDER ||
         pos.y - BALL_SIZE / 2 < BORDER ||
         pos.y + BALL_SIZE / 2 > GAME_H - BORDER;
}

export function isValidPlacement(pos: Vec2, balls: Array<{ x: number; y: number; inHole: boolean; isWhite: boolean }>): boolean {
  if (isInPocket(pos) || isOutsideBorder(pos)) return false;
  return balls.every(b => b.isWhite || b.inHole || dist(pos, b) >= BALL_SIZE);
}

/** Step one ball's position/velocity. Returns 'pocket' | 'cushion' | null */
export function stepBall(
  pos: Vec2, vel: Vec2, moving: boolean
): { newPos: Vec2; newVel: Vec2; event: 'pocket' | 'cushion' | null } {
  if (!moving) return { newPos: pos, newVel: vel, event: null };

  const newPos = { x: pos.x + vel.x * DELTA, y: pos.y + vel.y * DELTA };

  if (isInPocket(newPos)) {
    return { newPos, newVel: { x: 0, y: 0 }, event: 'pocket' };
  }

  let newVel = { x: vel.x, y: vel.y };
  let cushion = false;

  if (newPos.x - BALL_SIZE / 2 < BORDER) {
    newVel.x = Math.abs(newVel.x);
    newPos.x = BORDER + BALL_SIZE / 2;
    cushion = true;
  } else if (newPos.x + BALL_SIZE / 2 > GAME_W - BORDER) {
    newVel.x = -Math.abs(newVel.x);
    newPos.x = GAME_W - BORDER - BALL_SIZE / 2;
    cushion = true;
  }
  if (newPos.y - BALL_SIZE / 2 < BORDER) {
    newVel.y = Math.abs(newVel.y);
    newPos.y = BORDER + BALL_SIZE / 2;
    cushion = true;
  } else if (newPos.y + BALL_SIZE / 2 > GAME_H - BORDER) {
    newVel.y = -Math.abs(newVel.y);
    newPos.y = GAME_H - BORDER - BALL_SIZE / 2;
    cushion = true;
  }

  if (cushion) { newVel.x *= 0.95; newVel.y *= 0.95; }

  newVel.x *= 0.98; newVel.y *= 0.98;

  return { newPos, newVel, event: cushion ? 'cushion' : null };
}

/** Resolve collision between two balls. Mutates vel1/vel2/pos1/pos2 in place. Returns true if collided. */
export function resolveBallCollision(
  pos1: Vec2, vel1: Vec2,
  pos2: Vec2, vel2: Vec2,
): boolean {
  const d = dist(pos1, pos2);
  if (d >= BALL_SIZE) return false;

  const rot = Math.atan2(pos1.y - pos2.y, pos1.x - pos2.x);
  const power = (Math.abs(vel1.x) + Math.abs(vel1.y) + Math.abs(vel2.x) + Math.abs(vel2.y)) * 0.00482;

  const v2x = 90 * Math.cos(rot + Math.PI) * power;
  const v2y = 90 * Math.sin(rot + Math.PI) * power;
  vel2.x = (vel2.x + v2x) * 0.97;
  vel2.y = (vel2.y + v2y) * 0.97;

  const v1x = 90 * Math.cos(rot) * power;
  const v1y = 90 * Math.sin(rot) * power;
  vel1.x = (vel1.x + v1x) * 0.97;
  vel1.y = (vel1.y + v1y) * 0.97;

  return true;
}
