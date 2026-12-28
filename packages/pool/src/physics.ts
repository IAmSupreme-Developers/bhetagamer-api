// Table physics. Same model as the original game (positions step by velocity * DELTA, 0.98 friction per tick, 0.95 on a cushion,
// collisions push both balls along the line between them), written with exact operations only so all engines agree.
import { BALL_SIZE, BORDER, DELTA, GAME_H, GAME_W, HOLE_RADIUS, POCKETS } from './constants';

export interface Vec2 { x: number; y: number }

export function dist(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

export function isInPocket(pos: Vec2): boolean {
  for (let i = 0; i < POCKETS.length; i++) {
    const p = POCKETS[i];
    if (dist(pos, p) < HOLE_RADIUS + (p.x === 750 ? 6 : 0)) return true;
  }
  return false;
}

export function isOutsideBorder(pos: Vec2): boolean {
  return pos.x - BALL_SIZE / 2 < BORDER ||
    pos.x + BALL_SIZE / 2 > GAME_W - BORDER ||
    pos.y - BALL_SIZE / 2 < BORDER ||
    pos.y + BALL_SIZE / 2 > GAME_H - BORDER;
}

/** Can the cue ball be put at `pos`? Not in a pocket, not on the cushion, not touching a ball that is still on the table. */
export function isValidPlacement(pos: Vec2, balls: ReadonlyArray<{ x: number; y: number; inHole: boolean; isWhite: boolean }>): boolean {
  if (isInPocket(pos) || isOutsideBorder(pos)) return false;
  return balls.every(b => b.isWhite || b.inHole || dist(pos, b) >= BALL_SIZE);
}

/** A moving ball in the simulation. */
export interface Body { x: number; y: number; vx: number; vy: number; moving: boolean; inHole: boolean }

/** Move one ball for one tick. Returns 'pocket' when it dropped into a pocket this tick. */
export function stepBody(b: Body): 'pocket' | null {
  if (!b.moving || b.inHole) return null;
  let x = b.x + b.vx * DELTA;
  let y = b.y + b.vy * DELTA;
  let vx = b.vx;
  let vy = b.vy;

  if (isInPocket({ x, y })) {
    b.x = x; b.y = y; b.vx = 0; b.vy = 0; b.moving = false; b.inHole = true;
    return 'pocket';
  }

  let cushion = false;
  if (x - BALL_SIZE / 2 < BORDER) { vx = Math.abs(vx); x = BORDER + BALL_SIZE / 2; cushion = true; }
  else if (x + BALL_SIZE / 2 > GAME_W - BORDER) { vx = -Math.abs(vx); x = GAME_W - BORDER - BALL_SIZE / 2; cushion = true; }
  if (y - BALL_SIZE / 2 < BORDER) { vy = Math.abs(vy); y = BORDER + BALL_SIZE / 2; cushion = true; }
  else if (y + BALL_SIZE / 2 > GAME_H - BORDER) { vy = -Math.abs(vy); y = GAME_H - BORDER - BALL_SIZE / 2; cushion = true; }

  if (cushion) { vx *= 0.95; vy *= 0.95; }
  vx *= 0.98;
  vy *= 0.98;

  b.x = x; b.y = y; b.vx = vx; b.vy = vy;
  if (Math.abs(vx) < 1 && Math.abs(vy) < 1) { b.vx = 0; b.vy = 0; b.moving = false; }
  return null;
}

/**
 * Two balls closer than a ball's width collide: each gets pushed along the line between the centres, by a power taken from the sum of
 * the speeds. Changes both bodies' velocities. Returns true when they collided.
 */
export function collide(a: Body, b: Body): boolean {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d >= BALL_SIZE) return false;

  // The unit vector from b to a. Two balls exactly on top of each other have no direction: use +x (what atan2(0, 0) = 0 gave).
  const ux = d === 0 ? 1 : dx / d;
  const uy = d === 0 ? 0 : dy / d;
  const power = (Math.abs(a.vx) + Math.abs(a.vy) + Math.abs(b.vx) + Math.abs(b.vy)) * 0.00482;

  b.vx = (b.vx + 90 * -ux * power) * 0.97;
  b.vy = (b.vy + 90 * -uy * power) * 0.97;
  a.vx = (a.vx + 90 * ux * power) * 0.97;
  a.vy = (a.vy + 90 * uy * power) * 0.97;
  return true;
}
