import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { START_FEN, autoMove, flipSquare, legalMoves, replay, tryMove } from '../src/index';
import { randomGame } from './helpers';

const play = (sans: string[]) => { let fen = START_FEN; let last; for (const s of sans) { last = tryMove(fen, s); if (!last.ok) throw new Error(s); fen = last.fen; } return last!; };

test('perft (an independent oracle: node counts from the published tables) for the start position and four well-known positions', () => {
  const perft = (fen: string, depth: number): number => {
    if (depth === 0) return 1;
    const moves = legalMoves(fen);
    if (depth === 1) return moves.length;
    let n = 0;
    for (const m of moves) n += perft(m.after, depth - 1);
    return n;
  };
  assert.equal(perft(START_FEN, 1), 20);
  assert.equal(perft(START_FEN, 2), 400);
  assert.equal(perft(START_FEN, 3), 8902);
  assert.equal(perft('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', 2), 2039, 'Kiwipete');
  assert.equal(perft('8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', 3), 2812, 'position 3');
  assert.equal(perft('r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', 2), 264, 'position 4');
  assert.equal(perft('rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', 2), 1486, 'position 5');
});

test('the four ways a game ends on the board, in the words the server has always used', () => {
  const mate = play(['f3', 'e5', 'g4', 'Qh4#']);
  assert.deepEqual(mate.ok && mate.result, { winner: 'black', reason: 'checkmate' });
  assert.ok(mate.ok && mate.isCheckmate && mate.isCheck);
  const stale = tryMove('k7/8/8/1Q6/8/8/8/7K w - - 0 1', 'Qb6') as { ok: true; result: unknown };
  assert.deepEqual(stale.result, { winner: null, reason: 'stalemate' });
  const insufficient = tryMove('7k/8/8/8/8/8/6K1/7r w - - 0 1', 'Kxh1') as { ok: true; result: unknown };
  assert.deepEqual(insufficient.result, { winner: null, reason: 'draw' }, 'king against king');
  const fifty = tryMove('7k/8/8/8/8/8/1R6/K7 w - - 99 80', 'Rb3') as { ok: true; result: unknown };
  assert.deepEqual(fifty.result, { winner: null, reason: 'draw' }, '50 moves without a capture or a pawn move');
  const notYet = tryMove('7k/8/8/8/8/8/1R6/K7 w - - 98 80', 'Rb3') as { ok: true; result: unknown };
  assert.equal(notYet.result, null);
});

test('special moves: castling, en passant, promotion (SAN and { from, to, promotion })', () => {
  const castle = tryMove('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'O-O');
  assert.ok(castle.ok && castle.move.flags.includes('k') && castle.fen.startsWith('r3k2r/8/8/8/8/8/8/R4RK1'));
  const ep = tryMove('rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3', 'exf6');
  assert.ok(ep.ok && ep.move.flags.includes('e') && ep.move.captured === 'p');
  const promo = tryMove('7k/P7/8/8/8/8/8/K7 w - - 0 1', { from: 'a7', to: 'a8', promotion: 'q' });
  assert.ok(promo.ok && promo.move.promotion === 'q' && promo.move.san.startsWith('a8=Q'));
  assert.deepEqual(tryMove('7k/P7/8/8/8/8/8/K7 w - - 0 1', { from: 'a7', to: 'a8' }), { ok: false, reason: 'invalid_move' }, 'a promotion without the piece is not a move');
});

test('refusals: illegal, junk, a bad position, and a game that is already over', () => {
  assert.deepEqual(tryMove(START_FEN, 'e5'), { ok: false, reason: 'invalid_move' });
  assert.deepEqual(tryMove(START_FEN, ''), { ok: false, reason: 'invalid_move' });
  assert.deepEqual(tryMove('not a fen', 'e4'), { ok: false, reason: 'bad_fen' });
  assert.deepEqual(tryMove(START_FEN, null as never), { ok: false, reason: 'invalid_move' }, 'a null move is not a move');
  assert.deepEqual(tryMove(START_FEN, '--'), { ok: false, reason: 'invalid_move' });
  assert.deepEqual(tryMove('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3', 'a3'), { ok: false, reason: 'game_over' });
});

test('threefold repetition: a draw when the match has it on (the default) AND passes the earlier moves; without them the position is read from the FEN alone and repetition cannot be seen', () => {
  const shuffle = ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1'];
  let fen = START_FEN; const moves: string[] = [];
  for (const san of shuffle) { const r = tryMove(fen, san, { earlier: moves, repetition: true }); assert.ok(r.ok); fen = (r as { fen: string }).fen; moves.push(san); assert.equal((r as { result: unknown }).result, null); }
  const last = tryMove(fen, 'Ng8', { earlier: moves, repetition: true });
  assert.ok(last.ok);
  assert.deepEqual(last.ok && last.result, { winner: null, reason: 'draw' }, 'the starting position has now occurred three times');
  const off = tryMove(fen, 'Ng8', { earlier: moves });
  assert.equal(off.ok && off.result, null, 'with repetition off, the same move does not end the game');
  const mismatch = tryMove(fen, 'Ng8', { earlier: ['e4'], repetition: true });
  assert.deepEqual(mismatch, { ok: false, reason: 'bad_fen' }, 'earlier moves that do not lead to this position are refused');
});

test('replay: the same game chess.js plays, or null for an illegal move', () => {
  const { sans, g } = randomGame(7, 60);
  assert.equal(replay(sans)!.fen(), g.fen());
  assert.equal(replay([...sans.slice(0, 3), 'Qh9']), null);
  assert.equal(replay([])!.fen(), new Chess().fen());
});

test('autoMove: always a legal move, the same for the same position and ply, and none when the game is over', () => {
  for (let seed = 1; seed <= 15; seed++) {
    const { sans } = randomGame(seed, 30);
    const g = new Chess();
    let ply = 0;
    for (const s of sans) {
      const a = autoMove(g.fen(), ply), b = autoMove(g.fen(), ply);
      assert.equal(a, b);
      if (a) assert.ok(g.moves().includes(a));
      g.move(s); ply++;
    }
  }
  assert.equal(autoMove('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3', 4), null);
  const picks = new Set([0, 1, 2, 3, 4, 5, 6, 7].map((p) => autoMove(START_FEN, p)));
  assert.ok(picks.size > 1, 'it does not always pick the same move');
});

test('autoMove is frozen: the same ply always picks the same move (SAN order, not the order chess.js happens to generate them)', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((p) => autoMove(START_FEN, p)), ['Nc3', 'b3', 'b4', 'e3', 'g4', 'h3']);
});

test('flipSquare mirrors the board for black and is its own inverse', () => {
  assert.equal(flipSquare('a1'), 'h8'); assert.equal(flipSquare('e2'), 'd7'); assert.equal(flipSquare('h8'), 'a1');
  for (const f of 'abcdefgh') for (let r = 1; r <= 8; r++) assert.equal(flipSquare(flipSquare(`${f}${r}`)), `${f}${r}`);
  assert.equal(flipSquare('z9'), 'z9'); assert.equal(flipSquare(''), '');
});
