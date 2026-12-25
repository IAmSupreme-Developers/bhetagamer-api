import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyMove, initialState, legalMoves, status, isCkState, otherPlayer,
  cellIndex, cellRowCol, isDarkSquare, crowningRow, toView, fromView,
  toLegacyMove, findLegacyMove, LEGACY_REASON_TEXT, Checkers,
  RULES, RULES_VERSION, NO_PROGRESS_PLIES,
} from '../src/index';
import type { CkMove, CkState } from '../src/index';
import { deepFreeze, fromPicture, mulberry32 } from './helpers';

const label = (m: CkMove) => `${m.from}>${m.path.join('>')}${m.captures.length ? ` x${m.captures.join(',')}` : ''}`;

function must(result: ReturnType<typeof applyMove>): CkState {
  assert.ok(result.ok, 'expected the move to be accepted');
  if (!result.ok) throw new Error('unreachable');
  return result.state;
}

test('initial state: 12 men each on the dark squares, red at the bottom to move, clock 0', () => {
  const s = initialState();
  assert.equal(s.turn, 'red');
  assert.equal(s.halfmoveClock, 0);
  assert.equal(s.board.length, 64);
  const red: number[] = [];
  const black: number[] = [];
  s.board.forEach((c, i) => { if (c?.player === 'red') red.push(i); if (c?.player === 'black') black.push(i); });
  assert.equal(red.length, 12);
  assert.equal(black.length, 12);
  assert.ok(red.every((i) => cellRowCol(i).row >= 5 && isDarkSquare(i)));
  assert.ok(black.every((i) => cellRowCol(i).row <= 2 && isDarkSquare(i)));
  assert.ok(s.board.every((c) => c === null || c.type === 'man'));
  assert.deepEqual(status(s), { over: false });
});

test('opening: red has exactly seven moves, all quiet single steps', () => {
  const moves = legalMoves(initialState());
  assert.deepEqual(moves.map(label), ['40>33', '42>33', '42>35', '44>35', '44>37', '46>37', '46>39']);
  assert.ok(moves.every((m) => m.captures.length === 0 && m.path.length === 1));
  assert.deepEqual(legalMoves(initialState(), 42).map(label), ['42>33', '42>35']);
  assert.deepEqual(legalMoves(initialState(), 0), []);
  assert.deepEqual(legalMoves(initialState(), 41), [], 'an empty light square has no moves');
});

test('black also has seven opening moves after red moves', () => {
  const s = must(applyMove(initialState(), { from: 42, path: [35], captures: [] }));
  assert.equal(s.turn, 'black');
  assert.equal(legalMoves(s).length, 7);
});

test('a quiet move: the piece moves, the turn passes, a man move resets the clock', () => {
  const start = { ...initialState(), halfmoveClock: 5 };
  const r = applyMove(start, { from: 42, path: [35], captures: [] });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.state.board[42], null);
  assert.deepEqual(r.state.board[35], { player: 'red', type: 'man' });
  assert.equal(r.state.turn, 'black');
  assert.equal(r.state.halfmoveClock, 0);
  assert.deepEqual(r.events, [{ type: 'moved', player: 'red', from: 42, to: 35, path: [35] }]);
});

test('a missing captures list is the same as an empty one for a quiet move', () => {
  const r = applyMove(initialState(), { from: 40, path: [33] } as unknown as CkMove);
  assert.ok(r.ok);
});

test('men move forward only: red up the board, black down', () => {
  const red = fromPicture(['.b......', '........', '........', '........', '...r....', '........', '........', '........'], 'red');
  assert.deepEqual(legalMoves(red).map(label), ['35>26', '35>28']);
  const black = fromPicture(['.b......', '........', '........', '..b.....', '........', '........', '........', 'r.......'], 'black');
  assert.deepEqual(legalMoves(black, 26).map(label), ['26>33', '26>35']);
});

