import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildMatchRecord, RULES_VERSION } from '../src/index';
import type { ChessAction } from '../src/index';
import { deepFreeze, lcg } from './helpers';

/** Plays a match on raw chess.js, logging the actions the way the server does. Returns the independent result to compare with. */
function driven(seed: number, cfg: Record<string, unknown> = {}) {
  const rnd = lcg(seed);
  const g = new Chess();
  const actions: ChessAction[] = [];
  const clocks = { white: (cfg.initialMs as number) ?? 600_000, black: (cfg.initialMs as number) ?? 600_000 };
  const inc = (cfg.incrementMs as number) ?? 0;
  let end: string | null = null;
  for (let ply = 0; ply < 70 && !end; ply++) {
    const color = g.turn() === 'w' ? 'white' : 'black';
    const roll = rnd();
    if (roll < 0.012) { actions.push({ type: 'resign', color }); end = 'resign'; break; }
    if (roll < 0.02) { actions.push({ type: 'timeout' }); clocks[color] = 0; end = 'timeout'; break; }
    if (roll < 0.026) { actions.push({ type: 'afk' }); end = 'afk'; break; }
    if (roll < 0.032) { actions.push({ type: 'leave', color }); end = 'leave'; break; }
    if (roll < 0.04) { actions.push({ type: 'draw' }); end = 'draw'; break; }
    const moves = g.moves();
    const san = moves[Math.floor(rnd() * moves.length)]!;
    const elapsedMs = Math.floor(rnd() * 20_000);
    const auto = rnd() < 0.05;
    g.move(san);
    actions.push({ type: 'move', move: rnd() < 0.5 ? san : (() => { const h = g.history({ verbose: true }).at(-1)!; return { from: h.from, to: h.to, ...(h.promotion ? { promotion: h.promotion } : {}) }; })(), elapsedMs, ...(auto ? { auto: true } : {}) });
    const left = clocks[color] - elapsedMs;
    if (left <= 0) { clocks[color] = 0; end = 'flag'; } else clocks[color] = left + inc;
    if (g.isGameOver()) end = 'board';
  }
  return { actions, g, clocks, end };
}

test('a fresh match records with no moves, the opening position and the default clocks', () => {
  const r = buildMatchRecord(undefined, []);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.record.moves, []);
  assert.equal(r.record.snapshot.fen, new Chess().fen());
  assert.deepEqual(r.record.snapshot.clocks, { white: 600_000, black: 600_000 });
  assert.equal(r.record.snapshot.result, null);
  assert.equal(r.record.rulesVersion, RULES_VERSION);
  assert.equal(r.record.setup.config.maxAutoMoves, 0);
});

test('80 random matches: the record\'s position, full PGN and clocks equal an independent chess.js game, and the moves come back as SAN', () => {
  let ended = 0, flagged = 0;
  for (let seed = 1; seed <= 80; seed++) {
    const cfg = seed % 3 === 0 ? { initialMs: 60_000, incrementMs: 1000 } : {};
    const d = driven(seed, cfg);
    const r = buildMatchRecord({ config: cfg }, d.actions);
    assert.ok(r.ok, `seed ${seed}: ${JSON.stringify(r)}`);
    if (!r.ok) continue;
    assert.equal(r.record.snapshot.fen, d.g.fen(), `seed ${seed}`);
    assert.equal(r.record.snapshot.pgn, d.g.pgn(), `seed ${seed}`);
    assert.deepEqual(r.record.snapshot.moves, d.g.history(), `seed ${seed}`);
    const moveActs = r.record.moves.filter((m) => m.type === 'move') as Array<{ move: string }>;
    assert.deepEqual(moveActs.map((m) => m.move), d.g.history(), `seed ${seed}: moves are stored as SAN`);
    assert.deepEqual(r.record.snapshot.clocks, d.clocks, `seed ${seed}`);
    if (r.record.snapshot.result) ended++;
    if (r.record.snapshot.result?.reason === 'timeout') flagged++;
  }
  assert.ok(ended > 15, `only ${ended} matches ended`);
  assert.ok(flagged > 0, 'no flagged match was exercised');
});

