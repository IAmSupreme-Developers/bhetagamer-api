import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  analysisPositions, rateGame, rateMatchRecord, winChance, moveAccuracy, labelFor, gradeFromAccuracy, performanceFromAcpl, toCp, CP_CLAMP, buildMatchRecord,
} from '../src/index';
import type { EvalInput } from '../src/index';
import { deepFreeze, lcg, randomGame } from './helpers';

const FOOL = ['f3', 'e5', 'g4', 'Qh4#'];
const near = (a: number, b: number, eps = 0.05) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

test('winChance: 0 cp is 50, 100 cp is about 59.1, it is symmetric and cut at +-1000', () => {
  near(winChance(0), 50, 1e-9);
  near(winChance(100), 59.1, 0.1);
  for (const c of [10, 80, 300, 900]) near(winChance(c) + winChance(-c), 100, 1e-9);
  assert.equal(winChance(5000), winChance(1000));
  assert.equal(winChance(-5000), winChance(-1000));
});

test('moveAccuracy: no loss is 100, it only goes down as the loss grows, and stays between 0 and 100', () => {
  near(moveAccuracy(0), 100, 0.001);
  let prev = 101;
  for (let l = 0; l <= 100; l += 5) { const a = moveAccuracy(l); assert.ok(a <= prev && a >= 0 && a <= 100); prev = a; }
  near(moveAccuracy(10), 63.5, 0.5);
});

test('labels change exactly at 0.3, 2, 5, 10 and 20 winning-chance points', () => {
  const at = (l: number) => labelFor(l);
  assert.deepEqual([0, 0.3, 0.31, 2, 2.01, 5, 5.01, 10, 10.01, 20, 20.01, 99].map(at),
    ['best', 'best', 'excellent', 'excellent', 'good', 'good', 'inaccuracy', 'inaccuracy', 'mistake', 'mistake', 'blunder', 'blunder']);
});