test('men do not capture backward', () => {
  // The red man at (4,3) has a black man behind it at (5,2) and an empty square beyond at (6,1).
  const s = fromPicture(['.b......', '........', '........', '........', '...r....', '..b.....', '........', '........'], 'red');
  assert.deepEqual(legalMoves(s).map(label), ['35>26', '35>28']);
});

test('a capture is blocked when the landing square is occupied', () => {
  const s = fromPicture(['........', '........', '........', '....b...', '...b....', '..r.....', '........', '........'], 'red');
  assert.ok(legalMoves(s, 42).every((m) => m.captures.length === 0));
});

test('capturing is mandatory: only the capture is legal, and pieces with quiet moves have none', () => {
  const s = fromPicture(['.b......', '........', '........', '........', '...b....', '..r.....', '........', 'r.......'], 'red');
  assert.deepEqual(legalMoves(s).map(label), ['42>28 x35']);
  assert.deepEqual(legalMoves(s, 56), [], 'the other red man has quiet moves but may not use them');
  assert.deepEqual(applyMove(s, { from: 56, path: [49], captures: [] }), { ok: false, reason: 'illegal_move' });
});

test('a single capture removes the jumped piece, resets the clock and reports it', () => {
  const s = { ...fromPicture(['.b......', '........', '........', '........', '...b....', '..r.....', '........', 'r.......'], 'red'), halfmoveClock: 9 };
  const r = applyMove(s, { from: 42, path: [28], captures: [35] });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.state.board[35], null);
  assert.equal(r.state.board[42], null);
  assert.deepEqual(r.state.board[28], { player: 'red', type: 'man' });
  assert.equal(r.state.halfmoveClock, 0);
  assert.deepEqual(r.events, [
    { type: 'moved', player: 'red', from: 42, to: 28, path: [28] },
    { type: 'captured', player: 'red', squares: [35] },
  ]);
});

test('double and triple jumps are one move each', () => {
  const double = fromPicture(['.b......', '........', '.....b..', '........', '...b....', '..r.....', '........', '........'], 'red');
  assert.deepEqual(legalMoves(double).map(label), ['42>28>14 x35,21']);
  const after = must(applyMove(double, { from: 42, path: [28, 14], captures: [35, 21] }));
  assert.deepEqual(after.board[14], { player: 'red', type: 'man' });
  assert.equal(after.board[35], null);
  assert.equal(after.board[21], null);
  assert.equal(after.turn, 'black');

  const triple = fromPicture(['........', '........', '.....b..', '........', '...b....', '........', '.b......', 'r.......'], 'red');
  const moves = legalMoves(triple);
  assert.deepEqual(moves.map(label), ['56>42>28>14 x49,35,21']);
  const done = must(applyMove(triple, moves[0]!));
  assert.deepEqual(done.board.filter((c) => c?.player === 'black').length, 0);
});

test('a chain must be played to the end: stopping partway is not a legal move', () => {
  const s = fromPicture(['.b......', '........', '.....b..', '........', '...b....', '..r.....', '........', '........'], 'red');
  assert.deepEqual(applyMove(s, { from: 42, path: [28], captures: [35] }), { ok: false, reason: 'illegal_move' });
});

test('two routes to the same square are two different moves', () => {
  const s = fromPicture(['.b......', '........', '........', '..b.b...', '........', '..b.b...', '...r....', '........'], 'red');
  const moves = legalMoves(s);
  assert.deepEqual(moves.map(label), ['51>33>19 x42,26', '51>37>19 x44,28']);
  assert.ok(moves.every((m) => m.path[m.path.length - 1] === 19));
  const viaLeft = must(applyMove(s, moves[0]!));
  assert.equal(viaLeft.board[44]?.player, 'black', 'the other route\'s pieces are untouched');
  assert.equal(viaLeft.board[42], null);
  assert.equal(viaLeft.board[26], null);
});

