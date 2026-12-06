import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Archery, applyReady, applyShot, applyTimeout, createMatch, fromWire, isArcheryState, removePlayer, status, toWire,
} from '../src/index';
import type { ArcheryState, ShotInput } from '../src/index';
import { mk, playTurn } from './helpers';

const bad: ShotInput = { bowId: 'recurve', arrowId: 'wood', yawDeg: 0, pitchDeg: 0, draw: 1, holdMs: 0 };

test('createMatch: validation and first state', () => {
  assert.deepEqual(createMatch(['a', 'a'], { seed: 1, nowMs: 0 }), { ok: false, reason: 'bad_input' });
  assert.deepEqual(createMatch(['a', ''], { seed: 1, nowMs: 0 }), { ok: false, reason: 'bad_input' });
  assert.deepEqual(createMatch(['a', 'b'], { seed: 1.5, nowMs: 0 }), { ok: false, reason: 'bad_input' });
  const r = createMatch(['a', 'b'], { seed: 1, nowMs: 100, config: { ends: 3, junk: 5, minPauseMs: 'x' } });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.state.config.ends, 3);
  assert.equal(r.state.config.minPauseMs, 2000);
  assert.equal(r.state.phase, 'awaiting_ready');
  assert.equal(r.events[0]!.type, 'end_started');
  const st = status(r.state);
  assert.equal(st.readyAvailableAt, 2100);
  assert.equal(st.readyDeadline, 10100);
  assert.equal(st.shotDeadline, null);
});

test('ready: too_early, not_your_turn, wrong_phase', () => {
  const s = mk();
  assert.deepEqual(applyReady(s, 'b', 5000), { ok: false, reason: 'not_your_turn' });
  assert.deepEqual(applyReady(s, 'zzz', 5000), { ok: false, reason: 'not_your_turn' });
  assert.deepEqual(applyReady(s, 'a', 1999), { ok: false, reason: 'too_early' });
  const r = applyReady(s, 'a', 2000);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.state.phase, 'aiming');
  assert.equal(status(r.state).shotDeadline, 2000 + 30000);
  assert.deepEqual(applyReady(r.state, 'a', 5000), { ok: false, reason: 'wrong_phase' });
  assert.equal(s.phase, 'awaiting_ready', 'input state is never changed');
});

test('shot: wrong phase before ready, wrong player, bad input leaves state untouched', () => {
  const s = mk();
  assert.deepEqual(applyShot(s, 'a', bad, { nowMs: 3000, secretSeed: 1 }), { ok: false, reason: 'wrong_phase' });
  const r = applyReady(s, 'a', 2000);
  if (!r.ok) throw new Error();
  const before = JSON.stringify(r.state);
  assert.deepEqual(applyShot(r.state, 'b', bad, { nowMs: 3000, secretSeed: 1 }), { ok: false, reason: 'not_your_turn' });
  assert.deepEqual(applyShot(r.state, 'a', { ...bad, bowId: 'x' }, { nowMs: 3000, secretSeed: 1 }), { ok: false, reason: 'bad_equipment' });
  assert.deepEqual(applyShot(r.state, 'a', { ...bad, draw: 0.1 }, { nowMs: 3000, secretSeed: 1 }), { ok: false, reason: 'draw_too_low' });
  assert.deepEqual(applyShot(r.state, 'a', { ...bad, yawDeg: 99 }, { nowMs: 3000, secretSeed: 1 }), { ok: false, reason: 'bad_input' });
  assert.deepEqual(applyShot(r.state, 'a', bad, { nowMs: 3000, secretSeed: 1.5 }), { ok: false, reason: 'bad_input' });
  assert.equal(JSON.stringify(r.state), before);
});

test('holdMs is capped by the time the server saw', () => {
  const s = mk();
  const r = applyReady(s, 'a', 2000);
  if (!r.ok) throw new Error();
  const r2 = applyShot(r.state, 'a', { ...bad, holdMs: 7000 }, { nowMs: 3000, secretSeed: 1 });
  assert.ok(r2.ok);
  if (!r2.ok) return;
  assert.equal(r2.state.history[0]!.input.holdMs, 1250);
});

test('turn order inside an end and across ends (first shooter alternates)', () => {
  let s = mk({ ends: 3 }); let t = 0;
  const order: string[] = [];
  for (let i = 0; i < 4; i++) { order.push(s.players[s.turn]); const r = playTurn(s, t); s = r.state; t = r.t; }
  assert.deepEqual(order, ['a', 'b', 'b', 'a']);
  assert.equal(s.end, 2);
});

