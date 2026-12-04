import { COLOR_START, RING_SIZE } from './constants';
import type { LudoColor, LudoRules } from './types';

/** Local step (1 to 51 on the ring) to absolute ring position. */
export function toAbsolute(color: LudoColor, localStep: number): number {
  return (((COLOR_START[color] - 1 + localStep) % RING_SIZE) + RING_SIZE) % RING_SIZE;
}

/** Absolute ring position to the colour's local step. Returns 52 instead of 0. */
export function toLocal(color: LudoColor, absolute: number): number {
  return ((((absolute - (COLOR_START[color] - 1)) % RING_SIZE) + RING_SIZE) % RING_SIZE) || RING_SIZE;
}

/** Ring position a colour's token lands on when it leaves base. */
export function startCell(color: LudoColor): number {
  return COLOR_START[color];
}

export function isSafeSquare(position: number, rules: Pick<LudoRules, 'safeSquares'>): boolean {
  return rules.safeSquares.indexOf(position) !== -1;
}

