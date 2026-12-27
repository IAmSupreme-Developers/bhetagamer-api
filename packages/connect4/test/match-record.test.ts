import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Connect4Engine } from '../reference/Connect4Engine';
import { applyMove, buildMatchRecord, initialState, legalColumns, RULES_VERSION, status } from '../src/index';
import type { C4State } from '../src/index';
import { deepFreeze, mulberry32 } from './helpers';

const R = 'red' as const;
const Y = 'yellow' as const;

test('a won game: the columns are kept as given and the snapshot is the final state', () => {
  // red stacks column 0 four high while yellow plays column 1
  const moves = [0, 1, 0, 1, 0, 1, 0];
  const out = buildMatchRecord(moves);
  assert.ok(out.ok);
  assert.deepEqual(out.record.moves, moves);
  assert.equal(out.record.rulesVersion, RULES_VERSION);
  const s = out.record.snapshot;
  assert.deepEqual([s.rows, s.cols, s.winLength, s.turn], [6, 7, 4, Y]);
  assert.deepEqual([s.board[35], s.board[28], s.board[21], s.board[14]], [R, R, R, R]);
  assert.deepEqual(status(s), { over: true, winner: R, reason: 'line', winningCells: [14, 21, 28, 35] });
});

test('no moves is a fresh game', () => {
  const out = buildMatchRecord([]);
  assert.ok(out.ok);
  assert.deepEqual(out.record, { moves: [], snapshot: initialState(), rulesVersion: RULES_VERSION });
});

test('a board variant is replayed on that board, and its settings travel inside the snapshot', () => {
  const config = { rows: 1, cols: 3, winLength: 3 };
  const out = buildMatchRecord([0, 1, 2], config); // R Y R: a full row with no line of three
  assert.ok(out.ok);
  assert.deepEqual([out.record.snapshot.rows, out.record.snapshot.cols, out.record.snapshot.winLength], [1, 3, 3]);
  assert.deepEqual(status(out.record.snapshot), { over: true, winner: null, reason: 'draw', winningCells: null });
  assert.throws(() => buildMatchRecord([0], { rows: 0 }), RangeError);
});

test('an illegal move gives no record and says which move: bad column, full column, move after the end', () => {
  assert.deepEqual(buildMatchRecord([7]), { ok: false, reason: 'bad_column', at: 0 });
  assert.deepEqual(buildMatchRecord([3, -1]), { ok: false, reason: 'bad_column', at: 1 });
  assert.deepEqual(buildMatchRecord([3, 1.5]), { ok: false, reason: 'bad_column', at: 1 });
  assert.deepEqual(buildMatchRecord([0, 0, 0, 0, 0, 0, 0]), { ok: false, reason: 'column_full', at: 6 });
  assert.deepEqual(buildMatchRecord([0, 1, 0, 1, 0, 1, 0, 3]), { ok: false, reason: 'game_over', at: 7 });
});

test('the input list is not kept by reference, is not changed, and the record survives JSON', () => {
  const moves = deepFreeze([3, 3, 4]);
  const out = buildMatchRecord(moves);
  assert.ok(out.ok);
  assert.notEqual(out.record.moves, moves);
  assert.deepEqual(JSON.parse(JSON.stringify(out.record)), out.record);
  assert.deepEqual(moves, [3, 3, 4]);
});

/**
 * 400 random games, each played to the end on the package AND on the original engine (reference/Connect4Engine.ts). The
 * record built from the moves must agree with both: the same final board, the same winner, and replaying the recorded moves
 * must give the snapshot back (the guarantee a tenant relies on).
 */
test('400 random games: the record equals the original engine\'s final board, and replaying it gives the snapshot back', () => {
  let wins = 0;
  let draws = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const rand = mulberry32(seed);
    const ref = new Connect4Engine();
    let state: C4State = initialState();
    const moves: number[] = [];
    while (!status(state).over) {
      const legal = legalColumns(state);
      const column = legal[Math.floor(rand() * legal.length)]!;
      assert.notEqual(ref.dropPiece(column), -1, `seed ${seed}: original refused a legal column`);
      const r = applyMove(state, { column });
      assert.ok(r.ok);
      if (!r.ok) return;
      state = r.state;
      moves.push(column);
    }
    const out = buildMatchRecord(moves);
    assert.ok(out.ok, `seed ${seed}: a legally played game must give a record`);
    if (!out.ok) return;
    assert.deepEqual(out.record.snapshot, state, `seed ${seed}: snapshot is the final state`);
    assert.deepEqual(out.record.snapshot.board, ref.getBoard(), `seed ${seed}: same board as the original engine`);
    const end = status(out.record.snapshot);
    const refEnd = ref.checkWinner();
    assert.equal(end.over && end.winner, refEnd.winner ?? (refEnd.isDraw ? null : false), `seed ${seed}: same result`);
    if (end.over && end.winner) wins++; else draws++;

    let replay = initialState();
    for (const column of out.record.moves) {
      const step = applyMove(replay, { column });
      assert.ok(step.ok);
      if (step.ok) replay = step.state;
    }
    assert.deepEqual(replay, out.record.snapshot, `seed ${seed}: replay gives the snapshot`);
  }
  assert.ok(wins > 100, `expected plenty of wins, saw ${wins}`);
  assert.equal(wins + draws, 400);
});
