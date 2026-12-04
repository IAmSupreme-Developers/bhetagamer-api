import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMove, initialState, legalMoves, status, isTttState, WINNING_LINES, RULES_VERSION, TicTacToe,
} from '../src/index';
import type { Cell, TttState } from '../src/index';

const X = 'X' as const;
const O = 'O' as const;
const _ = null;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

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

test('initial state: empty board, X to move, nothing over, nine legal moves', () => {
  const s = initialState();
  assert.equal(s.board.length, 9);
  assert.ok(s.board.every((c) => c === null));
  assert.equal(s.turn, 'X');
  assert.deepEqual(status(s), { over: false });
  assert.deepEqual(legalMoves(s).map((m) => m.cell), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

test('turns alternate X then O', () => {
  let s = initialState();
  const r1 = applyMove(s, { cell: 4 });
  assert.ok(r1.ok);
  if (!r1.ok) return;
  assert.equal(r1.state.board[4], 'X');
  assert.equal(r1.state.turn, 'O');
  assert.deepEqual(r1.events, [{ type: 'placed', mark: 'X', cell: 4 }]);
  s = r1.state;
  const r2 = applyMove(s, { cell: 0 });
  assert.ok(r2.ok);
  if (!r2.ok) return;
  assert.equal(r2.state.board[0], 'O');
  assert.equal(r2.state.turn, 'X');
});

test('applyMove never mutates its input (even a deeply frozen one)', () => {
  const s = deepFreeze(initialState());
  const r = applyMove(s, { cell: 2 });
  assert.ok(r.ok);
  assert.equal(s.board[2], null);
  assert.equal(s.turn, 'X');
});

test('every winning line wins for both marks, and reports that line', () => {
  assert.equal(WINNING_LINES.length, 8);
  for (const mark of [X, O] as const) {
    for (const line of WINNING_LINES) {
      const board: Cell[] = new Array(9).fill(null);
      for (const i of line) board[i] = mark;
      const s = status({ board, turn: mark === X ? O : X });
      assert.deepEqual(s, { over: true, winner: mark, reason: 'line', winningLine: [...line] });
    }
  }
});

test('the winning move ends the game and no further move is accepted', () => {
  const s: TttState = { board: [X, X, _, O, O, _, _, _, _], turn: X };
  const win = applyMove(s, { cell: 2 });
  assert.ok(win.ok);
  if (!win.ok) return;
  assert.deepEqual(status(win.state), { over: true, winner: 'X', reason: 'line', winningLine: [0, 1, 2] });
  assert.deepEqual(legalMoves(win.state), []);
  assert.deepEqual(applyMove(win.state, { cell: 5 }), { ok: false, reason: 'game_over' });
});

test('a full board with no line is a draw', () => {
  const s: TttState = { board: [X, O, X, X, O, O, O, X, _], turn: X };
  const r = applyMove(s, { cell: 8 });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(status(r.state), { over: true, winner: null, reason: 'draw', winningLine: null });
  assert.deepEqual(applyMove(r.state, { cell: 0 }), { ok: false, reason: 'game_over' });
});

test('a win on the ninth move is a win, not a draw', () => {
  const s: TttState = { board: [X, O, X, O, X, O, O, X, _], turn: X };
  const r = applyMove(s, { cell: 8 });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(status(r.state), { over: true, winner: 'X', reason: 'line', winningLine: [0, 4, 8] });
});

test('rejects occupied cells and bad input without changing anything', () => {
  const s: TttState = { board: [X, _, _, _, _, _, _, _, _], turn: O };
  assert.deepEqual(applyMove(s, { cell: 0 }), { ok: false, reason: 'occupied' });
  for (const bad of [-1, 9, 100, 1.5, NaN, Infinity, '3', null, undefined, {}, [], true]) {
    assert.deepEqual(applyMove(s, { cell: bad as number }), { ok: false, reason: 'bad_cell' }, String(bad));
  }
  for (const bad of [undefined, null, 4, 'x']) {
    assert.deepEqual(applyMove(s, bad as never), { ok: false, reason: 'bad_cell' }, String(bad));
  }
  assert.deepEqual(s.board, [X, _, _, _, _, _, _, _, _]);
});

test('state survives a JSON round trip unchanged', () => {
  const rand = mulberry32(7);
  let s = initialState();
  while (!status(s).over) {
    const moves = legalMoves(s);
    const r = applyMove(s, moves[Math.floor(rand() * moves.length)]!);
    assert.ok(r.ok);
    if (!r.ok) return;
    s = r.state;
    assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  }
});

test('isTttState accepts real states and rejects junk', () => {
  assert.ok(isTttState(initialState()));
  for (const junk of [null, undefined, 1, 'x', {}, { board: [], turn: 'X' }, { board: new Array(9).fill(null), turn: 'Z' },
    { board: new Array(9).fill('Q'), turn: 'X' }, { board: new Array(8).fill(null), turn: 'X' }]) {
    assert.equal(isTttState(junk), false);
  }
});

test('500 seeded random games always end legally in 5 to 9 moves, and replay identically', () => {
  function play(seed: number): { final: TttState; moves: number } {
    const rand = mulberry32(seed);
    let s = initialState();
    let n = 0;
    while (!status(s).over) {
      const moves = legalMoves(s);
      assert.ok(moves.length > 0 && moves.length <= 9);
      const r = applyMove(s, moves[Math.floor(rand() * moves.length)]!);
      assert.ok(r.ok);
      if (!r.ok) throw new Error('unreachable');
      s = r.state;
      n++;
      assert.ok(n <= 9);
    }
    return { final: s, moves: n };
  }
  for (let seed = 1; seed <= 500; seed++) {
    const a = play(seed);
    const b = play(seed);
    assert.deepEqual(a, b);
    assert.ok(a.moves >= 5 && a.moves <= 9, `game ${seed} took ${a.moves}`);
  }
});

test('RULES_VERSION equals the package.json version', async () => {
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(RULES_VERSION, pkg.version);
});

test('class wrapper mirrors the pure functions', () => {
  const g = new TicTacToe();
  assert.equal(g.turn(), 'X');
  assert.equal(g.moves().length, 9);
  assert.deepEqual(g.move(0), { ok: true, state: { board: [X, _, _, _, _, _, _, _, _], turn: 'O' }, events: [{ type: 'placed', mark: 'X', cell: 0 }] });
  assert.deepEqual(g.move({ cell: 0 }), { ok: false, reason: 'occupied' });
  assert.equal(g.turn(), 'O');
  g.move(3); g.move(1); g.move(4); g.move(2);
  assert.ok(g.isGameOver());
  assert.deepEqual(g.status(), { over: true, winner: 'X', reason: 'line', winningLine: [0, 1, 2] });
  const saved = g.state();
  const copy = new TicTacToe(saved);
  assert.deepEqual(copy.state(), saved);
  saved.board[8] = 'O';
  assert.equal(g.board()[8], null, 'state() returns a copy');
  g.reset();
  assert.equal(g.isGameOver(), false);
  assert.throws(() => new TicTacToe({ board: [], turn: 'X' } as never), TypeError);
});

test('README lists every rule line from RULES, so docs cannot drift from code', async () => {
  const { readFileSync } = await import('node:fs');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const { RULES } = await import('../src/index');
  for (const line of RULES.description) assert.ok(readme.includes(line), `README is missing: ${line}`);
});