test('grade: 1 to 5 at accuracy 50, 65, 78 and 90', () => {
  assert.deepEqual([0, 49.9, 50, 64.9, 65, 77.9, 78, 89.9, 90, 100].map(gradeFromAccuracy), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
});

test('performance rating falls as the average loss grows and stays between 100 and 3000', () => {
  assert.equal(performanceFromAcpl(0), 3000);
  assert.equal(performanceFromAcpl(30), 2297);
  assert.equal(performanceFromAcpl(100), 1140);
  assert.equal(performanceFromAcpl(2000), 100);
  assert.ok(performanceFromAcpl(20) > performanceFromAcpl(40));
});

test('toCp: centipawns are cut at 1000, a mate is +-1000 by its sign, junk is null', () => {
  assert.equal(toCp({ cp: 35 }), 35);
  assert.equal(toCp({ cp: 4000 }), CP_CLAMP);
  assert.equal(toCp({ cp: -4000 }), -CP_CLAMP);
  assert.equal(toCp({ mate: 3 }), CP_CLAMP);
  assert.equal(toCp({ mate: -7 }), -CP_CLAMP);
  assert.equal(toCp({ mate: 3, cp: 10 }), CP_CLAMP); // a mate wins over a centipawn value
  for (const bad of [null, undefined, {}, { cp: NaN }, { cp: Infinity }, { cp: '5' }, 'x'] as unknown[]) assert.equal(toCp(bad as EvalInput), null);
});

test('analysisPositions: one position before every move and one after the last; a mated or drawn position carries its own evaluation', () => {
  const p = analysisPositions(FOOL)!;
  assert.equal(p.length, FOOL.length + 1);
  assert.deepEqual(p.map((x) => x.ply), [0, 1, 2, 3, 4]);
  assert.equal(p[0].fen, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  assert.deepEqual(p.map((x) => x.terminal), [undefined, undefined, undefined, undefined, { cp: -CP_CLAMP }]); // White to move and mated
  const stalemate = ['e3', 'a5', 'Qh5', 'Ra6', 'Qxa5', 'h5', 'h4', 'Rah6', 'Qxc7', 'f6', 'Qxd7+', 'Kf7', 'Qxb7', 'Qd3', 'Qxb8', 'Qh7', 'Qxc8', 'Kg6', 'Qe6'];
  const s = analysisPositions(stalemate)!;
  assert.deepEqual(s[s.length - 1].terminal, { cp: 0 });
  assert.equal(s.filter((x) => x.terminal).length, 1);
  assert.equal(analysisPositions(['e4', 'e4']), null);
  assert.equal(analysisPositions([]) !.length, 1);
});

// White's view: 1.f3 gives up 70 cp, 1...e5 is fine, 2.g4?? walks into mate, 2...Qh4# mates
const FOOL_EVALS: EvalInput[] = [{ cp: 20 }, { cp: -50 }, { cp: -80 }, { cp: -1000 }, { cp: -1000 }];

test('a blunder is found, and it belongs to the right player', () => {
  const r = rateGame(FOOL, FOOL_EVALS);
  assert.ok(r.ok);
  const rep = r.report;
  assert.deepEqual(rep.moves.map((m) => m.label), ['inaccuracy', 'best', 'blunder', 'best']);
  assert.deepEqual(rep.moves.map((m) => m.color), ['white', 'black', 'white', 'black']);
  assert.deepEqual(rep.moves.map((m) => m.lossCp), [70, 0, 920, 0]);
  assert.equal(rep.white.counts.blunder, 1);
  assert.equal(rep.black.counts.blunder, 0);
  near(rep.white.acpl, 495, 1e-9);
  near(rep.black.acpl, 0, 1e-9);
  assert.equal(rep.white.grade, 1);
  assert.equal(rep.black.grade, 5);
  near(rep.white.accuracy, 44.77, 0.01);
  assert.ok(rep.black.accuracy > 99.99);
  near(rep.moves[0].lossPct, 6.43, 0.01);
  near(rep.moves[2].lossPct, 40.23, 0.01);
  assert.ok(rep.black.performanceRating > rep.white.performanceRating);
  assert.deepEqual(rep.white.worst && { ply: rep.white.worst.ply, san: rep.white.worst.san }, { ply: 2, san: 'g4' });
  assert.deepEqual(rep.biggestSwing, { ply: 2, san: 'g4', swingCp: 920 });
  assert.equal(rep.plies, 4);
});

test('Black\'s mistakes count against Black: the sign flips with the colour', () => {
  // 1.e4 e5 2.Nf3 Nc6 with Black dropping from 0 to +300 (White better) on 1...e5
  const r = rateGame(['e4', 'e5'], [{ cp: 0 }, { cp: 0 }, { cp: 300 }]);
  assert.ok(r.ok);
  assert.equal(r.report.moves[0].lossCp, 0);
  assert.equal(r.report.moves[1].lossCp, 300);
  assert.equal(r.report.moves[1].label, 'blunder');
  assert.equal(r.report.moves[1].color, 'black');
});

test('a gain is never a negative loss', () => {
  const r = rateGame(['e4'], [{ cp: 0 }, { cp: 500 }]);
  assert.ok(r.ok);
  assert.equal(r.report.moves[0].lossCp, 0);
  assert.equal(r.report.moves[0].lossPct, 0);
});

test('the engine\'s own best move is "best" whatever it cost, with check or mate marks ignored', () => {
  const r = rateGame(['e4', 'e5'], [{ cp: 0, best: 'e4' }, { cp: -300, best: 'e5+' }, { cp: 0 }]); // Black's e5 gives up 300 cp, yet it is the engine's move
  assert.ok(r.ok);
  assert.equal(r.report.moves[0].label, 'best');
  assert.equal(r.report.moves[0].accuracy, 100);
  assert.equal(r.report.moves[1].label, 'best'); // e5 against best "e5+"
  const other = rateGame(['e4'], [{ cp: 0, best: 'd4' }, { cp: -300 }]);
  assert.ok(other.ok);
  assert.equal(other.report.moves[0].label, 'blunder');
  assert.equal(other.report.moves[0].best, 'd4');
});

test('losing a forced mate counts as a big loss', () => {
  const r = rateGame(['e4'], [{ mate: 3 }, { cp: 150 }]);
  assert.ok(r.ok);
  assert.equal(r.report.moves[0].lossCp, 850);
  assert.equal(r.report.moves[0].label, 'blunder');
});

test('bad input is refused with a reason', () => {
  assert.deepEqual(rateGame(['e4'], [{ cp: 0 }]), { ok: false, reason: 'bad_evals' });
  assert.deepEqual(rateGame(['e4'], [{ cp: 0 }, { cp: 0 }, { cp: 0 }]), { ok: false, reason: 'bad_evals' });
  assert.deepEqual(rateGame(['e4'], [{ cp: 0 }, { cp: NaN }]), { ok: false, reason: 'bad_evals', at: 1 });
  assert.deepEqual(rateGame(['e4', 'e4'], [{ cp: 0 }, { cp: 0 }, { cp: 0 }]), { ok: false, reason: 'illegal_move', at: 1 });
  assert.deepEqual(rateGame([5 as unknown as string], [{ cp: 0 }, { cp: 0 }]), { ok: false, reason: 'bad_moves' });
  assert.deepEqual(rateGame('e4' as unknown as string[], []), { ok: false, reason: 'bad_moves' });
});

test('a game where nothing ever changes has no turning point', () => {
  const r = rateGame(['e4', 'e5'], [{ cp: 0 }, { cp: 0 }, { cp: 0 }]);
  assert.ok(r.ok);
  assert.equal(r.report.biggestSwing, undefined);
  assert.equal(r.report.white.worst, undefined);
});

test('an empty game has an empty report', () => {
  const r = rateGame([], [{ cp: 0 }]);
  assert.ok(r.ok);
  assert.equal(r.report.moves.length, 0);
  assert.equal(r.report.white.moves, 0);
  assert.equal(r.report.white.accuracy, 100);
  assert.equal(r.report.biggestSwing, undefined);
});

test('a match record gives the result and each side\'s mean time per move', () => {
  const built = buildMatchRecord(undefined, [
    { type: 'move', move: 'e4', elapsedMs: 1000 }, { type: 'move', move: 'e5', elapsedMs: 4000 },
    { type: 'move', move: 'Nf3', elapsedMs: 3000 }, { type: 'resign', color: 'black' },
  ]);
  assert.ok(built.ok);
  const r = rateMatchRecord(built.record, [{ cp: 20 }, { cp: 25 }, { cp: 20 }, { cp: 30 }]);
  assert.ok(r.ok);
  assert.equal(r.report.white.avgMoveMs, 2000);
  assert.equal(r.report.black.avgMoveMs, 4000);
  assert.deepEqual(r.report.result, { winner: 'white', reason: 'resignation' });
  assert.equal(r.report.moves.length, 3);
});

test('inputs are not changed, and the same input always gives the same report (JSON safe)', () => {
  const moves = deepFreeze([...FOOL]);
  const evals = deepFreeze(FOOL_EVALS.map((e) => ({ ...e })));
  const a = rateGame(moves, evals);
  const b = rateGame(moves, evals);
  assert.deepEqual(a, b);
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
});

test('property: on random games with random evaluations the numbers always add up', () => {
  const rnd = lcg(11);
  for (let seed = 1; seed <= 40; seed++) {
    const { sans } = randomGame(seed, 90);
    const evals: EvalInput[] = Array.from({ length: sans.length + 1 }, () => (rnd() < 0.1 ? { mate: Math.floor(rnd() * 9) - 4 || 1 } : { cp: Math.floor((rnd() - 0.5) * 1600) }));
    const r = rateGame(sans, evals);
    assert.ok(r.ok, `seed ${seed}`);
    const { white, black, moves } = r.report;
    assert.equal(white.moves + black.moves, sans.length);
    for (const p of [white, black]) {
      assert.equal(Object.values(p.counts).reduce((s, v) => s + v, 0), p.moves);
      assert.ok(p.accuracy >= 0 && p.accuracy <= 100 && p.acpl >= 0 && p.grade >= 1 && p.grade <= 5);
      assert.ok(p.performanceRating >= 100 && p.performanceRating <= 3000);
    }
    for (const m of moves) assert.ok(m.lossPct >= 0 && m.lossPct <= 100 && m.accuracy >= 0 && m.accuracy <= 100 && m.lossCp >= 0 && m.lossCp <= 2000);
    assert.equal(analysisPositions(sans)!.length, sans.length + 1);
  }
});