test('every way a match ends gives the winner and the reason the server uses', () => {
  const m = (san: string, elapsedMs = 1000): ChessAction => ({ type: 'move', move: san, elapsedMs });
  const rec = (acts: ChessAction[], cfg?: unknown) => { const r = buildMatchRecord({ config: cfg }, acts); assert.ok(r.ok, JSON.stringify(r)); return (r as { ok: true; record: { snapshot: { result: unknown; clocks: unknown } } }).record.snapshot; };
  assert.deepEqual(rec([m('f3'), m('e5'), m('g4'), m('Qh4#')]).result, { winner: 'black', reason: 'checkmate' });
  assert.deepEqual(rec([m('e4'), { type: 'resign', color: 'white' }]).result, { winner: 'black', reason: 'resignation' });
  assert.deepEqual(rec([m('e4'), { type: 'timeout' }]).result, { winner: 'white', reason: 'timeout' });
  assert.deepEqual(rec([m('e4'), { type: 'afk' }]).result, { winner: 'white', reason: 'afk_timeout' });
  assert.deepEqual(rec([m('e4'), m('e5'), { type: 'draw' }]).result, { winner: null, reason: 'draw by agreement' });
  assert.deepEqual(rec([{ type: 'leave', color: 'white' }]).result, { winner: 'black', reason: 'disconnect' });
  const flag = rec([m('e4', 700_000)]);
  assert.deepEqual(flag.result, { winner: 'black', reason: 'timeout' });
  assert.deepEqual(flag.clocks, { white: 0, black: 600_000 });
  // a move that flags the clock loses on time even if it gives checkmate (the server checked the clock first)
  const mateOnFlag = rec([m('f3'), m('e5'), m('g4'), m('Qh4#', 700_000)]);
  assert.deepEqual(mateOnFlag.result, { winner: 'white', reason: 'timeout' });
});

test('repetition: a draw by default (threefold), and never when the match turns it off', () => {
  const shuffle: ChessAction[] = ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8'].map((s) => ({ type: 'move', move: s, elapsedMs: 100 }));
  const byDefault = buildMatchRecord({}, shuffle);
  assert.ok(byDefault.ok);
  assert.deepEqual(byDefault.ok && byDefault.record.snapshot.result, { winner: null, reason: 'draw' });
  const off = buildMatchRecord({ config: { repetition: false } }, shuffle);
  assert.ok(off.ok && off.record.snapshot.result === null);
  // the move that makes the third occurrence is the last one the match accepts
  const more = buildMatchRecord({}, [...shuffle, { type: 'move', move: 'Nf3', elapsedMs: 100 }]);
  assert.deepEqual(more, { ok: false, reason: 'game_over', at: 8 });
});

test('an illegal action gives its reason and index; anything after the end is game_over; the null move is refused', () => {
  const ok: ChessAction = { type: 'move', move: 'e4', elapsedMs: 10 };
  assert.deepEqual(buildMatchRecord({}, [ok, { type: 'move', move: 'e4', elapsedMs: 10 }]), { ok: false, reason: 'invalid_move', at: 1 });
  assert.deepEqual(buildMatchRecord({}, [ok, { type: 'move', move: '--', elapsedMs: 10 }]), { ok: false, reason: 'invalid_move', at: 1 });
  assert.deepEqual(buildMatchRecord({}, [ok, { type: 'bogus' } as never]), { ok: false, reason: 'bad_action', at: 1 });
  assert.deepEqual(buildMatchRecord({}, [ok, { type: 'resign', color: 'x' } as never]), { ok: false, reason: 'bad_action', at: 1 });
  assert.deepEqual(buildMatchRecord({}, [{ type: 'resign', color: 'white' }, ok]), { ok: false, reason: 'game_over', at: 1 });
  assert.deepEqual(buildMatchRecord({}, [{ type: 'move', move: 'e4' } as never]), { ok: false, reason: 'bad_action', at: 0 });
});

test('garbage never throws', () => {
  const rnd = lcg(9);
  const junk: unknown[] = [null, undefined, 5, 'x', [], {}, { type: 'move' }, { type: 'move', move: {}, elapsedMs: 1 }, { type: 'resign' }, { type: 'leave', color: 7 }, { type: 'timeout', extra: 1 }];
  for (let i = 0; i < 200; i++) {
    const r = buildMatchRecord({ config: junk[Math.floor(rnd() * junk.length)] }, [junk[Math.floor(rnd() * junk.length)] as never]);
    assert.equal(typeof r.ok, 'boolean');
  }
});

test('the input is not mutated, the record survives JSON, and rebuilding from the record gives the same record', () => {
  const d = driven(21, { initialMs: 120_000, incrementMs: 500 });
  const setup = deepFreeze({ config: { initialMs: 120_000, incrementMs: 500 } });
  const moves = deepFreeze(JSON.parse(JSON.stringify(d.actions)) as ChessAction[]);
  const r = buildMatchRecord(setup, moves);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(JSON.parse(JSON.stringify(r.record)), r.record);
  const again = buildMatchRecord(r.record.setup, r.record.moves);
  assert.ok(again.ok);
  if (again.ok) assert.deepEqual(again.record, r.record);
});

test('extra fields on an action are not kept in the record', () => {
  const r = buildMatchRecord({}, [{ type: 'move', move: 'e4', elapsedMs: 10, junk: 'x' } as never, { type: 'resign', color: 'black', also: 1 } as never]);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.record.moves, [{ type: 'move', move: 'e4', elapsedMs: 10 }, { type: 'resign', color: 'black' }]);
});
