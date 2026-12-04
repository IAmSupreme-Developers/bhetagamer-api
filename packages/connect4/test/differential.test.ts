/**
 * Proves the package behaves exactly like the engine the server ran before (reference/Connect4Engine.ts,
 * a verbatim copy). Two checks: (1) random games played move by move on both, including bad and
 * full-column input; (2) thousands of random boards, reachable or not, where status() must give the
 * same winner, winning cells and draw flag as the original checkWinner().
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Connect4Engine } from '../reference/Connect4Engine';
import { applyMove, initialState, legalColumns, status } from '../src/index';
import type { C4State, Cell } from '../src/index';
import { mulberry32 } from './helpers';

const GAMES = Number(process.env.C4_DIFF_GAMES ?? 1500);
const BOARDS = Number(process.env.C4_DIFF_BOARDS ?? 20000);

function expectedStatus(engine: Connect4Engine) {
  const r = engine.checkWinner();
  if (r.winner) return { over: true, winner: r.winner, reason: 'line', winningCells: r.winningCells };
  if (r.isDraw) return { over: true, winner: null, reason: 'draw', winningCells: null };
  return { over: false };
}

test(`${GAMES} random games match the original engine move for move`, () => {
  for (let seed = 1; seed <= GAMES; seed++) {
    const rand = mulberry32(seed);
    const ref = new Connect4Engine();
    let state: C4State = initialState();
    let guard = 0;
    while (!status(state).over && guard++ < 2000) {
      // Mostly legal columns, sometimes junk (full, negative, too big, fractional).
      const roll = rand();
      const column = roll < 0.8 ? Math.floor(rand() * 7) : [-1, 7, 1.5, 99, Number.NaN][Math.floor(rand() * 5)]!;
      const before = ref.dropPiece(column);
      const result = applyMove(state, { column });
      if (before === -1) {
        assert.equal(result.ok, false, `seed ${seed}: package accepted a move the original refused (column ${column})`);
        continue;
      }
      assert.ok(result.ok, `seed ${seed}: package refused a move the original accepted (column ${column})`);
      if (!result.ok) return;
      assert.equal(result.events[0]!.index, before, 'landing cell');
      state = result.state;
      assert.deepEqual(state.board, ref.getBoard());
      assert.equal(state.turn, ref.getCurrentPlayer());
      assert.deepEqual(status(state), expectedStatus(ref), `seed ${seed}: status`);
      const valid = ref.getValidColumns();
      if (!status(state).over) assert.deepEqual(legalColumns(state), valid);
    }
    assert.ok(status(state).over, `seed ${seed}: game did not finish`);
  }
});

test(`${BOARDS} random boards give the same status as the original checkWinner`, () => {
  const rand = mulberry32(99);
  for (let i = 0; i < BOARDS; i++) {
    const fill = rand() < 0.3 ? 0.35 : rand() < 0.5 ? 0.7 : 1;
    const board: Cell[] = [];
    for (let c = 0; c < 42; c++) board.push(rand() < fill ? (rand() < 0.5 ? 'red' : 'yellow') : null);
    const ref = new Connect4Engine();
    ref.loadState(board, 'red');
    const state: C4State = { rows: 6, cols: 7, winLength: 4, board, turn: 'red' };
    assert.deepEqual(status(state), expectedStatus(ref), `board ${i}`);
  }
});
