/**
 * Practice mode: a whole Ludo game on this device, no server. You are red (p0); the other seats are played by a
 * simple computer. Every rule comes from @beta-gamer/ludo, so this is also the quickest way to exercise the
 * package in a browser. Pure functions: the dice come from an injected `rng`, so a test can script a whole game.
 */
import { LUDO_COLORS, LUDO_RULES, applyMove, applyRoll, initialState, legalTokenMoves, previewMove } from '@beta-gamer/ludo';
import type { LudoEvent, LudoRules, LudoState } from '@beta-gamer/ludo';

export interface Practice {
  state: LudoState;
  rules: LudoRules;
  /** Events of the last action (for a log line). */
  events: LudoEvent[];
  /** The die of the last roll, kept even when nothing could move (state.dice is null then). */
  lastDie: { playerId: string; dice: number } | null;
  /** A rejection from the last action, if any. */
  error: string | null;
}

export const HUMAN_ID = 'you';

export function startPractice(players: number, rules: LudoRules = LUDO_RULES): Practice {
  const n = Math.min(Math.max(Math.trunc(players) || 2, 2), LUDO_COLORS.length);
  const ids = [HUMAN_ID, ...Array.from({ length: n - 1 }, (_, i) => `cpu${i + 1}`)];
  return { state: initialState(ids, undefined, rules), rules, events: [], lastDie: null, error: null };
}

export const isHumanTurn = (p: Practice): boolean => !p.state.gameOver && p.state.players[p.state.currentTurn]?.id === HUMAN_ID;
export const isCpuTurn = (p: Practice): boolean => !p.state.gameOver && !isHumanTurn(p);

/** The current player rolls. `rng` returns a number in [0, 1). */
export function roll(p: Practice, rng: () => number): Practice {
  const playerId = p.state.players[p.state.currentTurn]?.id ?? '';
  const dice = Math.floor(rng() * 6) + 1;
  const r = applyRoll(p.state, { playerId, dice }, p.rules);
  if (!r.ok) return { ...p, events: [], error: r.reason };
  return { ...p, state: r.state, events: r.events, lastDie: { playerId, dice }, error: null };
}

/** The current player moves a token with the pending die. */
export function move(p: Practice, tokenId: string): Practice {
  const playerId = p.state.players[p.state.currentTurn]?.id ?? '';
  const r = applyMove(p.state, { playerId, tokenId }, p.rules);
  if (!r.ok) return { ...p, events: [], error: r.reason };
  return { ...p, state: r.state, events: r.events, error: null };
}

/** Token ids the human may click right now. */
export function humanMoves(p: Practice): string[] {
  return isHumanTurn(p) ? legalTokenMoves(p.state, p.rules) : [];
}

/**
 * The computer's pick among its legal tokens: capture first, then finishing, then leaving base, then the token
 * that is furthest along. Ties go to the lowest token index. No randomness, so a test can predict it.
 */
export function chooseCpuToken(state: LudoState, rules: LudoRules): string | null {
  const legal = legalTokenMoves(state, rules);
  if (legal.length === 0) return null;
  let best = legal[0];
  let bestScore = -Infinity;
  for (const id of legal) {
    const pv = previewMove(state, id, state.dice as number, rules);
    if (!pv.ok) continue;
    const score = pv.captures.length * 1000 + (pv.finishes ? 500 : 0) + (pv.exitsBase ? 300 : 0) + pv.dest;
    if (score > bestScore) { best = id; bestScore = score; }
  }
  return best;
}

/** One step for the computer: roll if it has not rolled, otherwise move. Does nothing on a human turn. */
export function cpuStep(p: Practice, rng: () => number): Practice {
  if (!isCpuTurn(p)) return p;
  if (!p.state.rolled) return roll(p, rng);
  const id = chooseCpuToken(p.state, p.rules);
  return id ? move(p, id) : p;
}

/** Run the computer until it is the human's turn or the game ends (used by tests and "skip ahead"). */
export function cpuUntilHuman(p: Practice, rng: () => number, maxSteps = 500): Practice {
  let cur = p;
  for (let i = 0; i < maxSteps && isCpuTurn(cur); i++) cur = cpuStep(cur, rng);
  return cur;
}
