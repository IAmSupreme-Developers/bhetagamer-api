import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyMove, drop, initialState, isC4State, landingRow, legalColumns, legalMoves, status,
  cellIndex, cellRowCol, mirrorColumn, mirrorIndex, otherDisc, Connect4,
  RULES, RULES_VERSION, DEFAULT_ROWS, DEFAULT_COLS, DEFAULT_WIN_LENGTH,
} from '../src/index';
import type { C4State } from '../src/index';
import { deepFreeze, fromRows, mulberry32, swapColors } from './helpers';

function must(result: ReturnType<typeof applyMove>): C4State {
  assert.ok(result.ok, 'expected the move to be accepted');
  if (!result.ok) throw new Error('unreachable');
  return result.state;
}

function playColumns(columns: number[], state = initialState()): C4State {
  let s = state;
  for (const column of columns) s = must(applyMove(s, { column }));
  return s;
}

test('initial state: standard 6 x 7 board, win length 4, red to move, seven legal columns', () => {
  const s = initialState();
  assert.equal(s.rows, DEFAULT_ROWS);
  assert.equal(s.cols, DEFAULT_COLS);
  assert.equal(s.winLength, DEFAULT_WIN_LENGTH);
  assert.equal(s.board.length, 42);
  assert.ok(s.board.every((c) => c === null));
  assert.equal(s.turn, 'red');
  assert.deepEqual(status(s), { over: false });
  assert.deepEqual(legalColumns(s), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(legalMoves(s).map((m) => m.column), [0, 1, 2, 3, 4, 5, 6]);
});

test('board settings: variants are built, anything else throws a RangeError', () => {
  assert.deepEqual(initialState({ rows: 5, cols: 5 }), { rows: 5, cols: 5, winLength: 4, board: new Array(25).fill(null), turn: 'red' });
  assert.equal(initialState({ rows: 4, cols: 4, winLength: 3 }).winLength, 3);
  assert.equal(initialState({ cols: 9 }).cols, 9);
  assert.equal(initialState({ rows: undefined, cols: null as never }).cols, 7, 'undefined or null means the standard value');
  assert.equal(initialState({ rows: 1, cols: 4 }).board.length, 4);
  assert.equal(initialState({ rows: 20, cols: 20, winLength: 20 }).board.length, 400);
  const bad: Array<Record<string, unknown>> = [
    { rows: 0 }, { rows: 21 }, { rows: 1.5 }, { rows: '6' }, { rows: Number.NaN }, { rows: Infinity },
    { cols: 0 }, { cols: 21 }, { cols: -1 },
    { winLength: 1 }, { winLength: 0 }, { winLength: 'x' }, { winLength: 2.5 },
    { rows: 3, cols: 3, winLength: 4 }, { rows: 1, cols: 3, winLength: 4 },
  ];
  for (const config of bad) {
    assert.throws(() => initialState(config as never), RangeError, JSON.stringify(config));
  }
});

test('a disc falls to the lowest empty cell and the event says where it landed', () => {
  const first = applyMove(initialState(), { column: 3 });
  assert.ok(first.ok);
  if (!first.ok) return;
  assert.equal(first.state.board[38], 'red');
  assert.equal(first.state.turn, 'yellow');
  assert.deepEqual(first.events, [{ type: 'dropped', disc: 'red', column: 3, row: 5, index: 38 }]);
  const second = applyMove(first.state, { column: 3 });
  assert.ok(second.ok);
  if (!second.ok) return;
  assert.equal(second.state.board[31], 'yellow');
  assert.deepEqual(second.events, [{ type: 'dropped', disc: 'yellow', column: 3, row: 4, index: 31 }]);
});

test('turns alternate red then yellow', () => {
  let s = initialState();
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) { seen.push(s.turn); s = must(applyMove(s, { column: i })); }
  assert.deepEqual(seen, ['red', 'yellow', 'red', 'yellow', 'red', 'yellow']);
  assert.equal(otherDisc('red'), 'yellow');
  assert.equal(otherDisc('yellow'), 'red');
});

test('applyMove never mutates its input (even a deeply frozen one)', () => {
  const s = deepFreeze(initialState());
  const r = applyMove(s, { column: 2 });
  assert.ok(r.ok);
  assert.equal(s.board[37], null);
  assert.equal(s.turn, 'red');
  assert.ok(drop(s, 2).ok);
});

