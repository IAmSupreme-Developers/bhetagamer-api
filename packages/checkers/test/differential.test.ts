/**
 * Proves the package plays exactly like the engine the server ran before (reference/CheckersEngine.ts, a verbatim
 * copy). The only differences, both deliberate:
 *   - A king that jumps a full circle and ends on its own starting square: the old engine deleted the king when the
 *     move was applied (see the last test); the package keeps it.
 *   - Captured pieces now stay on the board until the chain ends (rule D6). That cannot change which moves are legal:
 *     a landing square always has the same row parity as the chain's start and a captured piece's square the opposite,
 *     so the two never coincide (a test below checks it). If the old engine ever offered a chain landing on a captured
 *     square, the position is counted in `skippedD6` and skipped; it has not happened once in any run so far.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CheckersEngine } from '../reference/CheckersEngine';
import type { Move } from '../reference/CheckersEngine';
import { applyMove, initialState, legalMoves, status, toLegacyMove } from '../src/index';
import type { CkState, Cell } from '../src/index';
import { fromPicture, mulberry32 } from './helpers';

const GAMES = Number(process.env.CK_DIFF_GAMES ?? 300);
const BOARDS = Number(process.env.CK_DIFF_BOARDS ?? 4000);

const key = (m: { from: number; to: number; captures?: number[] }) => `${m.from}>${m.to}|${(m.captures ?? []).join(',')}`;

/** True when the old engine's chain lands on a square where an earlier-captured piece stood (what D6 forbids). */
function landsOnCaptured(m: Move): boolean {
  const caps = m.captures ?? [];
  let prevRow = Math.floor(m.from / 8);
  let prevCol = m.from % 8;
  for (let i = 0; i < caps.length; i++) {
    const midRow = Math.floor(caps[i]! / 8);
    const midCol = caps[i]! % 8;
    const landRow = 2 * midRow - prevRow;
    const landCol = 2 * midCol - prevCol;
    const land = landRow * 8 + landCol;
    if (caps.slice(0, i).indexOf(land) !== -1) return true;
    prevRow = landRow;
    prevCol = landCol;
  }
  return false;
}

function refFor(state: CkState): CheckersEngine {
  const ref = new CheckersEngine();
  ref.loadState(state.board.map((c) => (c ? { ...c } : null)), state.turn);
  return ref;
}

interface Tally { positions: number; skippedD6: number; movesCompared: number; applied: number; loops: number }

function comparePosition(state: CkState, tally: Tally): void {
  tally.positions++;
  const ref = refFor(state);

  // Original legal moves per piece.
  const refMoves: Move[] = [];
  for (let sq = 0; sq < 64; sq++) refMoves.push(...ref.getValidMoves(sq));
  const affected = refMoves.some(landsOnCaptured);

  // The old engine's winner and reason. Its move-limit draw needs history, which a rebuilt engine never has.
  const over = ref.checkGameOver();
  const st = status(state);
  if (over.winner) {
    assert.ok(st.over && st.winner === over.winner, 'winner');
    assert.equal(st.over && st.reason === 'no_moves', over.reason === 'No valid moves');
    assert.equal(st.over && st.reason === 'no_pieces', over.reason === 'All pieces captured');
  } else {
    assert.equal(st.over, false, 'not over');
  }

  const pkgMoves = legalMoves(state);
  if (affected) {
    tally.skippedD6++;
    for (const m of pkgMoves) { // the package never lands on a captured square
      const landings = m.path.slice(0, -1);
      for (const sq of landings) assert.equal(m.captures.indexOf(sq), -1);
    }
    return;
  }

  if (!st.over || st.reason === 'no_moves') {
    assert.deepEqual(pkgMoves.map((m) => key(toLegacyMove(m))).sort(), refMoves.map(key).sort(), 'legal moves');
  }
  tally.movesCompared += pkgMoves.length;

  for (const m of pkgMoves) {
    const legacy = toLegacyMove(m);
    const result = applyMove(state, m);
    assert.ok(result.ok);
    if (!result.ok) return;
    const last = m.path[m.path.length - 1];
    if (last === m.from) { tally.loops++; continue; } // the old engine deleted the king here
    const old = refFor(state);
    assert.equal(old.makeMove(legacy), true, 'old engine refused a move the package offers');
    assert.deepEqual(result.state.board, old.getBoard(), `board after ${key(legacy)}`);
    assert.equal(result.state.turn, old.getCurrentPlayer(), 'turn');
    tally.applied++;
  }
}

