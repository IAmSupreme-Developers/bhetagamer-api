import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyReady, applyShot, applyTimeout, buildMatchRecord, compactState, createMatch, removePlayer, status, RULES_VERSION,
} from '../src/index';
import type { ArcheryAction, ArcheryState, ShotInput } from '../src/index';
import { suggestedAim } from '../src/index';

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o as object)) deepFreeze(v); }
  return o;
}

interface Played { setup: { players: [string, string]; seed: number; nowMs: number; config?: unknown }; actions: ArcheryAction[]; final: ArcheryState }

/** Plays a whole match straight on the package, logging every action the way the server does. A mix of normal shots, timeouts and a leaver. */
function play(seed: number, config: unknown = { ends: 2, minPauseMs: 500 }, leaveAt = -1): Played {
  const rnd = lcg(seed);
  const players: [string, string] = ['p1', 'p2'];
  const nowMs = 1_000_000 + Math.floor(rnd() * 1000);
  const created = createMatch(players, { seed, nowMs, config });
  if (!created.ok) throw new Error('create');
  let s = created.state;
  const actions: ArcheryAction[] = [];
  let t = nowMs;
  for (let step = 0; step < 400 && s.phase !== 'resolved'; step++) {
    const pid = s.players[s.turn];
    if (step === leaveAt) {
      const r = removePlayer(s, pid); if (!r.ok) throw new Error('leave'); s = r.state; actions.push({ type: 'leave', playerId: pid }); break;
    }
    if (s.phase === 'awaiting_ready') {
      if (rnd() < 0.15) {
        t = status(s).readyDeadline!;
        const r = applyTimeout(s, 'ready', t); if (!r.ok) throw new Error('ready timeout ' + r.reason);
        s = r.state; actions.push({ type: 'timeout', kind: 'ready', nowMs: t });
      } else {
        t += s.config.minPauseMs + Math.floor(rnd() * 400);
        const r = applyReady(s, pid, t); if (!r.ok) throw new Error('ready ' + r.reason);
        s = r.state; actions.push({ type: 'ready', playerId: pid, nowMs: t });
      }
    } else if (rnd() < 0.12) {
      t = status(s).shotDeadline!;
      const r = applyTimeout(s, 'shot', t); if (!r.ok) throw new Error('shot timeout ' + r.reason);
      s = r.state; actions.push({ type: 'timeout', kind: 'shot', nowMs: t });
    } else {
      const bowId = rnd() < 0.5 ? 'compound' : 'recurve', arrowId = rnd() < 0.5 ? 'carbon' : 'aluminium';
      const aim = suggestedAim(s.scene, bowId, arrowId, 1);
      const jitter = () => (rnd() - 0.5) * 2;
      const input: ShotInput = {
        bowId, arrowId, yawDeg: (aim ? aim.yawDeg : 0) + jitter() * 0.4, pitchDeg: (aim ? aim.pitchDeg : 0) + jitter() * 0.4,
        draw: 0.5 + rnd() * 0.5, holdMs: Math.floor(rnd() * 1500),
      };
      t += 1500 + Math.floor(rnd() * 3000);
      const secretSeed = Math.floor(rnd() * 4294967296) >>> 0;
      const r = applyShot(s, pid, input, { nowMs: t, secretSeed });
      if (!r.ok) { t = status(s).shotDeadline! - 1; continue; }
      s = r.state;
      const used = (r.events.find((e) => e.type === 'shot_resolved') as { input: ShotInput }).input;
      actions.push({ type: 'shot', playerId: pid, nowMs: t, secretSeed, input: used });
    }
  }
  return { setup: { players, seed, nowMs, config }, actions, final: s };
}

test('a fresh match records with no moves and a snapshot equal to the start', () => {
  const r = buildMatchRecord({ players: ['a', 'b'], seed: 7, nowMs: 5 }, []);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.record.moves, []);
  assert.equal(r.record.snapshot.phase, 'awaiting_ready');
  assert.equal(r.record.rulesVersion, RULES_VERSION);
  assert.equal(r.record.setup.config.ends, 6);
  assert.deepEqual(r.record.setup.players, ['a', 'b']);
});

test('a bad setup is refused, not thrown', () => {
  for (const setup of [null, { players: ['a', 'a'], seed: 1, nowMs: 0 }, { players: ['a'], seed: 1, nowMs: 0 }, { players: ['a', 'b'], seed: 1.5, nowMs: 0 }]) {
    const r = buildMatchRecord(setup as never, []);
    assert.deepEqual(r, { ok: false, reason: 'bad_setup', at: -1 });
  }
});

