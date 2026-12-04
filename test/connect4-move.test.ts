import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { playMove } from '../src/lib/games/connect4/move';
// Verbatim copy of the server's original engine, kept in the package for its own differential test.
import { Connect4Engine as OriginalEngine } from '../packages/connect4/reference/Connect4Engine';
import type { Cell, Disc } from '@beta-gamer/connect4';

const R = 'red' as const;
const Y = 'yellow' as const;
const _ = null;

function must<T>(value: T | null, label = 'expected a legal move'): T {
  if (value === null) throw new Error(label);
  return value;
}
const ROWS = 6;
const COLS = 7;

const empty = (): Cell[] => new Array<Cell>(ROWS * COLS).fill(null);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('first disc falls to the bottom row and the other colour is next', () => {
  const out = must(playMove(empty(), R, 3));
  assert.equal(out.position, 5 * COLS + 3);
  assert.equal(out.board[5 * COLS + 3], R);
  assert.equal(out.currentPlayer, Y);
  assert.deepEqual([out.winner, out.winningCells, out.isDraw], [null, null, false]);
});

test('discs stack in a column', () => {
  let board = empty();
  const first = playMove(board, R, 0)!;
  const second = playMove(first.board, Y, 0)!;
  assert.equal(first.position, 5 * COLS);
  assert.equal(second.position, 4 * COLS);
});

test('a vertical four reports the winner and the four cells', () => {
  const board = empty();
  for (const r of [5, 4, 3]) board[r * COLS] = R;
  const out = must(playMove(board, R, 0));
  assert.equal(out.winner, R);
  assert.deepEqual(out.winningCells, [2 * COLS, 3 * COLS, 4 * COLS, 5 * COLS]);
  assert.equal(out.isDraw, false);
});

test('a full board with no line is a draw', () => {
  // A known drawn pattern with one cell (top of column 0) left to fill.
  const pattern = [
    'RRYYRRY',
    'YYRRYYR',
    'RRYYRRY',
    'YYRRYYR',
    'RRYYRRY',
    'YYRRYYR',
  ];
  const board: Cell[] = pattern.flatMap((row) => [...row].map((c): Cell => (c === 'R' ? R : Y)));
  const top = board[0];
  board[0] = _;
  const out = must(playMove(board, top as Disc, 0));
  assert.equal(out.isDraw, true);
  assert.equal(out.winner, null);
  assert.equal(out.winningCells, null);
});

test('full column, off-board and non-integer columns are refused', () => {
  const board = empty();
  for (let r = 0; r < ROWS; r++) board[r * COLS + 2] = r % 2 ? R : Y;
  assert.equal(playMove(board, R, 2), null, 'full column');
  for (const bad of [-1, 7, 99, 1.5, NaN, Infinity]) assert.equal(playMove(empty(), R, bad), null, String(bad));
  assert.equal(playMove(empty(), R, '3' as unknown as number), null, 'a numeric string is not a column');
});

test('no move is accepted after the game is over', () => {
  const board = empty();
  for (const r of [5, 4, 3, 2]) board[r * COLS] = R; // red already has four in column 0
  assert.equal(playMove(board, Y, 1), null);
});

test('a corrupt stored board is refused instead of crashing', () => {
  assert.equal(playMove([R, Y], R, 0), null);
  assert.equal(playMove(empty(), 'blue' as unknown as Disc, 0), null);
});

test('does not mutate the stored board it is given, and survives a JSON round trip between moves', () => {
  const stored = empty();
  const copy = stored.slice();
  playMove(stored, R, 4);
  assert.deepEqual(stored, copy);

  let board = empty();
  let turn: Disc = R;
  for (const column of [0, 1, 0, 1, 0, 1, 0]) {
    const out = must(playMove(board, turn, column));
    const saved = JSON.parse(JSON.stringify(out));
    board = saved.board;
    turn = saved.currentPlayer;
    if (column === 0 && saved.winner) assert.equal(saved.winner, R);
  }
  assert.equal(JSON.parse(JSON.stringify(board)).filter((c: Cell) => c).length, 7);
});

test('plays exactly like the original engine on 1,000 random games, including junk and full-column input', () => {
  for (let seed = 1; seed <= 1000; seed++) {
    const rand = mulberry32(seed);
    const original = new OriginalEngine();
    let board = empty();
    let turn: Disc = R;
    let guard = 0;
    for (;;) {
      const done = original.checkWinner();
      if (done.winner || done.isDraw) break;
      assert.ok(++guard < 400, `seed ${seed} did not finish`);

      const column = rand() < 0.12 ? [-1, 7, 8, 1.5, NaN][Math.floor(rand() * 5)]! : Math.floor(rand() * COLS);
      const oldPosition = original.dropPiece(column);
      const out = playMove(board, turn, column);

      assert.equal(out !== null, oldPosition !== -1, `seed ${seed} column ${column}`);
      if (!out) continue;
      assert.equal(out.position, oldPosition);
      board = out.board;
      turn = out.currentPlayer;
      const expected = original.checkWinner();
      assert.deepEqual(board, original.getBoard());
      assert.equal(turn, original.getCurrentPlayer());
      assert.deepEqual(
        { winner: out.winner, winningCells: out.winningCells, isDraw: out.isDraw },
        { winner: expected.winner, winningCells: expected.winningCells, isDraw: expected.isDraw },
      );
    }
  }
});

test("the package's shared vectors (standard 6x7, win 4) give the same answers through the server's move step", () => {
  const file = JSON.parse(readFileSync(new URL('../packages/connect4/vectors/connect4.json', import.meta.url), 'utf8')) as {
    vectors: Array<{ name: string; state: any; move: { column: unknown }; expect: any }>;
  };
  const standard = file.vectors.filter((v) => v.state.rows === ROWS && v.state.cols === COLS && v.state.winLength === 4);
  assert.ok(standard.length > 100, 'expected many standard-size vectors');

  for (const v of standard) {
    const out = playMove(v.state.board, v.state.turn, v.move?.column as number);
    if (!v.expect.ok) {
      assert.equal(out, null, v.name);
      continue;
    }
    if (!out) throw new Error(v.name);
    assert.deepEqual(out.board, v.expect.state.board, v.name);
    assert.equal(out.currentPlayer, v.expect.state.turn, v.name);
    assert.equal(out.position, v.expect.landing.index, v.name);
    const s = v.expect.status;
    assert.deepEqual(
      { winner: out.winner, winningCells: out.winningCells, isDraw: out.isDraw },
      { winner: s.over ? s.winner : null, winningCells: s.over ? s.winningCells : null, isDraw: s.over && s.reason === 'draw' },
      v.name,
    );
  }
});