test(`${GAMES} random games: every position matches the original engine`, () => {
  const tally: Tally = { positions: 0, skippedD6: 0, movesCompared: 0, applied: 0, loops: 0 };
  for (let seed = 1; seed <= GAMES; seed++) {
    const rand = mulberry32(seed);
    let state = initialState();
    let guard = 0;
    while (!status(state).over && guard++ < 400) {
      comparePosition(state, tally);
      const moves = legalMoves(state);
      const r = applyMove(state, moves[Math.floor(rand() * moves.length)]!);
      assert.ok(r.ok);
      if (!r.ok) return;
      state = r.state;
    }
  }
  console.log('random games:', JSON.stringify(tally));
  assert.ok(tally.positions > 5000);
  assert.ok(tally.applied > 20000);
});

function randomBoard(rand: () => number): CkState {
  const density = 0.1 + rand() * 0.35;
  const board: Cell[] = new Array<Cell>(64).fill(null);
  for (let sq = 0; sq < 64; sq++) {
    if ((Math.floor(sq / 8) + (sq % 8)) % 2 !== 1) continue;
    if (rand() >= density) continue;
    board[sq] = { player: rand() < 0.5 ? 'red' : 'black', type: rand() < 0.35 ? 'king' : 'man' };
  }
  return { board, turn: rand() < 0.5 ? 'red' : 'black', halfmoveClock: 0 };
}

test(`${BOARDS} random boards (many kings, long chains) match the original engine`, () => {
  const rand = mulberry32(2024);
  const tally: Tally = { positions: 0, skippedD6: 0, movesCompared: 0, applied: 0, loops: 0 };
  for (let i = 0; i < BOARDS; i++) comparePosition(randomBoard(rand), tally);
  console.log('random boards:', JSON.stringify(tally));
  assert.ok(tally.movesCompared > 5000);
});

test('known old-engine defect: a king that jumps a full circle is deleted when the move is applied; the package keeps it', () => {
  const state = fromPicture(['........', '..b.b...', '........', '..b.b...', '...R....', '........', '........', '........'], 'red');
  const old = refFor(state);
  const loop = old.getValidMoves(35).find((m) => m.to === 35);
  assert.ok(loop, 'the old engine offers the circle');
  assert.equal(old.makeMove(loop!), true);
  assert.equal(old.getBoard()[35], null, 'the old engine erased the king');
  const mine = legalMoves(state).find((m) => m.path[m.path.length - 1] === 35)!;
  const result = applyMove(state, mine);
  assert.ok(result.ok);
  if (result.ok) assert.deepEqual(result.state.board[35], { player: 'red', type: 'king' });
});

test('D6 changes nothing: a chain\'s landing squares and its captured squares are on opposite row parities', () => {
  const rand = mulberry32(77);
  for (let i = 0; i < 3000; i++) {
    for (const m of legalMoves(randomBoard(rand))) {
      if (m.captures.length === 0) continue; // a quiet step moves one row, not two
      const startParity = Math.floor(m.from / 8) % 2;
      for (const land of m.path) assert.equal(Math.floor(land / 8) % 2, startParity);
      for (const cap of m.captures) assert.notEqual(Math.floor(cap / 8) % 2, startParity);
    }
  }
});

test('every accepted vector gives the same board and turn on the original engine (except the circle jump)', () => {
  const file = JSON.parse(readFileSync(new URL('../vectors/checkers.json', import.meta.url), 'utf8')) as {
    vectors: Array<{ name: string; state: CkState; move: { from: number; path: number[]; captures: number[] }; expect: { ok: boolean; state?: CkState } }>;
  };
  let checked = 0;
  for (const v of file.vectors) {
    if (!v.expect.ok) continue;
    const last = v.move.path[v.move.path.length - 1]!;
    if (last === v.move.from) continue; // the old engine deletes the king on a full circle
    const old = refFor(v.state);
    assert.equal(old.makeMove(toLegacyMove({ ...v.move, captures: v.move.captures ?? [] })), true, `old engine refused: ${v.name}`);
    assert.deepEqual(v.expect.state!.board, old.getBoard(), v.name);
    assert.equal(v.expect.state!.turn, old.getCurrentPlayer(), v.name);
    checked++;
  }
  assert.ok(checked > 80, `only ${checked} vectors were checked`);
});