test('perfect play: full match ends by score or goes to a shoot-out, and every action is accepted', () => {
  let s = mk({ ends: 2 }); let t = 0; let n = 0;
  const seen = new Set<string>();
  while (s.phase !== 'resolved' && n++ < 200) {
    const r = playTurn(s, t, n); s = r.state; t = r.t;
    for (const e of r.events) seen.add(e.type);
  }
  assert.equal(s.phase, 'resolved');
  assert.ok(['end_started', 'ready', 'shot_resolved', 'end_over', 'match_over'].every((k) => seen.has(k)));
  assert.ok(s.endReason === 'score' || s.endReason === 'safety');
  assert.equal(s.endHistory.length, s.end + 1);
  assert.equal(s.scores[0], s.history.filter((h) => h.player === 'a').reduce((x, h) => x + h.result.points, 0));
  assert.deepEqual(applyReady(s, 'a', t + 5000), { ok: false, reason: 'game_over' });
  assert.deepEqual(applyShot(s, 'a', bad, { nowMs: t, secretSeed: 1 }), { ok: false, reason: 'game_over' });
  assert.deepEqual(applyTimeout(s, 'shot', t), { ok: false, reason: 'game_over' });
  assert.deepEqual(removePlayer(s, 'a'), { ok: false, reason: 'game_over' });
});

test('regulation end decides by score: higher total wins', () => {
  // player a plays perfectly, player b autoshots once (0 points) each end -> a wins after 1 end
  let s = mk({ ends: 1, maxAutoShots: 5 });
  const r1 = playTurn(s, 0); s = r1.state;
  const rr = applyReady(s, 'b', r1.t + 2000); if (!rr.ok) throw new Error();
  const to = applyTimeout(rr.state, 'shot', r1.t + 40000);
  assert.ok(to.ok);
  if (!to.ok) return;
  assert.equal(to.state.phase, 'resolved');
  assert.equal(to.state.winner, 'a');
  assert.equal(to.state.endReason, 'score');
  assert.equal(to.state.scores[1], 0);
  const types = to.events.map((e) => e.type);
  assert.deepEqual(types, ['shot_resolved', 'end_over', 'match_over', 'autoshot']);
});

test('tie after regulation goes to a shoot-out with harder scenes, then a decision', () => {
  // both players autoshot every arrow (0-0) until shoot-out safety
  let s = mk({ ends: 1, maxAutoShots: 10, shootOutMaxEnds: 3 }); let t = 0;
  const diffs: number[] = [];
  let guard = 0;
  while (s.phase !== 'resolved' && guard++ < 50) {
    diffs.push(s.scene.difficulty);
    const rr = applyReady(s, s.players[s.turn], t + 2000); if (!rr.ok) throw new Error();
    const to = applyTimeout(rr.state, 'shot', t + 40000); if (!to.ok) throw new Error();
    s = to.state; t += 40000;
  }
  assert.equal(s.endReason, 'safety');
  assert.equal(s.winner, null);
  assert.equal(status(s).draw, true);
  assert.equal(s.end, 3);
  assert.deepEqual([...new Set(diffs)], [0, 1, 2, 3]);
});

test('shoot-out: first extra end with a different result decides', () => {
  let s = mk({ ends: 1, maxAutoShots: 10 }); let t = 0;
  // end 0: both autoshot (0-0)
  for (let i = 0; i < 2; i++) {
    const rr = applyReady(s, s.players[s.turn], t + 2000); if (!rr.ok) throw new Error();
    const to = applyTimeout(rr.state, 'shot', t + 40000); if (!to.ok) throw new Error();
    s = to.state; t += 40000;
  }
  assert.equal(s.phase, 'awaiting_ready');
  assert.equal(s.end, 1);
  assert.equal(s.players[s.turn], 'b', 'first shooter alternates');
  // end 1: b autoshots, a plays a perfect shot -> a wins
  let rr = applyReady(s, 'b', t + 2000); if (!rr.ok) throw new Error();
  let to = applyTimeout(rr.state, 'shot', t + 40000); if (!to.ok) throw new Error();
  s = to.state; t += 40000;
  const p = playTurn(s, t); s = p.state;
  assert.equal(s.winner, 'a');
  assert.equal(s.endReason, 'score');
});

test('ready timeout starts aiming with no penalty; shot timeout fires a dud', () => {
  const s = mk();
  assert.deepEqual(applyTimeout(s, 'shot', 20000), { ok: false, reason: 'wrong_phase' });
  const r = applyTimeout(s, 'ready', 12000);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.state.phase, 'aiming');
  assert.deepEqual(r.events, [{ type: 'ready', player: 'a', auto: true }]);
  assert.deepEqual(applyTimeout(r.state, 'ready', 13000), { ok: false, reason: 'wrong_phase' });
  const d = applyTimeout(r.state, 'shot', 50000);
  assert.ok(d.ok);
  if (!d.ok) return;
  assert.equal(d.state.history[0]!.auto, true);
  assert.equal(d.state.history[0]!.result.outcome, 'low');
  assert.equal(d.state.autoShots[0], 1);
  assert.deepEqual(applyTimeout(d.state, 'nope' as any, 1), { ok: false, reason: 'bad_input' });
});

