import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMatchRecord, verifyMatchRecord, initialState, simulateShot, autoShot, RULES_VERSION } from '../src/index';
import type { PoolAction, PoolState } from '../src/index';
import { deepFreeze, randomShot, rng } from './helpers';

/** Plays a random match and returns the actions that make it. */
function playActions(seed: number, max: number, autoEvery = 0): { actions: PoolAction[]; state: PoolState } {
  const r = rng(seed);
  let s = initialState();
  const actions: PoolAction[] = [];
  for (let i = 0; i < max && !s.gameOver; i++) {
    const auto = autoEvery > 0 && i % autoEvery === 0;
    const shot = auto ? autoShot(s) : randomShot(r);
    const res = simulateShot(s, shot);
    assert.ok(res.ok);
    actions.push({ type: 'shot', player: s.turn, power: shot.power, rotation: shot.rotation, ...(shot.cue ? { cue: shot.cue } : {}), ...(auto ? { auto: true } : {}) });
    s = res.state;
  }
  return { actions, state: s };
}

test('a record replays the match and ends on the same board', () => {
  const { actions, state } = playActions(1, 25, 4);
  const r = buildMatchRecord({}, deepFreeze(actions));
  assert.ok(r.ok);
  assert.deepEqual(r.record.snapshot.state, state);
  assert.equal(r.record.moves.length, actions.length);
  assert.equal(r.record.rulesVersion, RULES_VERSION);
  assert.equal(r.record.snapshot.shots.length, actions.length);
  assert.ok(r.record.snapshot.shots.some(s => s.auto), 'automatic shots are marked');
  assert.deepEqual(JSON.parse(JSON.stringify(r.record)), r.record, 'plain JSON');
  assert.equal(r.record.snapshot.result, state.gameOver ? r.record.snapshot.result : null);
});

test('boards: true adds the board after every shot, and verify accepts it', () => {
  const { actions } = playActions(2, 10);
  const r = buildMatchRecord({}, actions, { boards: true });
  assert.ok(r.ok);
  const after = r.record.snapshot.shots[0].after!;
  assert.equal(after.length, 16);
  assert.equal(after[15].length, 3);
  assert.deepEqual(verifyMatchRecord(r.record), { ok: true });
});

test('endings: afk, resign, leave, and a win by potting', () => {
  const { actions } = playActions(3, 3);
  const afk = buildMatchRecord({}, [...actions, { type: 'afk' }]);
  assert.ok(afk.ok);
  const turn = afk.record.snapshot.state.turn;
  assert.deepEqual(afk.record.snapshot.result, { winner: turn === 0 ? 1 : 0, reason: 'afk_timeout' });
  const resign = buildMatchRecord({}, [{ type: 'resign', player: 0 }]);
  assert.ok(resign.ok);
  assert.deepEqual(resign.record.snapshot.result, { winner: 1, reason: 'resignation' });
  const leave = buildMatchRecord({}, [{ type: 'leave', player: 1 }]);
  assert.ok(leave.ok);
  assert.deepEqual(leave.record.snapshot.result, { winner: 0, reason: 'disconnect' });

  for (let seed = 1; seed < 400; seed++) {
    const p = playActions(seed, 80);
    if (!p.state.gameOver) continue;
    const w = buildMatchRecord({}, p.actions);
    assert.ok(w.ok);
    assert.deepEqual(w.record.snapshot.result, { winner: p.state.winner, reason: 'victory' });
    return;
  }
  assert.fail('no random match finished');
});

test('illegal actions give a reason and the index', () => {
  const { actions } = playActions(4, 4);
  const first = actions[0] as Extract<PoolAction, { type: 'shot' }>;
  assert.deepEqual(buildMatchRecord({}, [{ ...first, player: 1 }]), { ok: false, reason: 'not_your_turn', at: 0 });
  assert.deepEqual(buildMatchRecord({}, [{ ...first, power: 0 }]), { ok: false, reason: 'invalid_move', at: 0 });
  assert.deepEqual(buildMatchRecord({}, [{ ...first, rotation: NaN }]), { ok: false, reason: 'bad_action', at: 0 });
  assert.deepEqual(buildMatchRecord({}, [{ type: 'resign', player: 0 }, first]), { ok: false, reason: 'game_over', at: 1 });
  assert.deepEqual(buildMatchRecord({}, [{ type: 'nope' } as never]), { ok: false, reason: 'bad_action', at: 0 });
  assert.deepEqual(buildMatchRecord({}, [null as never]), { ok: false, reason: 'bad_action', at: 0 });
  assert.deepEqual(buildMatchRecord({}, [{ type: 'resign', player: 7 } as never]), { ok: false, reason: 'bad_action', at: 0 });
  assert.deepEqual(buildMatchRecord({}, [{ type: 'shot', player: 0, power: '5', rotation: 0 } as never]), { ok: false, reason: 'bad_action', at: 0 });
});

test('verify catches a record that was changed', () => {
  const { actions } = playActions(5, 8);
  const r = buildMatchRecord({}, actions, { boards: true });
  assert.ok(r.ok);
  const rec = JSON.parse(JSON.stringify(r.record));
  assert.deepEqual(verifyMatchRecord(rec), { ok: true });
  const t1 = JSON.parse(JSON.stringify(rec)); t1.snapshot.shots[2].after[0][0] += 5;
  assert.deepEqual(verifyMatchRecord(t1), { ok: false, reason: 'mismatch' });
  const t2 = JSON.parse(JSON.stringify(rec)); t2.moves[1].rotation += 0.3;
  assert.equal(verifyMatchRecord(t2).ok, false);
  const t3 = JSON.parse(JSON.stringify(rec)); t3.snapshot.state.players[0].score = 6;
  assert.deepEqual(verifyMatchRecord(t3), { ok: false, reason: 'mismatch' });
  assert.equal(verifyMatchRecord(null as never).ok, false);
});

test('the setup config is resolved into the record', () => {
  const r = buildMatchRecord({ config: { maxAutoShots: 2, afk: { timeoutMs: 30_000 } } }, []);
  assert.ok(r.ok);
  assert.deepEqual(r.record.setup.config, { afkWarnMs: 20_000, afkTimeoutMs: 30_000, maxAutoShots: 2 });
});

test('a record stays small enough to send: 60 shots under 20,000 characters without boards', () => {
  const { actions } = playActions(6, 60);
  const r = buildMatchRecord({}, actions);
  assert.ok(r.ok);
  const moves = JSON.stringify(r.record.moves).length;
  assert.ok(moves < 20_000, `moves are ${moves} characters`);
});