const HORIZONTAL = ['.......', '.......', '.......', '.......', '.......', 'RRR....'];
const VERTICAL = ['.......', '.......', 'R......', 'R......', 'R......', 'YYY....'];
const DOWN_RIGHT = ['.......', '.......', 'R......', 'YR.....', 'YYR....', 'YYY....'];
const DOWN_LEFT = ['.......', '.......', '...R...', '..RY...', '.RYY...', '.YYY...'];

test('a win in each of the four directions, for both discs, with the exact cells', () => {
  const cases: Array<{ name: string; rows: string[]; column: number; cells: number[] }> = [
    { name: 'horizontal', rows: HORIZONTAL, column: 3, cells: [35, 36, 37, 38] },
    { name: 'vertical', rows: VERTICAL, column: 0, cells: [7, 14, 21, 28] },
    { name: 'down-right diagonal', rows: DOWN_RIGHT, column: 3, cells: [14, 22, 30, 38] },
    { name: 'down-left diagonal', rows: DOWN_LEFT, column: 0, cells: [17, 23, 29, 35] },
  ];
  for (const c of cases) {
    for (const disc of ['red', 'yellow'] as const) {
      const rows = disc === 'red' ? c.rows : swapColors(c.rows);
      const before = fromRows(rows, disc);
      assert.deepEqual(status(before), { over: false }, `${c.name}: the position must not already be won`);
      const after = must(applyMove(before, { column: c.column }));
      assert.deepEqual(status(after), { over: true, winner: disc, reason: 'line', winningCells: c.cells }, `${disc} ${c.name}`);
    }
  }
});

test('no win with only three in a row', () => {
  assert.deepEqual(status(fromRows(HORIZONTAL, 'red')), { over: false });
  assert.deepEqual(status(fromRows(VERTICAL, 'red')), { over: false });
});

test('the game ends on the winning move: no more moves, no legal columns', () => {
  const won = must(applyMove(fromRows(HORIZONTAL, 'red'), { column: 3 }));
  assert.deepEqual(applyMove(won, { column: 5 }), { ok: false, reason: 'game_over' });
  assert.deepEqual(legalColumns(won), []);
  assert.deepEqual(legalMoves(won), []);
});

test('a full board with no line is a draw (3 x 3, win length 3)', () => {
  const before = fromRows(['.RY', 'YRR', 'RYY'], 'red', 3);
  assert.deepEqual(status(before), { over: false });
  const after = must(applyMove(before, { column: 0 }));
  assert.deepEqual(status(after), { over: true, winner: null, reason: 'draw', winningCells: null });
  assert.deepEqual(applyMove(after, { column: 0 }), { ok: false, reason: 'game_over' });
});

test('a win on the very last disc is a win, not a draw, and the row is reported before the column', () => {
  const before = fromRows(['.RR', 'RYY', 'RYY'], 'red', 3);
  assert.deepEqual(status(before), { over: false });
  const after = must(applyMove(before, { column: 0 }));
  // Red now has the top row (0,1,2) and the left column (0,3,6): rows are scanned first.
  assert.deepEqual(status(after), { over: true, winner: 'red', reason: 'line', winningCells: [0, 1, 2] });
});

test('a line longer than the win length reports the first four cells found', () => {
  const s = fromRows(['.......', '.......', '.......', '.......', '.......', 'RRRRR..'], 'yellow');
  assert.deepEqual(status(s), { over: true, winner: 'red', reason: 'line', winningCells: [35, 36, 37, 38] });
});

test('two lines at once: the horizontal one is reported', () => {
  const s = fromRows(['.......', '.......', '...R...', '...R...', '...R...', 'RRRR...'], 'yellow');
  assert.deepEqual(status(s), { over: true, winner: 'red', reason: 'line', winningCells: [35, 36, 37, 38] });
});