test('a man crowned by a capture becomes a king and the move ends there, even if a king could go on', () => {
  // The red man jumps (1,4) into row 0. As a king it could then capture backward over (1,2), but the move ends.
  const t = fromPicture(['........', '..b.b...', '.....r..', '........', '........', '........', '........', 'b.......'], 'red');
  assert.deepEqual(legalMoves(t).map(label), ['21>3 x12']);
  const r = applyMove(t, { from: 21, path: [3], captures: [12] });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.state.board[3], { player: 'red', type: 'king' });
  assert.equal(r.state.board[10]?.player, 'black', 'the man the new king could have jumped is still there');
  assert.equal(r.state.turn, 'black');
  assert.deepEqual(r.events.map((e) => e.type), ['moved', 'captured', 'promoted']);
});

test('a man reaching the far row with a quiet step is crowned; black crowns on row 7', () => {
  const red = fromPicture(['........', '..r.....', '........', '........', '........', '........', '.b......', '........'], 'red');
  const r = must(applyMove(red, { from: 10, path: [3], captures: [] }));
  assert.deepEqual(r.board[3], { player: 'red', type: 'king' });
  const black = fromPicture(['........', '........', '.r......', '........', '........', '........', '.....b..', '........'], 'black');
  const b = must(applyMove(black, { from: 53, path: [60], captures: [] }));
  assert.deepEqual(b.board[60], { player: 'black', type: 'king' });
  assert.equal(crowningRow('red'), 0);
  assert.equal(crowningRow('black'), 7);
});

test('a king moves one step in all four directions', () => {
  const s = fromPicture(['.b......', '........', '........', '........', '...R....', '........', '........', '........'], 'red');
  assert.deepEqual(legalMoves(s, 35).map(label).sort(), ['35>26', '35>28', '35>42', '35>44']);
});

test('a king captures in all four directions', () => {
  const s = fromPicture(['........', '........', '........', '..b.b...', '...R....', '..b.b...', '........', '.......b'].map((r, i) => (i === 7 ? '........' : r)), 'red');
  const moves = legalMoves(s);
  assert.deepEqual(moves.map(label).sort(), ['35>17 x26', '35>21 x28', '35>49 x42', '35>53 x44']);
});

test('a king can jump a whole circle and end on the square it started from', () => {
  // Four black men form a ring around the king at (4,3).
  const s = fromPicture(['........', '..b.b...', '........', '..b.b...', '...R....', '........', '........', '........'], 'red');
  const moves = legalMoves(s);
  assert.ok(moves.length >= 2);
  const loops = moves.filter((m) => m.path[m.path.length - 1] === m.from);
  assert.equal(loops.length, 2, 'once each way round');
  assert.ok(loops.every((m) => m.captures.length === 4 && m.path.length === 4));
  const done = must(applyMove(s, loops[0]!));
  assert.deepEqual(done.board[35], { player: 'red', type: 'king' }, 'the king is still on its square');
  assert.equal(done.board.filter((c) => c?.player === 'black').length, 0);
});

test('a captured piece cannot be jumped twice in one chain', () => {
  // A king could go around a square of pieces; no route may capture the same piece twice.
  const rand = mulberry32(3);
  for (let n = 0; n < 300; n++) {
    const board = new Array(64).fill(null) as CkState['board'];
    board[36] = { player: 'red', type: 'king' };
    for (let k = 0; k < 8; k++) {
      const sq = Math.floor(rand() * 64);
      if (isDarkSquare(sq) && board[sq] === null) board[sq] = { player: 'black', type: 'man' };
    }
    for (const m of legalMoves({ board, turn: 'red', halfmoveClock: 0 })) {
      assert.equal(new Set(m.captures).size, m.captures.length);
    }
  }
});

test('no legal moves: the side to move loses', () => {
  const blocked = fromPicture(['........', '........', '........', '........', '........', '..b.....', '.b......', 'r.......'], 'red');
  assert.deepEqual(legalMoves(blocked), []);
  assert.deepEqual(status(blocked), { over: true, winner: 'black', reason: 'no_moves' });
  assert.deepEqual(applyMove(blocked, { from: 56, path: [49], captures: [] }), { ok: false, reason: 'game_over' });
});