test('240 random matches: the record replays to the final state, without paths', () => {
  let resolved = 0, drawn = 0, forfeits = 0, shootouts = 0;
  for (let seed = 1; seed <= 240; seed++) {
    const g = play(seed, { ends: 1 + (seed % 3), minPauseMs: 500 }, seed % 7 === 0 ? 3 : -1);
    const r = buildMatchRecord(g.setup, g.actions);
    assert.equal(r.ok, true, `seed ${seed}`);
    if (!r.ok) continue;
    assert.deepEqual(r.record.snapshot, compactState(g.final), `seed ${seed}`);
    assert.deepEqual(r.record.moves, g.actions, `seed ${seed}`);
    for (const h of r.record.snapshot.history) assert.deepEqual(h.result.path, []);
    if (g.final.phase === 'resolved') resolved++;
    if (g.final.winner === null && g.final.phase === 'resolved') drawn++;
    if (g.final.endReason === 'forfeit') forfeits++;
    if (g.final.end >= g.final.config.ends) shootouts++;
  }
  assert.ok(resolved > 200, `only ${resolved} resolved`);
  assert.ok(forfeits > 10, `forfeits ${forfeits}`);
  assert.ok(shootouts > 0, 'no shoot-out was exercised');
  void drawn;
});

test('the snapshot is small enough for the tenant (a 6-end match stays under 20,000 characters)', () => {
  const g = play(99, { ends: 6, minPauseMs: 500 });
  const r = buildMatchRecord(g.setup, g.actions);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(JSON.stringify(r.record.snapshot).length < 20000, String(JSON.stringify(r.record.snapshot).length));
  assert.ok(JSON.stringify(r.record.moves).length < 20000, String(JSON.stringify(r.record.moves).length));
});

test('an illegal action gives the reason and its index', () => {
  const g = play(5);
  // ready before the pause is over
  const early: ArcheryAction[] = [{ type: 'ready', playerId: 'p1', nowMs: g.setup.nowMs + 1 }];
  assert.deepEqual(buildMatchRecord({ ...g.setup, config: { ...(g.setup.config as object), minPauseMs: 5000 } }, early), { ok: false, reason: 'too_early', at: 0 });
  // the wrong player
  const wrong: ArcheryAction[] = [{ type: 'ready', playerId: 'p2', nowMs: g.setup.nowMs + 9000 }];
  assert.deepEqual(buildMatchRecord(g.setup, wrong), { ok: false, reason: 'not_your_turn', at: 0 });
  // a shot with no ready
  const noReady: ArcheryAction[] = [{ type: 'shot', playerId: 'p1', nowMs: g.setup.nowMs + 9000, secretSeed: 1, input: { bowId: 'compound', arrowId: 'carbon', yawDeg: 0, pitchDeg: 1, draw: 1, holdMs: 100 } }];
  assert.deepEqual(buildMatchRecord(g.setup, noReady), { ok: false, reason: 'wrong_phase', at: 0 });
  // a good prefix then a bad one: the index is the bad one
  const prefixed = [...g.actions.slice(0, 3), { type: 'bogus' } as never];
  assert.deepEqual(buildMatchRecord(g.setup, prefixed), { ok: false, reason: 'bad_action', at: 3 });
  // a leaver who is not in the match
  assert.deepEqual(buildMatchRecord(g.setup, [{ type: 'leave', playerId: 'zed' }]), { ok: false, reason: 'bad_input', at: 0 });
});

test('anything after the end is refused with game_over', () => {
  const g = play(11);
  assert.equal(g.final.phase, 'resolved');
  const r = buildMatchRecord(g.setup, [...g.actions, { type: 'ready', playerId: 'p1', nowMs: 9_999_999 }]);
  assert.deepEqual(r, { ok: false, reason: 'game_over', at: g.actions.length });
});

test('garbage actions never throw', () => {
  const rnd = lcg(3);
  const junk: unknown[] = [null, undefined, 5, 'x', [], {}, { type: 'ready' }, { type: 'shot', playerId: 'p1' }, { type: 'timeout', kind: 'nope', nowMs: 1 }, { type: 'leave' }];
  for (let i = 0; i < 200; i++) {
    const a = junk[Math.floor(rnd() * junk.length)];
    const r = buildMatchRecord({ players: ['p1', 'p2'], seed: 1, nowMs: 0 }, [a as never]);
    assert.equal(r.ok, false);
  }
});

test('the input is not mutated, the record survives JSON, and its moves are copies', () => {
  const g = play(21);
  const setup = deepFreeze(JSON.parse(JSON.stringify(g.setup)));
  const moves = deepFreeze(JSON.parse(JSON.stringify(g.actions)) as ArcheryAction[]);
  const r = buildMatchRecord(setup, moves);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(JSON.parse(JSON.stringify(r.record)), r.record);
  assert.notEqual(r.record.moves[0], moves[0]);
  const shot = r.record.moves.find((m) => m.type === 'shot');
  const src = moves.find((m) => m.type === 'shot');
  if (shot && shot.type === 'shot' && src && src.type === 'shot') assert.notEqual(shot.input, src.input);
});

test('extra fields on an action are not kept in the record', () => {
  const g = play(8);
  const noisy = g.actions.map((a) => ({ ...a, extra: 'x' })) as ArcheryAction[];
  const r = buildMatchRecord(g.setup, noisy);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.record.moves, g.actions);
});

test('the setup keeps the full resolved config, and rebuilding from it gives the same record', () => {
  const g = play(33);
  const a = buildMatchRecord(g.setup, g.actions);
  assert.equal(a.ok, true);
  if (!a.ok) return;
  const b = buildMatchRecord(a.record.setup, a.record.moves);
  assert.equal(b.ok, true);
  if (b.ok) assert.deepEqual(b.record, a.record);
});
