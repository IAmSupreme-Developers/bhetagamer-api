import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMove, buildMatchRecord, initialState, RULES_VERSION, status } from '../src/index';

const X = 'X' as const;
const O = 'O' as const;
const _ = null;

test('a won game: the moves are kept as given and the snapshot is the final state', () => {
  const out = buildMatchRecord([0, 3, 1, 4, 2]);
  assert.ok(out.ok);
  assert.deepEqual(out.record.moves, [0, 3, 1, 4, 2]);
  assert.deepEqual(out.record.snapshot, { board: [X, X, X, O, O, _, _, _, _], turn: O });
  assert.equal(out.record.rulesVersion, RULES_VERSION);
});

test('no moves is a fresh game', () => {
  const out = buildMatchRecord([]);
  assert.ok(out.ok);
  assert.deepEqual(out.record, { moves: [], snapshot: initialState(), rulesVersion: RULES_VERSION });
});

test('a drawn game of nine moves records every cell', () => {
  const moves = [0, 1, 2, 4, 3, 5, 7, 6, 8];
  const out = buildMatchRecord(moves);
  assert.ok(out.ok);
  assert.equal(out.record.moves.length, 9);
  assert.deepEqual(status(out.record.snapshot), { over: true, winner: null, reason: 'draw', winningLine: null });
});

test('replaying the recorded moves gives the snapshot back (the guarantee a tenant relies on)', () => {
  const out = buildMatchRecord([4, 0, 8, 2, 6]);
  assert.ok(out.ok);
  let state = initialState();
  for (const cell of out.record.moves) {
    const r = applyMove(state, { cell });
    assert.ok(r.ok);
    state = r.state;
  }
  assert.deepEqual(state, out.record.snapshot);
});

test('an illegal move gives no record and says which move: taken cell, bad cell, move after the end', () => {
  assert.deepEqual(buildMatchRecord([4, 4]), { ok: false, reason: 'occupied', at: 1 });
  assert.deepEqual(buildMatchRecord([4, 9]), { ok: false, reason: 'bad_cell', at: 1 });
  assert.deepEqual(buildMatchRecord([0, 3, 1, 4, 2, 5]), { ok: false, reason: 'game_over', at: 5 });
});

test('the input list is not kept by reference, and the record survives JSON', () => {
  const moves = [0, 3];
  const out = buildMatchRecord(moves);
  assert.ok(out.ok);
  moves.push(1);
  assert.deepEqual(out.record.moves, [0, 3]);
  assert.deepEqual(JSON.parse(JSON.stringify(out.record)), out.record);
});