test('autoshots forfeit at the limit; a real shot resets the count', () => {
  let s = mk({ maxAutoShots: 2, ends: 6 }); let t = 0;
  const dud = () => {
    const rr = applyReady(s, s.players[s.turn], t + 2000); if (!rr.ok) throw new Error();
    const to = applyTimeout(rr.state, 'shot', t + 40000); if (!to.ok) throw new Error();
    t += 40000; return to;
  };
  let r = dud(); s = r.state; // a: auto 1
  const pb = playTurn(s, t); s = pb.state; t = pb.t; // b real shot
  r = dud(); s = r.state; // b? end 1 first is b -> b dud
  assert.equal(s.autoShots[1], 1);
  const pa = playTurn(s, t); s = pa.state; t = pa.t; // a real
  assert.equal(s.autoShots[0], 0, 'a real shot resets a');
  // end 2: a first. a dud (1), b real (resets)
  r = dud(); s = r.state;
  assert.equal(s.autoShots[0], 1);
  const pb2 = playTurn(s, t); s = pb2.state; t = pb2.t;
  // end 3: b first and plays for real, then a duds again: a is at 2 in a row -> forfeit
  const pb3 = playTurn(s, t); s = pb3.state; t = pb3.t;
  r = dud(); s = r.state;
  assert.equal(s.autoShots[0], 2);
  assert.equal(s.phase, 'resolved');
  assert.equal(s.winner, 'b');
  assert.equal(s.endReason, 'forfeit');
  assert.ok(r.events.some((e) => e.type === 'forfeit' && e.player === 'a' && e.why === 'autoshots'));
  assert.equal(r.events.at(-1)!.type, 'match_over');
});

test('removePlayer: the other player wins; unknown player rejected', () => {
  const s = mk();
  assert.deepEqual(removePlayer(s, 'zed'), { ok: false, reason: 'bad_input' });
  const r = removePlayer(s, 'b');
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.state.winner, 'a');
  assert.deepEqual(r.events.map((e) => e.type), ['forfeit', 'match_over']);
});

test('wind is shared inside an end and changes between ends', () => {
  let s = mk({ ends: 4 }); const w0 = s.scene.wind;
  const p = playTurn(s, 0); s = p.state;
  assert.deepEqual(s.scene.wind, w0);
  const p2 = playTurn(s, p.t); s = p2.state;
  assert.notDeepEqual(s.scene.wind, w0);
});

test('wire round trip, and junk is rejected', () => {
  let s = mk(); const p = playTurn(s, 0); s = p.state;
  const w = JSON.parse(JSON.stringify(toWire(s)));
  assert.deepEqual(fromWire(w), s);
  assert.equal(isArcheryState(w), true);
  for (const junk of [null, 5, {}, { v: 2 }, { ...w, players: ['a'] }, { ...w, phase: 'x' }, { ...w, scores: 3 }]) assert.equal(fromWire(junk), null);
  const g = Archery.fromWire(w)!;
  assert.deepEqual(g.status(), status(s));
});

test('Archery class mirrors the functions', () => {
  const { game, events } = Archery.create(['a', 'b'], { seed: 3, nowMs: 0 });
  assert.equal(events[0]!.type, 'end_started');
  assert.deepEqual(game.ready('b', 5000), { ok: false, reason: 'not_your_turn' });
  assert.equal(game.ready('a', 5000).ok, true);
  assert.equal(game.state.phase, 'aiming');
  assert.equal(game.timeout('shot', 60000).ok, true);
  assert.equal(game.state.turn, 1);
  assert.throws(() => Archery.create(['a', 'a'], { seed: 1, nowMs: 0 }), RangeError);
});

test('seeded random garbage never throws and never corrupts a state', () => {
  let s: ArcheryState = mk({ ends: 2 }); let t = 0;
  let x = 12345;
  const rnd = () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return x / 4294967296; };
  for (let i = 0; i < 400 && s.phase !== 'resolved'; i++) {
    const pick = Math.floor(rnd() * 5); const who = rnd() < 0.7 ? s.players[s.turn] : 'x';
    t += Math.floor(rnd() * 5000);
    const before = JSON.stringify(s);
    let r;
    if (pick === 0) r = applyReady(s, who, t);
    else if (pick === 1) r = applyTimeout(s, rnd() < 0.5 ? 'ready' : 'shot', t);
    else r = applyShot(s, who, { bowId: 'compound', arrowId: 'carbon', yawDeg: rnd() * 6 - 3, pitchDeg: rnd() * 10, draw: rnd(), holdMs: rnd() * 3000 }, { nowMs: t, secretSeed: Math.floor(rnd() * 1e9) });
    if (r.ok) { s = r.state; assert.ok(isArcheryState(s)); } else assert.equal(JSON.stringify(s), before);
  }
});
