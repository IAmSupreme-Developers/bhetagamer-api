/**
 * The computer opponent for practice games. It asks @beta-gamer/connect4 for everything about the rules (which
 * columns are open, what a move does, whether the game is over), so it can never play a move the package would
 * refuse. Pure: no clock, and randomness only through the `rand` argument, so tests are reproducible.
 *
 *   easy   - looks one move ahead (takes a win, avoids handing one over) but plays a random column a third of the time
 *   medium - minimax, 4 plies
 *   hard   - minimax with alpha-beta, 6 plies
 */
import { applyMove, legalColumns, status } from '@beta-gamer/connect4';
import type { C4State, Disc } from '@beta-gamer/connect4';

export type Level = 'easy' | 'medium' | 'hard';

const DEPTH: Record<Level, number> = { easy: 2, medium: 4, hard: 6 };
const BLUNDER_RATE = 0.35;
const WIN = 1_000_000;

/** Columns ordered from the middle outwards: better moves first makes alpha-beta cut far more. */
function centreFirst(columns: readonly number[], cols: number): number[] {
  const mid = (cols - 1) / 2;
  return columns.slice().sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b);
}

function other(d: Disc): Disc {
  return d === 'red' ? 'yellow' : 'red';
}

/** Weight of a window that holds `k` discs of one colour and no discs of the other. */
const WEIGHT = [0, 1, 6, 36, 216, 1296, 7776, 46656, 279936, 1679616, 10077696];

/** How good the board looks for `me`: open lines weighted by how many discs they hold, plus a pull to the middle. */
export function evaluate(state: C4State, me: Disc): number {
  const { rows, cols, winLength: n, board } = state;
  let score = 0;

  // Every window of `n` cells in the four directions, counted in place (no allocation: this runs at every leaf).
  const dirs = [0, 1, 1, 0, 1, 1, 1, -1];
  for (let d = 0; d < 8; d += 2) {
    const dr = dirs[d];
    const dc = dirs[d + 1];
    for (let r = 0; r < rows; r++) {
      const er = r + dr * (n - 1);
      if (er < 0 || er >= rows) continue;
      for (let c = 0; c < cols; c++) {
        const ec = c + dc * (n - 1);
        if (ec < 0 || ec >= cols) continue;
        let mine = 0;
        let theirs = 0;
        for (let k = 0; k < n; k++) {
          const cell = board[(r + dr * k) * cols + (c + dc * k)];
          if (cell === null) continue;
          if (cell === me) mine++;
          else theirs++;
        }
        if (mine > 0 && theirs === 0) score += WEIGHT[Math.min(mine, WEIGHT.length - 1)];
        else if (theirs > 0 && mine === 0) score -= WEIGHT[Math.min(theirs, WEIGHT.length - 1)] * 1.15;
      }
    }
  }

  const mid = (cols - 1) / 2;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = board[r * cols + c];
      if (cell === null) continue;
      const pull = (mid - Math.abs(c - mid)) * 0.5;
      score += cell === me ? pull : -pull;
    }
  }
  return score;
}

/** Negamax with alpha-beta. Scores are from the point of view of the side to move in `state`. */
function negamax(state: C4State, depth: number, alpha: number, beta: number, ply: number): number {
  const s = status(state);
  if (s.over) {
    if (s.winner === null) return 0;
    // The side to move can only have lost (the mover just won on the previous ply), so prefer slower losses.
    return -(WIN - ply);
  }
  if (depth === 0) return evaluate(state, state.turn);

  let best = -Infinity;
  for (const column of centreFirst(legalColumns(state), state.cols)) {
    const r = applyMove(state, { column });
    if (!r.ok) continue;
    const v = -negamax(r.state, depth - 1, -beta, -alpha, ply + 1);
    if (v > best) best = v;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best === -Infinity ? 0 : best;
}

/** Score every legal column for the side to move (higher is better). Exposed for tests. */
export function scoreColumns(state: C4State, depth: number): { column: number; score: number }[] {
  const out: { column: number; score: number }[] = [];
  for (const column of centreFirst(legalColumns(state), state.cols)) {
    const r = applyMove(state, { column });
    if (!r.ok) continue;
    out.push({ column, score: -negamax(r.state, depth - 1, -Infinity, Infinity, 1) });
  }
  return out;
}

/** The column the computer plays, or null when there is no legal move (game over). */
export function chooseColumn(state: C4State, level: Level, rand: () => number = Math.random): number | null {
  const open = legalColumns(state);
  if (open.length === 0) return null;

  const scored = scoreColumns(state, DEPTH[level]);
  if (scored.length === 0) return null;
  const best = Math.max(...scored.map((s) => s.score));

  if (level === 'easy' && rand() < BLUNDER_RATE && best < WIN - 100) {
    // A blunder never ignores a win that is on the board right now: that would look broken, not human.
    return open[Math.floor(rand() * open.length) % open.length];
  }
  const top = scored.filter((s) => s.score === best);
  return top[Math.floor(rand() * top.length) % top.length].column;
}
