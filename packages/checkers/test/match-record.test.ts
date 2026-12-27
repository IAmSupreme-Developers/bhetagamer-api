import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CheckersEngine } from '../reference/CheckersEngine';
import { applyMove, buildMatchRecord, initialState, legalMoves, RULES_VERSION, status, toLegacyMove } from '../src/index';
import type { CkMove, CkState } from '../src/index';
import { deepFreeze, mulberry32 } from './helpers';

/** The first legal move at every ply, for `plies` plies: a short deterministic game. */
function firstMoves(plies: number): { moves: CkMove[]; end: CkState } {
  let state = initialState();
  const moves: CkMove[] = [];
  for (let i = 0; i < plies && !status(state).over; i++) {
    const m = legalMoves(state)[0]!;
    const r = applyMove(state, m);
    assert.ok(r.ok);
    if (!r.ok) throw new Error('unreachable');
    moves.push(m);
    state = r.state;
  }
  return { moves, end: state };
}

test('no moves is a fresh game', () => {
  const out = buildMatchRecord([]);
  assert.ok(out.ok);
  assert.deepEqual(out.record, { moves: [], snapshot: initialState(), rulesVersion: RULES_VERSION });
});

test('a short game in the package\'s own move shape: the moves are kept and the snapshot is the final state', () => {
  const { moves, end } = firstMoves(8);
  const out = buildMatchRecord(moves);
  assert.ok(out.ok);
  assert.deepEqual(out.record.moves, moves);
  assert.deepEqual(out.record.snapshot, end);
  assert.equal(out.record.rulesVersion, RULES_VERSION);
});

test('the same game in the old { from, to, captures? } shape gives the same record', () => {
  const { moves } = firstMoves(10);
  const own = buildMatchRecord(moves);
  const old = buildMatchRecord(moves.map(toLegacyMove));
  assert.ok(own.ok && old.ok);
  assert.deepEqual(old, own);
});

test('shapes may be mixed within one game', () => {
  const { moves, end } = firstMoves(6);
  const mixed = moves.map((m, i) => (i % 2 ? toLegacyMove(m) : m));
  const out = buildMatchRecord(mixed);
  assert.ok(out.ok);
  assert.deepEqual(out.record.snapshot, end);
  assert.deepEqual(out.record.moves, moves);
});

test('an illegal turn gives no record and says which turn', () => {
  const { moves } = firstMoves(4);
  assert.deepEqual(buildMatchRecord([{ from: 0, to: 1 }]), { ok: false, reason: 'illegal_move', at: 0 });
  assert.deepEqual(buildMatchRecord([...moves, { from: 0, to: 1 }]), { ok: false, reason: 'illegal_move', at: 4 });
  assert.deepEqual(buildMatchRecord([...moves.slice(0, 2), moves[2]!, null as never]), { ok: false, reason: 'illegal_move', at: 3 });
  // a made-up capture list is not applied: a quiet move that claims a capture is refused
  const quiet = toLegacyMove(moves[0]!);
  assert.deepEqual(buildMatchRecord([{ ...quiet, captures: [20] }]), { ok: false, reason: 'illegal_move', at: 0 });
});

test('the input list is not kept by reference, is not changed, and the record survives JSON', () => {
  const { moves } = firstMoves(4);
  const frozen = deepFreeze(moves.map((m) => ({ from: m.from, path: m.path.slice(), captures: m.captures.slice() })));
  const out = buildMatchRecord(frozen);
  assert.ok(out.ok);
  assert.notEqual(out.record.moves[0], frozen[0]);
  assert.deepEqual(JSON.parse(JSON.stringify(out.record)), out.record);
});

/**
 * 300 random games to the end. The record built from the moves must agree with the package's own final state, replaying the
 * recorded moves must give the snapshot back, and (when no king loops back to its start, where the old engine differs on
 * purpose) the original engine, fed the same turns in the old shape, must end on the same board.
 */
test('300 random games: the record equals the final state, replays to it, and matches the original engine', () => {
  let ended = 0;
  let comparedWithOriginal = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const rand = mulberry32(seed);
    let state = initialState();
    const moves: CkMove[] = [];
    let loops = false;
    while (!status(state).over && moves.length < 600) {
      const legal = legalMoves(state);
      const m = legal[Math.floor(rand() * legal.length)]!;
      const r = applyMove(state, m);
      assert.ok(r.ok);
      if (!r.ok) return;
      if (m.path[m.path.length - 1] === m.from) loops = true;
      moves.push(m);
      state = r.state;
    }
    const out = buildMatchRecord(moves.map((m, i) => (i % 3 === 0 ? toLegacyMove(m) : m)));
    assert.ok(out.ok, `seed ${seed}: a legally played game must give a record`);
    if (!out.ok) return;
    assert.deepEqual(out.record.snapshot, state, `seed ${seed}: snapshot is the final state`);
    let replay = initialState();
    for (const m of out.record.moves) {
      const step = applyMove(replay, m);
      assert.ok(step.ok);
      if (step.ok) replay = step.state;
    }
    assert.deepEqual(replay, out.record.snapshot, `seed ${seed}: replay gives the snapshot`);

    if (status(state).over) {
      ended++;
      // one more turn after the end is refused with game_over, at the index just past the last
      const extra = buildMatchRecord([...moves, moves[0]!]);
      assert.deepEqual(extra, { ok: false, reason: 'game_over', at: moves.length }, `seed ${seed}`);
    }
    if (!loops) {
      const ref = new CheckersEngine();
      for (const m of moves) assert.equal(ref.makeMove(toLegacyMove(m)), true, `seed ${seed}: original refused a move`);
      assert.deepEqual(out.record.snapshot.board, ref.getBoard(), `seed ${seed}: same board as the original engine`);
      comparedWithOriginal++;
    }
  }
  assert.ok(ended > 250, `most games should end by the rules, saw ${ended}`);
  assert.ok(comparedWithOriginal > 250, `most games should be comparable with the original, saw ${comparedWithOriginal}`);
});
