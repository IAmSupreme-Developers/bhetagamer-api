import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUDO_AFK_BOUNDS as B, afkFor, legacyLimits, resolveLudoAfk } from '../src/lib/games/ludo/afk';

const rules = (afk: object) => ({ afk });

test('no override, no shared afkConfig: Ludo’s own default, exactly the numbers it always had (15 s, warning at 11.25 s)', () => {
  const l = resolveLudoAfk(undefined, undefined);
  assert.deepEqual(l, { rollMs: 15_000, rollWarnMs: 11_250, moveMs: 15_000, moveWarnMs: 11_250, clamped: false });
});

test('the shared session afkConfig still works and applies to both actions, keeping its own warn ratio', () => {
  const l = resolveLudoAfk({ timeoutMs: 40_000, warnMs: 30_000 }, undefined);
  assert.deepEqual(l, { rollMs: 40_000, rollWarnMs: 30_000, moveMs: 40_000, moveWarnMs: 30_000, clamped: false });
});

test('per-action values: roll and move can differ, and the warning defaults to 75% of each', () => {
  const l = resolveLudoAfk(undefined, rules({ rollTimeoutMs: 20_000, moveTimeoutMs: 60_000 }));
  assert.deepEqual(l, { rollMs: 20_000, rollWarnMs: 15_000, moveMs: 60_000, moveWarnMs: 45_000, clamped: false });
});

test('precedence: gameRules.afk beats the shared afkConfig, per field; an unset field falls back to the shared value', () => {
  const l = resolveLudoAfk({ timeoutMs: 30_000, warnMs: 20_000 }, rules({ moveTimeoutMs: 90_000 }));
  assert.equal(l.rollMs, 30_000);
  assert.equal(l.rollWarnMs, 20_000);
  assert.equal(l.moveMs, 90_000);
  assert.equal(l.moveWarnMs, Math.round(90_000 * (20_000 / 30_000)));
});

test('explicit warnings are honoured', () => {
  const l = resolveLudoAfk(undefined, rules({ rollTimeoutMs: 30_000, rollWarnMs: 25_000, moveTimeoutMs: 30_000, moveWarnMs: 10_000 }));
  assert.equal(l.rollWarnMs, 25_000);
  assert.equal(l.moveWarnMs, 10_000);
  assert.equal(l.clamped, false);
});

test('the server maximum and minimum are enforced, and the tenant is told (clamped)', () => {
  const high = resolveLudoAfk(undefined, rules({ rollTimeoutMs: 10 * 60_000, moveTimeoutMs: 1_000 }));
  assert.equal(high.rollMs, B.maxMs);
  assert.equal(high.moveMs, B.minMs);
  assert.equal(high.clamped, true);
  assert.equal(resolveLudoAfk(undefined, rules({ rollTimeoutMs: B.maxMs })).clamped, false); // exactly at the bound is fine
  assert.equal(resolveLudoAfk(undefined, rules({ rollTimeoutMs: B.minMs })).clamped, false);
});

test('a warning is always inside the turn: after the start and before the timeout', () => {
  const l = resolveLudoAfk(undefined, rules({ rollTimeoutMs: 20_000, rollWarnMs: 99_999, moveTimeoutMs: 20_000, moveWarnMs: 10 }));
  assert.equal(l.rollWarnMs, 20_000 - B.warnMarginMs);
  assert.equal(l.moveWarnMs, B.warnMarginMs);
  assert.equal(l.clamped, true);
  for (const t of [5_000, 6_000, 300_000]) {
    const x = resolveLudoAfk(undefined, rules({ rollTimeoutMs: t }));
    assert.ok(x.rollWarnMs >= B.warnMarginMs && x.rollWarnMs <= t - B.warnMarginMs, String(t));
  }
});

test('malformed values are ignored one by one, never the whole override, and never throw', () => {
  const bad = [null, undefined, 'x', NaN, Infinity, -Infinity, {}, [], true];
  for (const v of bad) {
    const l = resolveLudoAfk(undefined, rules({ rollTimeoutMs: v, moveTimeoutMs: 45_000, rollWarnMs: v, moveWarnMs: v }));
    assert.equal(l.rollMs, B.defaultMs, String(v));
    assert.equal(l.moveMs, 45_000, String(v));
    assert.equal(l.clamped, false);
  }
  for (const g of [null, undefined, 'x', 5, [], { afk: null }, { afk: 'x' }, { afk: [] }, { other: 1 }]) {
    assert.deepEqual(resolveLudoAfk(undefined, g), resolveLudoAfk(undefined, undefined), JSON.stringify(g));
  }
  assert.doesNotThrow(() => resolveLudoAfk({ timeoutMs: NaN, warnMs: 0 } as any, 7));
  assert.equal(resolveLudoAfk({ timeoutMs: NaN, warnMs: 0 } as any, 7).rollMs, B.defaultMs);
  assert.equal(resolveLudoAfk({ timeoutMs: 0, warnMs: 0 }, undefined).rollMs, B.defaultMs);
});

test('fractional values are rounded, and unrelated gameRules keys are ignored (room for real Ludo rule overrides later)', () => {
  const l = resolveLudoAfk(undefined, { tokensPerPlayer: 2, afk: { rollTimeoutMs: 12_345.6 } });
  assert.equal(l.rollMs, 12_346);
  assert.ok(Number.isInteger(l.rollWarnMs));
});

test('legacy rooms (persisted before per-action limits) use their one pair for both actions', () => {
  assert.deepEqual(legacyLimits(15_000, 11_250), { rollMs: 15_000, rollWarnMs: 11_250, moveMs: 15_000, moveWarnMs: 11_250, clamped: false });
});

test('afkFor picks the pair startAfkTimer wants for each action', () => {
  const l = resolveLudoAfk(undefined, rules({ rollTimeoutMs: 20_000, moveTimeoutMs: 60_000 }));
  assert.deepEqual(afkFor(l, 'roll'), { timeoutMs: 20_000, warnMs: 15_000 });
  assert.deepEqual(afkFor(l, 'move'), { timeoutMs: 60_000, warnMs: 45_000 });
});

test('the bounds are the documented ones', () => {
  assert.deepEqual({ ...B }, { minMs: 5_000, maxMs: 300_000, defaultMs: 15_000, defaultWarnRatio: 0.75, warnMarginMs: 1_000 });
});