test('win length 3 on a 4 x 4 board, and win length 5 needs five', () => {
  const three = fromRows(['....', '....', '....', 'RR..'], 'red', 3);
  const won = must(applyMove(three, { column: 2 }));
  assert.deepEqual(status(won), { over: true, winner: 'red', reason: 'line', winningCells: [12, 13, 14] });

  const four = fromRows(['.......', '.......', '.......', '.......', '.......', 'RRRR...'], 'yellow', 5);
  assert.deepEqual(status(four), { over: false });
  const five = fromRows(['.......', '.......', '.......', '.......', '.......', 'RRRRR..'], 'yellow', 5);
  assert.deepEqual(status(five), { over: true, winner: 'red', reason: 'line', winningCells: [35, 36, 37, 38, 39] });
});

test('a board shorter than the win length can only be won sideways', () => {
  const s = initialState({ rows: 3, cols: 7, winLength: 4 });
  const stacked = playColumns([0, 1, 0, 1, 0], s);
  assert.deepEqual(status(stacked), { over: false }, 'three stacked discs are not a line of four');
  const side = playColumns([0, 0, 1, 1, 2, 2, 3], s);
  assert.equal((status(side) as { winner: string }).winner, 'red');
});

test('a full column cannot be chosen and nothing changes', () => {
  const s = playColumns([0, 0, 0, 0, 0, 0]);
  assert.deepEqual(applyMove(s, { column: 0 }), { ok: false, reason: 'column_full' });
  assert.deepEqual(legalColumns(s), [1, 2, 3, 4, 5, 6]);
  assert.equal(s.turn, 'red');
});

test('bad input is rejected with bad_column and changes nothing', () => {
  const s = initialState();
  const before = JSON.stringify(s);
  for (const bad of [-1, 7, 100, 1.5, Number.NaN, Infinity, -Infinity, '3', null, undefined, {}, [], true]) {
    assert.deepEqual(applyMove(s, { column: bad as number }), { ok: false, reason: 'bad_column' }, String(bad));
  }
  for (const bad of [undefined, null, 3, 'x', [], true]) {
    assert.deepEqual(applyMove(s, bad as never), { ok: false, reason: 'bad_column' }, String(bad));
  }
  assert.equal(JSON.stringify(s), before);
});

test('landingRow: empty column, stacked column, full column and invalid columns', () => {
  const s = initialState();
  assert.equal(landingRow(s, 4), 5);
  const two = playColumns([4, 4]);
  assert.equal(landingRow(two, 4), 3);
  const full = playColumns([0, 0, 0, 0, 0, 0]);
  assert.equal(landingRow(full, 0), -1);
  for (const bad of [-1, 7, 2.5, Number.NaN, '1' as never]) assert.equal(landingRow(s, bad as number), -1);
});

test('geometry helpers: index and row/col round-trip, mirroring is its own inverse', () => {
  for (const [rows, cols] of [[6, 7], [5, 5], [3, 9], [1, 4]] as const) {
    for (let index = 0; index < rows * cols; index++) {
      const { row, col } = cellRowCol(index, cols);
      assert.equal(cellIndex(row, col, cols), index);
      assert.equal(mirrorIndex(mirrorIndex(index, cols), cols), index);
      assert.equal(cellRowCol(mirrorIndex(index, cols), cols).row, row);
    }
    for (let c = 0; c < cols; c++) {
      assert.equal(mirrorColumn(mirrorColumn(c, cols), cols), c);
      assert.ok(mirrorColumn(c, cols) >= 0 && mirrorColumn(c, cols) < cols);
    }
  }
  assert.equal(mirrorColumn(0, 7), 6);
});

test('isC4State accepts real states and rejects junk', () => {
  assert.ok(isC4State(initialState()));
  assert.ok(isC4State(initialState({ rows: 5, cols: 4, winLength: 3 })));
  const good = initialState();
  for (const junk of [
    null, undefined, 1, 'x', {}, [],
    { ...good, turn: 'blue' }, { ...good, board: good.board.slice(1) }, { ...good, board: good.board.map(() => 'Q') },
    { ...good, rows: 0 }, { ...good, cols: 21 }, { ...good, winLength: 1 }, { ...good, winLength: 8 }, { ...good, rows: '6' },
    { rows: 6, cols: 7, board: good.board, turn: 'red' },
  ]) {
    assert.equal(isC4State(junk), false, JSON.stringify(junk));
  }
});