test('a side with no pieces loses (no_moves), and no_pieces covers a loaded position where only the mover has pieces', () => {
  const empty = fromPicture(['.b......', '........', '........', '........', '........', '........', '........', '........'], 'red');
  assert.deepEqual(status(empty), { over: true, winner: 'black', reason: 'no_moves' });
  const alone = fromPicture(['........', '........', '........', '........', '........', '........', '........', 'r.......'], 'red');
  assert.deepEqual(status(alone), { over: true, winner: 'red', reason: 'no_pieces' });
  assert.deepEqual(legalMoves(alone), []);
});

test('capturing the last piece ends the game for the side now to move', () => {
  const s = fromPicture(['........', '........', '........', '........', '...b....', '..r.....', '........', '........'], 'red');
  const after = must(applyMove(s, { from: 42, path: [28], captures: [35] }));
  assert.deepEqual(status(after), { over: true, winner: 'red', reason: 'no_moves' });
});

test('draw by no progress: kings only shuffling for 80 plies', () => {
  assert.equal(NO_PROGRESS_PLIES, 80);
  const almost = { ...fromPicture(['.B......', '........', '........', '........', '........', '........', '........', '......R.'], 'red'), halfmoveClock: 79 };
  assert.deepEqual(status(almost), { over: false });
  const next = must(applyMove(almost, legalMoves(almost)[0]!));
  assert.equal(next.halfmoveClock, 80);
  assert.deepEqual(status(next), { over: true, winner: null, reason: 'no_progress' });
  assert.deepEqual(legalMoves(next), []);
  assert.deepEqual(applyMove(next, { from: 1, path: [8], captures: [] }), { ok: false, reason: 'game_over' });
});

test('the clock resets on a man move and on a capture, and counts king shuffles', () => {
  const kings = fromPicture(['.B......', '........', '........', '........', '........', '........', '........', '......R.'], 'red', 10);
  assert.equal(must(applyMove(kings, legalMoves(kings)[0]!)).halfmoveClock, 11);
  const withMan = fromPicture(['.B......', '........', '........', '........', '........', '....r...', '........', '........'], 'red', 10);
  assert.equal(must(applyMove(withMan, legalMoves(withMan)[0]!)).halfmoveClock, 0);
  const kingCapture = fromPicture(['........', '........', '........', '..b.....', '...R....', '........', '........', '.......b'].map((r, i) => (i === 7 ? '........' : r)), 'red', 10);
  const capture = legalMoves(kingCapture)[0]!;
  assert.ok(capture.captures.length > 0);
  assert.equal(must(applyMove(kingCapture, capture)).halfmoveClock, 0);
});

test('a forged capture list never deletes anything: it is rejected', () => {
  const s = fromPicture(['.b......', '........', '........', '........', '...b....', '..r.....', '........', '........'], 'red');
  assert.deepEqual(applyMove(s, { from: 42, path: [28], captures: [35, 1] }), { ok: false, reason: 'illegal_move' });
  assert.deepEqual(applyMove(s, { from: 42, path: [28], captures: [1] }), { ok: false, reason: 'illegal_move' });
  assert.deepEqual(applyMove(s, { from: 42, path: [28], captures: [] }), { ok: false, reason: 'illegal_move' }, 'a capture move needs its captures');
  const honest = must(applyMove(s, { from: 42, path: [28], captures: [35] }));
  assert.equal(honest.board[1]?.player, 'black', 'the far piece survives');
  assert.equal(honest.board[35], null);
});

test('a forged capture on a quiet move is rejected, and an honest quiet move still works', () => {
  const s = fromPicture(['.b......', '........', '........', '........', '........', '..r.....', '........', '........'], 'red');
  assert.deepEqual(applyMove(s, { from: 42, path: [33], captures: [1] }), { ok: false, reason: 'illegal_move' });
  assert.ok(applyMove(s, { from: 42, path: [33], captures: [] }).ok);
  assert.ok(applyMove(s, { from: 42, path: [33] } as unknown as CkMove).ok);
});

