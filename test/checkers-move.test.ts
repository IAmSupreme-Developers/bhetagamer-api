import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { playMove, validMovesFor } from '../src/lib/games/checkers/move';
import type { CheckersMoveOutcome } from '../src/lib/games/checkers/move';
// Verbatim copy of the server's original engine, kept in the package for its own differential test.
import { CheckersEngine as OriginalEngine } from '../packages/checkers/reference/CheckersEngine';
import { fromPicture, mulberry32 } from '../packages/checkers/test/helpers';
import { initialState } from '@beta-gamer/checkers';
import type { Cell, Player } from '@beta-gamer/checkers';

function must<T>(value: T | null, label = 'expected a legal move'): T {
  if (value === null) throw new Error(label);
  return value;
}
const key = (m: { from: number; to: number; captures?: number[] }) => `${m.from}>${m.to}|${(m.captures ?? []).join(',')}`;
const START = initialState();

test('opening: the moves of a piece come back in the old { from, to } shape', () => {
  assert.deepEqual(validMovesFor(START.board, 'red', 0, 42), [{ from: 42, to: 33 }, { from: 42, to: 35 }]);
  assert.deepEqual(validMovesFor(START.board, 'red', 0, 0), []);
  assert.deepEqual(validMovesFor(START.board, 'black', 0, 42), [], 'not the side to move');
});

test('junk positions give no moves instead of crashing', () => {
  for (const bad of [-1, 64, 1.5, NaN, Infinity, 'x', null, undefined, {}, []]) {
    assert.deepEqual(validMovesFor(START.board, 'red', 0, bad as number), [], String(bad));
  }
});

test('a quiet move in the old shape: board, turn, clock and the move that was applied', () => {
  const out = must(playMove(START.board, 'red', 7, { from: 42, to: 35 }));
  assert.deepEqual(out.board[35], { player: 'red', type: 'man' });
  assert.equal(out.board[42], null);
  assert.equal(out.currentPlayer, 'black');
  assert.equal(out.halfmoveClock, 0, 'a man move resets the clock');
  assert.deepEqual(out.move, { from: 42, to: 35 });
  assert.deepEqual([out.winner, out.isDraw, out.reason], [null, false, null]);
});

const CAPTURE = fromPicture(['.b......', '........', '........', '........', '...b....', '..r.....', '........', 'r.......'], 'red');

test('a capture in the old shape removes only the jumped piece', () => {
  const out = must(playMove(CAPTURE.board, 'red', 0, { from: 42, to: 28, captures: [35] }));
  assert.equal(out.board[35], null);
  assert.equal(out.board[1]?.player, 'black');
  assert.deepEqual(out.move, { from: 42, to: 28, captures: [35] });
});

test('the package\'s own move shape (with a path) is accepted too', () => {
  const out = must(playMove(CAPTURE.board, 'red', 0, { from: 42, path: [28], captures: [35] }));
  assert.deepEqual(out.move, { from: 42, to: 28, captures: [35] });
});

test('a forged capture list is refused; the original engine accepted it and deleted the extra piece', () => {
  const forged = { from: 42, to: 28, captures: [35, 1] };
  const old = new OriginalEngine();
  old.loadState(CAPTURE.board.map((c) => (c ? { ...c } : null)), 'red');
  assert.equal(old.makeMove(forged), true, 'the original engine took the client\'s list');
  assert.equal(old.getBoard()[1], null, 'and removed a piece that was never jumped');

  assert.equal(playMove(CAPTURE.board, 'red', 0, forged), null);
  assert.equal(playMove(CAPTURE.board, 'red', 0, { from: 42, to: 28, captures: [1] }), null);
  assert.equal(playMove(CAPTURE.board, 'red', 0, { from: 42, to: 28 }), null, 'a capture needs its list');
  assert.equal(playMove(CAPTURE.board, 'red', 0, { from: 42, path: [28], captures: [35, 1] }), null);
});

test('capturing is mandatory: a quiet move is refused while a capture exists', () => {
  assert.equal(playMove(CAPTURE.board, 'red', 0, { from: 56, to: 49 }), null);
  assert.deepEqual(validMovesFor(CAPTURE.board, 'red', 0, 56), []);
});

