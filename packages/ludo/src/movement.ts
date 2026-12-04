import { BASE, FINISHED, RING_SIZE, STRETCH_LEN, STRETCH_START } from './constants';
import { toAbsolute, toLocal } from './board';
import { LUDO_RULES } from './rules';
import type { LudoColor, LudoPlayerState, LudoRules, LudoState, LudoToken } from './types';

const inStretch = (t: LudoToken): boolean => t.position >= STRETCH_START && t.position < FINISHED;

/**
 * Where a token would land after `dice`.
 *   -2          cannot move (base without enough sixes, finished, or overshoot)
 *   0 to 51     ring (absolute)
 *   52 to 56    home stretch
 *   57          finished
 *
 * `sixesSoFar` is the player's RUNNING consecutiveSixes, which already includes
 * the six just rolled. It only matters for leaving base.
 */
export function landingPosition(token: LudoToken, dice: number, rules: LudoRules, sixesSoFar: number = 1): number {
  if (token.position === BASE) {
    const effectiveSixes = dice === 6 ? sixesSoFar : 0;
    return effectiveSixes >= rules.sixesToStart ? toAbsolute(token.color, 1) : -2;
  }
  if (token.position === FINISHED) return -2;

  if (inStretch(token)) {
    const step = token.position - STRETCH_START + dice;
    if (step === STRETCH_LEN) return FINISHED; // exact finish
    if (step > STRETCH_LEN) return -2; // overshoot
    return STRETCH_START + step;
  }

  const local = toLocal(token.color, token.position);
  const newLocal = local + dice;
  // Historical fix 1: newLocal 57 (RING_SIZE + STRETCH_LEN) is a legal exact
  // finish, e.g. red on its last ring cell rolling a 6. It is not an overshoot.
  if (newLocal > RING_SIZE + STRETCH_LEN) return -2;
  // Historical fix 2: local step 52 is the FIRST stretch cell (position 52), so
  // the position is STRETCH_START + (newLocal - RING_SIZE). The older
  // (newLocal - 51) landed one cell too far and overflowed the 5-cell stretch.
  if (newLocal > RING_SIZE - 1) return STRETCH_START + (newLocal - RING_SIZE);
  return toAbsolute(token.color, newLocal);
}

/** Number of the player's unfinished tokens at `pos`. */
export function stackSize(player: LudoPlayerState, pos: number): number {
  let n = 0;
  for (const t of player.tokens) if (t.position === pos && !t.finished) n++;
  return n;
}

/** True when `pos` is a safe square, or the mover has a stack of 2+ there (when the rule is on). */
export function isEffectivelySafe(pos: number, mover: LudoPlayerState, rules: LudoRules): boolean {
  if (rules.safeSquares.indexOf(pos) !== -1) return true;
  if (rules.stackActivatesSafeZone && stackSize(mover, pos) >= 2) return true;
  return false;
}

/** True only when stackBlocksPath is on, dest is a ring cell and an opponent has 2+ tokens there. */
export function isBlockedByOpponent(dest: number, color: LudoColor, players: LudoPlayerState[], rules: LudoRules): boolean {
  if (!rules.stackBlocksPath) return false;
  if (dest < 0 || dest >= RING_SIZE) return false; // the home stretch is never blocked
  for (const p of players) {
    if (p.color === color) continue;
    if (stackSize(p, dest) >= 2) return true;
  }
  return false;
}

/**
 * True only when stackBlocksPath is on, the token is on the ring, dest is a
 * ring cell, and an opponent has 2+ tokens on a cell strictly between the
 * token and dest. Works across the 51-to-0 boundary because it compares local
 * steps, which never wrap (a ring token's local step is 1 to 51).
 */
export function isPathBlocked(token: LudoToken, dest: number, players: LudoPlayerState[], rules: LudoRules): boolean {
  if (!rules.stackBlocksPath) return false;
  if (token.position === BASE || inStretch(token) || dest >= STRETCH_START) return false;
  const fromLocal = toLocal(token.color, token.position);
  const destLocal = toLocal(token.color, dest);
  for (let step = fromLocal + 1; step < destLocal; step++) {
    const square = toAbsolute(token.color, step);
    for (const p of players) {
      if (p.color === token.color) continue;
      if (stackSize(p, square) >= 2) return true;
    }
  }
  return false;
}

function canMove(token: LudoToken, dice: number, players: LudoPlayerState[], rules: LudoRules, sixes: number): boolean {
  if (token.finished) return false;
  const dest = landingPosition(token, dice, rules, sixes);
  if (dest === -2) return false;
  if (isBlockedByOpponent(dest, token.color, players, rules)) return false;
  if (isPathBlocked(token, dest, players, rules)) return false;
  return true;
}

/**
 * Token ids the current player may move with state.dice. Empty when no die is
 * pending or the game is over. Order follows the player's tokens.
 */
export function legalTokenMoves(state: LudoState, rules: LudoRules = LUDO_RULES): string[] {
  if (state.dice === null || state.gameOver) return [];
  const player = state.players[state.currentTurn];
  if (!player) return [];
  const out: string[] = [];
  for (const t of player.tokens) {
    if (canMove(t, state.dice, state.players, rules, state.consecutiveSixes)) out.push(t.id);
  }
  return out;
}

export type MovePreview =
  | { ok: false }
  | { ok: true; from: number; dest: number; exitsBase: boolean; finishes: boolean; captures: string[] };

/**
 * What-if for UI and tooling, with exactly the applyMove semantics, for the
 * current player's token. `sixesSoFar` defaults to the running count after
 * this die: state.consecutiveSixes when the die is already rolled, otherwise
 * +1 for a six.
 */
export function previewMove(
  state: LudoState,
  tokenId: string,
  dice: number,
  rules: LudoRules = LUDO_RULES,
  sixesSoFar?: number,
): MovePreview {
  const mover = state.players[state.currentTurn];
  if (!mover || state.gameOver) return { ok: false };
  const token = mover.tokens.find(t => t.id === tokenId);
  if (!token) return { ok: false };
  const sixes =
    sixesSoFar !== undefined
      ? sixesSoFar
      : state.rolled && state.dice === dice
        ? state.consecutiveSixes
        : dice === 6
          ? state.consecutiveSixes + 1
          : state.consecutiveSixes;
  if (!canMove(token, dice, state.players, rules, sixes)) return { ok: false };
  const dest = landingPosition(token, dice, rules, sixes);
  const captures: string[] = [];
  if (dest >= 0 && dest < RING_SIZE) {
    // Capture safety is judged after the token has moved, with the mover's own stack.
    const moved: LudoPlayerState = {
      ...mover,
      tokens: mover.tokens.map(t => (t.id === tokenId ? { ...t, position: dest, finished: false } : t)),
    };
    if (!isEffectivelySafe(dest, moved, rules)) {
      for (const p of state.players) {
        if (p.id === mover.id) continue;
        for (const t of p.tokens) if (t.position === dest && !t.finished) captures.push(t.id);
      }
    }
  }
  return { ok: true, from: token.position, dest, exitsBase: token.position === BASE, finishes: dest === FINISHED, captures };
}
