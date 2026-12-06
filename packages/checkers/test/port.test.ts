/**
 * The README's "Native apps and other languages" section says what to port. This test is an independent port written
 * only from that section (it shares no code with src/), and it must agree with the package on every legal move and every
 * vector. If it ever disagrees, either the package or that README section is wrong.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, initialState, legalMoves, status } from '../src/index';
import type { CkMove, CkState } from '../src/index';
import { mulberry32 } from './helpers';

type P = { player: string; type: string } | null;
interface S { board: P[]; turn: string; halfmoveClock: number }
interface M { from: number; path: number[]; captures: number[] }

const KING: Array<[number, number]> = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const dirs = (p: NonNullable<P>): Array<[number, number]> =>
  p.type === 'king' ? KING : p.player === 'red' ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]];
const inside = (r: number, c: number) => r >= 0 && r < 8 && c >= 0 && c < 8;
const crown = (player: string) => (player === 'red' ? 0 : 7);

function chains(s: S, from: number): M[] {
  const piece = s.board[from]!;
  const out: M[] = [];
  const go = (at: number, path: number[], taken: number[]): void => {
    let any = false;
    const row = Math.floor(at / 8);
    const col = at % 8;
    for (const [dr, dc] of dirs(piece)) {
      if (!inside(row + 2 * dr, col + 2 * dc)) continue;
      const over = (row + dr) * 8 + (col + dc);
      const to = (row + 2 * dr) * 8 + (col + 2 * dc);
      const victim = s.board[over];
      if (!victim || victim.player === piece.player || taken.includes(over)) continue;
      const empty = s.board[to] === null || to === from; // the origin is empty once the piece has left it; captured pieces stay put
      if (!empty) continue;
      any = true;
      const nextPath = [...path, to];
      const nextTaken = [...taken, over];
      if (piece.type === 'man' && Math.floor(to / 8) === crown(piece.player)) out.push({ from, path: nextPath, captures: nextTaken });
      else go(to, nextPath, nextTaken);
    }
    if (!any && taken.length > 0) out.push({ from, path, captures: taken });
  };
  go(from, [], []);
  return out;
}

function portMoves(s: S): M[] {
  const caps: M[] = [];
  for (let sq = 0; sq < 64; sq++) if (s.board[sq]?.player === s.turn) caps.push(...chains(s, sq));
  if (caps.length) return caps;
  const quiet: M[] = [];
  for (let sq = 0; sq < 64; sq++) {
    const p = s.board[sq];
    if (!p || p.player !== s.turn) continue;
    for (const [dr, dc] of dirs(p)) {
      const r = Math.floor(sq / 8) + dr;
      const c = (sq % 8) + dc;
      if (inside(r, c) && s.board[r * 8 + c] === null) quiet.push({ from: sq, path: [r * 8 + c], captures: [] });
    }
  }
  return quiet;
}

function portStatus(s: S) {
  const moves = portMoves(s);
  if (moves.length === 0) return { over: true, winner: s.turn === 'red' ? 'black' : 'red', reason: 'no_moves' };
  if (!s.board.some((p) => p && p.player !== s.turn)) return { over: true, winner: s.turn, reason: 'no_pieces' };
  if (s.halfmoveClock >= 80) return { over: true, winner: null, reason: 'no_progress' };
  return { over: false };
}

function portApply(s: S, move: unknown): { ok: true; state: S } | { ok: false; reason: string } {
  const st = portStatus(s);
  if (st.over) return { ok: false, reason: 'game_over' };
  const m = move as Partial<M> | null | undefined;
  const found = portMoves(s).find(
    (l) => m && l.from === m.from && JSON.stringify(l.path) === JSON.stringify(m.path) && JSON.stringify(l.captures) === JSON.stringify(m.captures ?? []),
  );
  if (!found) return { ok: false, reason: 'illegal_move' };
  const piece = s.board[found.from]!;
  const board = s.board.slice();
  board[found.from] = null;
  for (const c of found.captures) board[c] = null;
  const last = found.path[found.path.length - 1]!;
  board[last] = { player: piece.player, type: piece.type === 'man' && Math.floor(last / 8) === crown(piece.player) ? 'king' : piece.type };
  const progress = found.captures.length > 0 || piece.type === 'man';
  return { ok: true, state: { board, turn: piece.player === 'red' ? 'black' : 'red', halfmoveClock: progress ? 0 : s.halfmoveClock + 1 } };
}

test('the README port lists exactly the package\'s legal moves, in the same order, over 60 random games', () => {
  let positions = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const rand = mulberry32(seed + 900);
    let state: CkState = initialState();
    while (!status(state).over) {
      assert.deepEqual(portMoves(state as S), legalMoves(state), `seed ${seed}`);
      assert.deepEqual(portStatus(state as S), status(state));
      positions++;
      const moves = legalMoves(state);
      const r = applyMove(state, moves[Math.floor(rand() * moves.length)]!);
      if (!r.ok) throw new Error('unreachable');
      state = r.state;
    }
  }
  assert.ok(positions > 1500);
});

test('the README port gives the same result as every vector', () => {
  const file = JSON.parse(readFileSync(new URL('../vectors/checkers.json', import.meta.url), 'utf8')) as {
    vectors: Array<{ name: string; state: CkState; move: unknown; expect: { ok: boolean; reason?: string; state?: CkState } }>;
  };
  for (const v of file.vectors) {
    const r = portApply(v.state as S, v.move as CkMove);
    assert.equal(r.ok, v.expect.ok, v.name);
    if (r.ok) assert.deepEqual(r.state, v.expect.state, v.name);
    else assert.equal(r.reason, v.expect.reason, v.name);
  }
});