test('moves that are not legal here, or not even shaped like a move, are refused', () => {
  const junk: unknown[] = [
    undefined, null, 3, 'x', [], true, {}, { from: 42 }, { to: 35 }, { from: '42', to: 35 }, { from: 42, to: '35' }, { from: 42.5, to: 35 },
    { from: 42, to: 99 }, { from: 42, to: 35, captures: 'x' }, { from: 42, to: 35, captures: [99] }, { from: 17, to: 24 }, { from: 40, to: 26 },
    { from: 42, path: [] }, { from: 42, path: ['35'] },
  ];
  for (const move of junk) assert.equal(playMove(START.board, 'red', 0, move), null, JSON.stringify(move));
});

test('the side that cannot move after a move loses, with the old wording', () => {
  const s = fromPicture(['........', '........', '........', '........', '........', '..r.....', '........', 'b.......'], 'red');
  const out = must(playMove(s.board, 'red', 0, { from: 42, to: 35 }));
  assert.deepEqual([out.winner, out.isDraw, out.reason], ['red', false, 'No valid moves']);
});

test('capturing the last piece wins, with the old wording', () => {
  const s = fromPicture(['........', '........', '........', '........', '...b....', '..r.....', '........', '........'], 'red');
  const out = must(playMove(s.board, 'red', 0, { from: 42, to: 28, captures: [35] }));
  assert.deepEqual([out.winner, out.isDraw, out.reason], ['red', false, 'No valid moves']);
});

test('a draw after 80 plies with no capture and no man move, with the old wording', () => {
  const kings = fromPicture(['.B......', '........', '........', '........', '........', '........', '........', '......R.'], 'red');
  const out = must(playMove(kings.board, 'red', 79, { from: 62, to: 55 }));
  assert.deepEqual([out.winner, out.isDraw, out.reason, out.halfmoveClock], [null, true, 'Move limit reached', 80]);
  const early = must(playMove(kings.board, 'red', 10, { from: 62, to: 55 }));
  assert.deepEqual([early.winner, early.isDraw, early.reason, early.halfmoveClock], [null, false, null, 11]);
});

test('rooms created before the clock existed have no halfmoveClock and start counting from 0', () => {
  const kings = fromPicture(['.B......', '........', '........', '........', '........', '........', '........', '......R.'], 'red');
  assert.equal(must(playMove(kings.board, 'red', undefined, { from: 62, to: 55 })).halfmoveClock, 1);
  assert.deepEqual(validMovesFor(kings.board, 'red', undefined, 62), [{ from: 62, to: 53 }, { from: 62, to: 55 }]);
});

test('a corrupt stored board is refused instead of crashing', () => {
  const bad: Array<[Cell[], Player]> = [
    [[], 'red'],
    [START.board.slice(1), 'red'],
    [START.board.map((c, i) => (i === 0 ? { player: 'red', type: 'man' } : c)), 'red'], // a piece on a light square
    [START.board.map((c, i) => (i === 1 ? ({ player: 'blue', type: 'man' } as never) : c)), 'red'],
    [START.board, 'white' as never],
  ];
  for (const [board, turn] of bad) {
    assert.equal(playMove(board, turn, 0, { from: 42, to: 35 }), null);
    assert.deepEqual(validMovesFor(board, turn, 0, 42), []);
  }
  assert.equal(playMove(START.board, 'red', -3, { from: 42, to: 35 }), null, 'a negative clock is not a valid state');
});

test('no move is accepted once the game is over', () => {
  const over = fromPicture(['........', '........', '........', '........', '........', '..b.....', '.b......', 'r.......'], 'red');
  assert.equal(playMove(over.board, 'red', 0, { from: 56, to: 49 }), null);
  const drawn = fromPicture(['.B......', '........', '........', '........', '........', '........', '........', '......R.'], 'red');
  assert.equal(playMove(drawn.board, 'red', 80, { from: 62, to: 55 }), null);
});

