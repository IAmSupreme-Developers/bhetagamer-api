/**
 * The computer opponent for the practice page. Pure: randomness comes in as an argument, and every rule (what is legal,
 * what a win is) comes from @beta-gamer/tictactoe. Never used on a live match: those opponents are other players or
 * server-side bots.
 */
import { applyMove, legalMoves, status } from '@beta-gamer/tictactoe';
import type { Mark, TttState } from '@beta-gamer/tictactoe';

export type Level = 'easy' | 'unbeatable';

/** Score for `me` with `state` on the board and `mover` to play: +1 win, 0 draw, -1 loss, quicker wins score higher. */
function score(state: TttState, me: Mark, depth: number): number {
  const s = status(state);
  if (s.over) return s.winner === null ? 0 : s.winner === me ? 10 - depth : depth - 10;
  const maximizing = state.turn === me;
  let best = maximizing ? -Infinity : Infinity;
  for (const move of legalMoves(state)) {
    const r = applyMove(state, move);
    if (!r.ok) continue;
    const v = score(r.state, me, depth + 1);
    best = maximizing ? Math.max(best, v) : Math.min(best, v);
  }
  return best;
}

/** A cell for `state.turn` to play, or null if the game is over. `rng` returns a number in [0, 1). */
export function chooseMove(state: TttState, level: Level, rng: () => number): number | null {
  const moves = legalMoves(state);
  if (moves.length === 0) return null;
  const pick = <T,>(list: T[]): T => list[Math.min(list.length - 1, Math.floor(rng() * list.length))];

  if (level === 'easy') return pick(moves).cell;

  const me = state.turn;
  let bestScore = -Infinity;
  let best: number[] = [];
  for (const move of moves) {
    const r = applyMove(state, move);
    if (!r.ok) continue;
    const v = score(r.state, me, 1);
    if (v > bestScore) { bestScore = v; best = [move.cell]; }
    else if (v === bestScore) best.push(move.cell);
  }
  return pick(best);
}