test('state survives a JSON round trip unchanged', () => {
  const rand = mulberry32(11);
  let s = initialState();
  while (!status(s).over) {
    const moves = legalMoves(s);
    s = must(applyMove(s, moves[Math.floor(rand() * moves.length)]!));
    assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  }
});

const SIZES: Array<[number, number, number]> = [[6, 7, 4], [5, 5, 4], [4, 4, 3], [8, 9, 4], [3, 7, 4], [7, 6, 5], [6, 7, 3]];

test('seeded random games on many board sizes always end legally and replay identically', () => {
  function play(seed: number, rows: number, cols: number, winLength: number) {
    const rand = mulberry32(seed);
    let s = initialState({ rows, cols, winLength });
    let n = 0;
    while (!status(s).over) {
      const moves = legalMoves(s);
      assert.ok(moves.length > 0 && moves.length <= cols);
      const result = applyMove(s, moves[Math.floor(rand() * moves.length)]!);
      assert.ok(result.ok);
      if (!result.ok) throw new Error('unreachable');
      s = result.state;
      n++;
      assert.ok(n <= rows * cols);
      const red = s.board.filter((c) => c === 'red').length;
      const yellow = s.board.filter((c) => c === 'yellow').length;
      assert.ok(red - yellow === 0 || red - yellow === 1, 'red and yellow counts stay within one');
      assert.equal(red + yellow, n);
      for (let col = 0; col < cols; col++) { // gravity: no floating discs
        let seenEmpty = false;
        for (let row = rows - 1; row >= 0; row--) {
          const cell = s.board[row * cols + col];
          if (cell === null) seenEmpty = true;
          else assert.equal(seenEmpty, false, 'a disc floats above an empty cell');
        }
      }
    }
    return { final: s, moves: n };
  }
  for (const [rows, cols, winLength] of SIZES) {
    for (let seed = 1; seed <= 70; seed++) {
      const a = play(seed, rows, cols, winLength);
      const b = play(seed, rows, cols, winLength);
      assert.deepEqual(a, b);
      const end = status(a.final);
      assert.ok(end.over);
      if (end.over && end.reason === 'line') {
        assert.equal(end.winningCells!.length, winLength);
        for (const cell of end.winningCells!) assert.equal(a.final.board[cell], end.winner);
      } else if (end.over) {
        assert.equal(a.moves, rows * cols);
      }
    }
  }
});

test('RULES_VERSION equals the package.json version', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(RULES_VERSION, pkg.version);
});

test('class wrapper mirrors the pure functions', () => {
  const g = new Connect4();
  assert.equal(g.turn(), 'red');
  assert.equal(g.rows(), 6);
  assert.equal(g.cols(), 7);
  assert.equal(g.winLength(), 4);
  assert.deepEqual(g.columns(), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(g.moves().length, 7);
  const first = g.move(3);
  assert.ok(first.ok);
  assert.equal(g.move({ column: 3 }).ok, true);
  assert.equal(g.turn(), 'red');
  assert.deepEqual(g.move(9), { ok: false, reason: 'bad_column' });
  const saved = g.state();
  const copy = new Connect4(saved);
  assert.deepEqual(copy.state(), saved);
  saved.board[0] = 'red';
  assert.equal(g.board()[0], null, 'state() returns a copy');
  g.reset();
  assert.equal(g.isGameOver(), false);
  assert.equal(g.board().every((c) => c === null), true);
  assert.deepEqual(new Connect4({ rows: 5, cols: 5, winLength: 3 }).state().winLength, 3);
  const small = new Connect4({ rows: 4, cols: 4, winLength: 3 });
  small.move(0); small.move(1); small.move(0); small.move(1);
  assert.equal(small.move(0).ok, true);
  assert.deepEqual(small.status(), { over: true, winner: 'red', reason: 'line', winningCells: [4, 8, 12] });
  small.reset();
  assert.equal(small.rows(), 4);
  assert.throws(() => new Connect4({ board: [], turn: 'red' } as never), TypeError);
  assert.throws(() => new Connect4({ rows: 0 }), RangeError);
  assert.throws(() => g.load({ board: [] } as never), TypeError);
});

test('README lists every rule line from RULES, so docs cannot drift from code', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const line of RULES.description) assert.ok(readme.includes(line), `README is missing: ${line}`);
});