test('does not mutate the stored board it is given, and survives a JSON round trip between moves', () => {
  const stored = START.board.map((c) => (c ? { ...c } : null));
  const copy = JSON.stringify(stored);
  playMove(stored, 'red', 0, { from: 42, to: 35 });
  assert.equal(JSON.stringify(stored), copy);

  const rand = mulberry32(21);
  let board: Cell[] = START.board;
  let turn: Player = 'red';
  let clock = 0;
  for (let ply = 0; ply < 80; ply++) {
    const moves: Array<{ from: number; to: number; captures?: number[] }> = [];
    for (let sq = 0; sq < 64; sq++) moves.push(...validMovesFor(board, turn, clock, sq));
    if (moves.length === 0) break;
    const out: CheckersMoveOutcome = must(playMove(board, turn, clock, moves[Math.floor(rand() * moves.length)]));
    const saved: CheckersMoveOutcome = JSON.parse(JSON.stringify(out));
    board = saved.board;
    turn = saved.currentPlayer;
    clock = saved.halfmoveClock;
    if (saved.winner || saved.isDraw) break;
  }
  assert.ok(board.filter((c) => c).length <= 24);
});

test('plays exactly like the original engine on 400 random games, apart from the forged-capture hole and the draw rule', () => {
  let positions = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const rand = mulberry32(seed);
    const original = new OriginalEngine();
    let board: Cell[] = START.board;
    let turn: Player = 'red';
    let clock = 0;
    for (let ply = 0; ply < 300; ply++) {
      const oldMoves: Array<{ from: number; to: number; captures?: number[] }> = [];
      for (let sq = 0; sq < 64; sq++) oldMoves.push(...original.getValidMoves(sq));
      const mine: typeof oldMoves = [];
      for (let sq = 0; sq < 64; sq++) mine.push(...validMovesFor(board, turn, clock, sq));
      assert.deepEqual(mine.map(key).sort(), oldMoves.map(key).sort(), `seed ${seed} ply ${ply}: valid moves`);
      positions++;
      if (oldMoves.length === 0) break;

      const pick = oldMoves[Math.floor(rand() * oldMoves.length)]!;
      assert.equal(original.makeMove(pick), true);
      const out: CheckersMoveOutcome = must(playMove(board, turn, clock, pick), `seed ${seed} ply ${ply}: ${key(pick)}`);
      assert.deepEqual(out.board, original.getBoard(), `seed ${seed} ply ${ply}: board`);
      assert.equal(out.currentPlayer, original.getCurrentPlayer());
      assert.equal(key(out.move), key(pick), 'the applied move is the move that was sent');
      board = out.board;
      turn = out.currentPlayer;
      clock = out.halfmoveClock;

      const expected = original.checkGameOver();
      if (expected.isDraw) break; // the original's draw rule (over 200 moves in history) is replaced on purpose
      assert.deepEqual({ winner: out.winner, isDraw: out.isDraw, reason: out.reason }, { winner: expected.winner, isDraw: expected.isDraw, reason: expected.reason ?? null }, `seed ${seed} ply ${ply}: result`);
      if (out.winner || out.isDraw) break;
    }
  }
  assert.ok(positions > 8000, `only ${positions} positions compared`);
});

test("the package's shared vectors give the same answers through the server's move step", () => {
  const file = JSON.parse(readFileSync(new URL('../packages/checkers/vectors/checkers.json', import.meta.url), 'utf8')) as {
    vectors: Array<{ name: string; state: { board: Cell[]; turn: Player; halfmoveClock: number }; move: any; expect: { ok: boolean; state?: { board: Cell[]; turn: Player; halfmoveClock: number } } }>;
  };
  let accepted = 0;
  let refused = 0;
  for (const v of file.vectors) {
    const out = playMove(v.state.board, v.state.turn, v.state.halfmoveClock, v.move);
    // The server's step also takes the old { from, to } shape, which the package's own applyMove deliberately refuses:
    // that vector is about the package, so here it only has to run without throwing.
    if (!v.expect.ok && !Array.isArray(v.move?.path) && typeof v.move?.from === 'number' && typeof v.move?.to === 'number') continue;
    if (v.expect.ok) {
      assert.ok(out, `refused: ${v.name}`);
      assert.deepEqual(out!.board, v.expect.state!.board, v.name);
      assert.equal(out!.currentPlayer, v.expect.state!.turn, v.name);
      assert.equal(out!.halfmoveClock, v.expect.state!.halfmoveClock, v.name);
      accepted++;
    } else {
      assert.equal(out, null, `accepted: ${v.name}`);
      refused++;
    }
  }
  assert.ok(accepted > 80 && refused > 20, `${accepted} accepted, ${refused} refused`);
});