test('moves that are not legal in this position are rejected', () => {
  const s = initialState();
  const bad: unknown[] = [
    { from: 40, path: [32], captures: [] }, { from: 40, path: [33, 26], captures: [] }, { from: 17, path: [24], captures: [] },
    { from: 41, path: [32], captures: [] }, { from: 33, path: [26], captures: [] }, { from: 42, path: [28], captures: [] },
  ];
  for (const move of bad) assert.deepEqual(applyMove(s, move as CkMove), { ok: false, reason: 'illegal_move' }, JSON.stringify(move));
});

test('junk input is rejected, never thrown', () => {
  const s = initialState();
  const junk: unknown[] = [
    undefined, null, 3, 'x', [], true, {}, { from: 42 }, { path: [35] }, { from: '42', path: [35] }, { from: 42.5, path: [35] },
    { from: -1, path: [35] }, { from: 64, path: [35] }, { from: 42, path: [] }, { from: 42, path: [35.5] }, { from: 42, path: [Number.NaN] },
    { from: 42, path: '35' }, { from: 42, path: [35], captures: 'x' }, { from: 42, path: [35], captures: [Number.NaN] },
    { from: 42, path: [null] }, { from: Infinity, path: [35] }, { from: 42, to: 35 },
  ];
  for (const move of junk) {
    assert.deepEqual(applyMove(s, move as CkMove), { ok: false, reason: 'illegal_move' }, JSON.stringify(move));
  }
});

test('applyMove never mutates its input (even a deeply frozen one)', () => {
  const s = deepFreeze(initialState());
  const r = applyMove(s, { from: 42, path: [35], captures: [] });
  assert.ok(r.ok);
  assert.deepEqual(s, initialState());
  assert.ok(legalMoves(s).length === 7);
});

test('view helpers: red sees the board as is, black sees it turned half a circle, and both are their own inverse', () => {
  for (let i = 0; i < 64; i++) {
    assert.equal(toView(i, 'red'), i);
    assert.equal(toView(i, 'black'), 63 - i);
    assert.equal(fromView(toView(i, 'black'), 'black'), i);
    assert.equal(fromView(toView(i, 'red'), 'red'), i);
    assert.equal(isDarkSquare(toView(i, 'black')), isDarkSquare(i), 'a half turn keeps dark squares dark');
  }
  assert.equal(toView(0, 'black'), 63);
  assert.equal(otherPlayer('red'), 'black');
  assert.equal(otherPlayer('black'), 'red');
});

test('geometry helpers: index and row/col round-trip', () => {
  for (let i = 0; i < 64; i++) {
    const { row, col } = cellRowCol(i);
    assert.equal(cellIndex(row, col), i);
  }
  assert.equal(isDarkSquare(1), true);
  assert.equal(isDarkSquare(0), false);
  assert.equal(isDarkSquare(-1), false);
  assert.equal(isDarkSquare(64), false);
  assert.equal(isDarkSquare(2.5), false);
});

test('isCkState accepts real states and rejects junk', () => {
  assert.ok(isCkState(initialState()));
  const good = initialState();
  const lightSquare = initialState();
  lightSquare.board[0] = { player: 'red', type: 'man' };
  for (const junk of [
    null, undefined, 1, 'x', {}, [],
    { ...good, turn: 'white' }, { ...good, halfmoveClock: -1 }, { ...good, halfmoveClock: 1.5 }, { ...good, halfmoveClock: '0' },
    { ...good, board: good.board.slice(1) }, { ...good, board: good.board.map(() => 'x') }, lightSquare,
    { board: good.board, turn: 'red' }, { ...good, board: good.board.map((c, i) => (i === 1 ? { player: 'red', type: 'queen' } : c)) },
  ]) {
    assert.equal(isCkState(junk), false, JSON.stringify(junk)?.slice(0, 80));
  }
});

test('state survives a JSON round trip unchanged', () => {
  const rand = mulberry32(11);
  let s = initialState();
  for (let i = 0; i < 60 && !status(s).over; i++) {
    const moves = legalMoves(s);
    s = must(applyMove(s, moves[Math.floor(rand() * moves.length)]!));
    assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  }
});

