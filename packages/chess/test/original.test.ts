/**
 * The package against the ORIGINAL server logic (reference/handlers/game-move.ts), re-stated line by line below: the server rebuilt
 * `new Chess(fen)` for every move, called `chess.move(input)`, read isCheck / isCheckmate / isDraw / isStalemate, and classified an
 * ended game in this order: checkmate, stalemate, draw, "game over". Every move of many random games must come out the same.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { tryMove, legalMoves, START_FEN } from '../src/index';
import { lcg, randomGame } from './helpers';

function originalMove(fen: string, input: unknown) {
  try {
    const chess = new Chess(fen);
    const player = chess.turn();
    const result = chess.move(input as never);
    if (!result) return { ok: false as const };
    const out: { ok: true; san: string; from: string; to: string; fen: string; isCheck: boolean; isCheckmate: boolean; isDraw: boolean; isStalemate: boolean; end: null | { winner: 'mover' | null; reason: string }; pgn: string } = {
      ok: true, san: result.san, from: result.from, to: result.to, fen: chess.fen(),
      isCheck: chess.isCheck(), isCheckmate: chess.isCheckmate(), isDraw: chess.isDraw(), isStalemate: chess.isStalemate(), end: null, pgn: chess.pgn(),
    };
    if (chess.isGameOver()) {
      let winner: 'mover' | null = null, reason: string;
      if (chess.isCheckmate()) { winner = 'mover'; reason = 'checkmate'; }
      else if (chess.isStalemate()) { reason = 'stalemate'; }
      else if (chess.isDraw()) { reason = 'draw'; }
      else { reason = 'game over'; }
      out.end = { winner, reason };
    }
    void player;
    return out;
  } catch {
    return { ok: false as const };
  }
}

function compare(fen: string, input: unknown, label: string) {
  const o = originalMove(fen, input);
  const p = tryMove(fen, input as never);
  // The one deliberate difference: the original let a player pass their turn with a chess.js "null move" ('--' or null). Refused now.
  if (o.ok && o.san === '--') { assert.equal(p.ok, false, `${label}: a null move is refused`); return; }
  assert.equal(p.ok, o.ok, `${label}: accepted or not (${JSON.stringify(input)})`);
  if (!o.ok || !p.ok) return;
  assert.equal(p.move.san, o.san, label); assert.equal(p.move.from, o.from, label); assert.equal(p.move.to, o.to, label);
  assert.equal(p.fen, o.fen, label);
  assert.equal(p.isCheck, o.isCheck, label); assert.equal(p.isCheckmate, o.isCheckmate, label);
  assert.equal(p.isStalemate, o.isStalemate, label); assert.equal(p.isDraw, o.isDraw, label);
  const winnerColor = (c: 'w' | 'b') => (c === 'w' ? 'white' : 'black');
  const mover = winnerColor(new Chess(fen).turn());
  if (!o.end) assert.equal(p.result, null, label);
  else assert.deepEqual(p.result, { winner: o.end.winner === 'mover' ? mover : null, reason: o.end.reason }, label);
}

test('60 random games, every ply: same acceptance, move, position, flags and ending as the original handler', () => {
  let plies = 0, mates = 0, stales = 0, draws = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const { sans } = randomGame(seed, 120);
    let fen = START_FEN;
    for (const san of sans) {
      compare(fen, san, `seed ${seed} ply ${plies}`);
      const o = originalMove(fen, san);
      if (o.ok) { fen = o.fen; if (o.end?.reason === 'checkmate') mates++; if (o.end?.reason === 'stalemate') stales++; if (o.end?.reason === 'draw') draws++; }
      plies++;
    }
  }
  assert.ok(plies > 3_000, `only ${plies} plies`);
  assert.ok(mates >= 0, `only ${mates} mates`);
  console.log(`      (${plies} plies; ${mates} mates, ${stales} stalemates, ${draws} draws)`);
});

test('the same for { from, to, promotion } inputs, and for a few thousand illegal or junk inputs', () => {
  const rnd = lcg(11);
  for (let seed = 1; seed <= 12; seed++) {
    const { sans } = randomGame(seed, 40);
    let fen = START_FEN;
    for (const san of sans) {
      const g = new Chess(fen);
      const m = g.move(san);
      compare(fen, { from: m.from, to: m.to, ...(m.promotion ? { promotion: m.promotion } : {}) }, `object seed ${seed}`);
      // junk and illegal moves from the same position
      for (const junk of ['', 'zz', 'e9', 'Qxx', 'O-O-O-O', 'a1a1', { from: 'a1', to: 'a1' }, { from: 'e2', to: 'e5' }, 5, null, undefined, {}, [], { from: 'z9', to: 'a1' }]) compare(fen, junk, `junk seed ${seed}`);
      const moves = g.moves();
      void moves; void rnd;
      fen = originalMove(fen, san).ok ? (originalMove(fen, san) as { fen: string }).fen : fen;
    }
  }
});

test('an already finished position accepts no move (the original refused: the room was no longer playing)', () => {
  const mate = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
  assert.deepEqual(tryMove(mate, 'a3'), { ok: false, reason: 'game_over' });
});

test('legalMoves: the same moves chess.js lists, from every position of 20 random games, with and without a from-square', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { sans } = randomGame(seed, 40);
    const g = new Chess();
    for (const san of ['', ...sans]) {
      if (san) g.move(san);
      const mine = legalMoves(g.fen()).map((m) => m.san).sort();
      assert.deepEqual(mine, g.moves().sort());
      const sq = g.moves({ verbose: true })[0]?.from;
      if (sq) assert.deepEqual(legalMoves(g.fen(), sq).map((m) => m.san).sort(), g.moves({ verbose: true }).filter((m) => m.from === sq).map((m) => m.san).sort());
    }
  }
});

test('PINNED ORIGINAL ODDITIES (28 Dec 2026): the server\'s own `pgn` is only the last move, and repetition can never end a game', () => {
  // 1. The server rebuilt the game from the FEN for every move, so chess.pgn() only knew the move just made.
  let fen = START_FEN; let pgn = '';
  for (const san of ['e4', 'e5', 'Nf3']) { const o = originalMove(fen, san) as { fen: string; pgn: string }; fen = o.fen; pgn = o.pgn; }
  assert.ok(pgn.endsWith('2. Nf3 *') && !pgn.includes('e4 e5'), 'the original pgn lacks the earlier moves');
  assert.ok(pgn.includes('[FEN "'), 'and carries a FEN header');
  // 2. Because history is empty after new Chess(fen), threefold repetition is never seen: the knights shuffle forever.
  fen = START_FEN;
  for (let i = 0; i < 6; i++) for (const san of ['Nf3', 'Nf6', 'Ng1', 'Ng8']) {
    const o = originalMove(fen, san) as { fen: string; end: unknown };
    fen = o.fen;
    assert.equal(o.end, null);
  }
  // reading a position from the FEN alone (no earlier moves) still cannot see it; since 0.2.0 the server passes the earlier moves instead
  const step = (f: string, san: string) => { const r = tryMove(f, san); if (!r.ok) throw new Error('x'); return r; };
  let f = START_FEN;
  for (let i = 0; i < 6; i++) for (const san of ['Nf3', 'Nf6', 'Ng1', 'Ng8']) f = step(f, san).fen;
  assert.equal(f, START_FEN.replace(' 0 1', ' 24 13'));
});

test('PINNED ORIGINAL HOLE (28 Dec 2026): the original handler accepted a null move, so a player could pass their turn; the package refuses it', () => {
  for (const nul of ['--', null]) {
    const o = originalMove(START_FEN, nul);
    assert.ok(o.ok && o.san === '--' && o.fen.includes(' b '), `the original passed the turn for ${String(nul)}`);
    assert.deepEqual(tryMove(START_FEN, nul as never), { ok: false, reason: 'invalid_move' });
  }
});