test('legacy helpers: old { from, to, captures } moves map to the one legal move, or are refused', () => {
  const s = fromPicture(['.b......', '........', '........', '........', '...b....', '..r.....', '........', '........'], 'red');
  assert.deepEqual(toLegacyMove({ from: 42, path: [28], captures: [35] }), { from: 42, to: 28, captures: [35] });
  assert.deepEqual(toLegacyMove({ from: 42, path: [33], captures: [] }), { from: 42, to: 33 });
  assert.deepEqual(toLegacyMove({ from: 42, path: [28, 14], captures: [35, 21] }), { from: 42, to: 14, captures: [35, 21] });

  assert.deepEqual(findLegacyMove(s, { from: 42, to: 28, captures: [35] }), { ok: true, move: { from: 42, path: [28], captures: [35] } });
  assert.deepEqual(findLegacyMove(s, { from: 42, to: 28, captures: [35, 1] }), { ok: false, reason: 'illegal_move' }, 'a forged list is refused');
  assert.deepEqual(findLegacyMove(s, { from: 42, to: 28 }), { ok: false, reason: 'illegal_move' }, 'a capture needs its list');
  assert.deepEqual(findLegacyMove(s, { from: 42, to: 33 }), { ok: false, reason: 'illegal_move' });
  assert.deepEqual(findLegacyMove(s, null as never), { ok: false, reason: 'illegal_move' });
  assert.deepEqual(findLegacyMove(s, { from: '42', to: 28 } as never), { ok: false, reason: 'illegal_move' });
  assert.deepEqual(findLegacyMove(s, { from: 42, to: 28, captures: 'x' } as never), { ok: false, reason: 'illegal_move' });

  const quiet = initialState();
  assert.deepEqual(findLegacyMove(quiet, { from: 42, to: 35 }), { ok: true, move: { from: 42, path: [35], captures: [] } });
  assert.deepEqual(findLegacyMove(quiet, { from: 42, to: 35, captures: [] }), { ok: true, move: { from: 42, path: [35], captures: [] } });
});

test('legacy helpers: the captures list is order-insensitive, and routes that leave the same position use the first one', () => {
  const two = fromPicture(['.b......', '........', '.....b..', '........', '...b....', '..r.....', '........', '........'], 'red');
  const r = findLegacyMove(two, { from: 42, to: 14, captures: [21, 35] });
  assert.deepEqual(r, { ok: true, move: { from: 42, path: [28, 14], captures: [35, 21] } });
  const ring = fromPicture(['........', '..b.b...', '........', '..b.b...', '...R....', '........', '........', '........'], 'red');
  const both = legalMoves(ring).filter((m) => m.path[m.path.length - 1] === 35);
  assert.equal(both.length, 2, 'a king can go round the ring either way');
  const found = findLegacyMove(ring, { from: 35, to: 35, captures: [26, 10, 12, 28] });
  assert.deepEqual(found, { ok: true, move: both[0] });
  // The two routes leave the very same position, so which one is used makes no difference.
  const a = applyMove(ring, both[0]!);
  const b = applyMove(ring, both[1]!);
  assert.ok(a.ok && b.ok);
  if (a.ok && b.ok) assert.deepEqual(a.state, b.state);
});

test('legacy helpers: every legal move converts back to a legal move with the same end square and captures', () => {
  const rand = mulberry32(5);
  let s = initialState();
  for (let i = 0; i < 200 && !status(s).over; i++) {
    const moves = legalMoves(s);
    for (const m of moves) {
      const found = findLegacyMove(s, toLegacyMove(m));
      assert.ok(found.ok);
      if (found.ok) {
        // Either this very move, or another route to the same square taking the same pieces.
        assert.equal(found.move.from, m.from);
        assert.equal(found.move.path[found.move.path.length - 1], m.path[m.path.length - 1]);
        assert.deepEqual([...found.move.captures].sort(), [...m.captures].sort());
      }
    }
    s = must(applyMove(s, moves[Math.floor(rand() * moves.length)]!));
  }
  assert.deepEqual(LEGACY_REASON_TEXT, { no_moves: 'No valid moves', no_pieces: 'All pieces captured', no_progress: 'Move limit reached' });
});

function playout(seed: number) {
  const rand = mulberry32(seed);
  let s = initialState();
  let plies = 0;
  let sinceProgress = 0;
  while (!status(s).over) {
    const moves = legalMoves(s);
    assert.ok(moves.length > 0);
    assert.equal(new Set(moves.map(label)).size, moves.length, 'no duplicate moves');
    const m = moves[Math.floor(rand() * moves.length)]!;
    const piece = s.board[m.from]!;
    const before = { red: s.board.filter((c) => c?.player === 'red').length, black: s.board.filter((c) => c?.player === 'black').length };
    // A man only ever steps toward the far row.
    if (piece.type === 'man') {
      let prev = cellRowCol(m.from).row;
      for (const sq of m.path) {
        const row = cellRowCol(sq).row;
        assert.ok(piece.player === 'red' ? row < prev : row > prev, 'a man moved backward');
        prev = row;
      }
    }
    const r = applyMove(s, m);
    assert.ok(r.ok);
    if (!r.ok) throw new Error('unreachable');
    const after = { red: r.state.board.filter((c) => c?.player === 'red').length, black: r.state.board.filter((c) => c?.player === 'black').length };
    assert.ok(after.red <= before.red && after.black <= before.black, 'piece count rose');
    assert.equal(before.red + before.black - after.red - after.black, m.captures.length);
    sinceProgress = m.captures.length > 0 || piece.type === 'man' ? 0 : sinceProgress + 1;
    assert.equal(r.state.halfmoveClock, sinceProgress, 'halfmoveClock');
    r.state.board.forEach((c, i) => { if (c) assert.ok(isDarkSquare(i)); });
    assert.ok(isCkState(r.state));
    s = r.state;
    plies++;
    assert.ok(plies < 5000, 'a game must end');
  }
  return { final: s, plies };
}

test('500 seeded random games always end legally and replay identically', () => {
  const results = { red: 0, black: 0, draw: 0 };
  for (let seed = 1; seed <= 500; seed++) {
    const a = playout(seed);
    if (seed <= 40) assert.deepEqual(a, playout(seed));
    const end = status(a.final);
    assert.ok(end.over);
    if (end.over) results[end.winner ?? 'draw']++;
  }
  console.log('random game results:', JSON.stringify(results));
});

test('RULES_VERSION equals the package.json version', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(RULES_VERSION, pkg.version);
});

test('class wrapper mirrors the pure functions', () => {
  const g = new Checkers();
  assert.equal(g.turn(), 'red');
  assert.equal(g.moves().length, 7);
  assert.equal(g.moves(42).length, 2);
  assert.equal(g.isGameOver(), false);
  assert.deepEqual(g.status(), { over: false });
  assert.deepEqual(g.move({ from: 12, path: [19], captures: [] }), { ok: false, reason: 'illegal_move' });
  const first = g.move({ from: 42, path: [35], captures: [] });
  assert.ok(first.ok);
  assert.equal(g.turn(), 'black');
  const saved = g.state();
  const copy = new Checkers(saved);
  assert.deepEqual(copy.state(), saved);
  saved.board[0] = { player: 'red', type: 'man' };
  assert.equal(g.board()[0], null, 'state() returns a copy');
  const board = g.board();
  board[35] = null;
  assert.notEqual(g.board()[35], null, 'board() returns a copy');
  g.reset();
  assert.deepEqual(g.state(), initialState());
  assert.throws(() => new Checkers({ board: [], turn: 'red', halfmoveClock: 0 } as never), TypeError);
  assert.throws(() => g.load({ board: [] } as never), TypeError);
});

test('README lists every rule line from RULES, so docs cannot drift from code', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const line of RULES.description) assert.ok(readme.includes(line), `README is missing: ${line}`);
});
