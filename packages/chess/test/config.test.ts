import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG_BOUNDS, DEFAULT_CONFIG, resolveChessConfig } from '../src/index';
import { lcg } from './helpers';

test('the defaults are the numbers the server has always used (10 minutes, AFK warning at 60 s and forfeit at 90 s, no increment, no auto move), and threefold repetition is a draw (on by default since 0.2.0)', () => {
  assert.deepEqual(resolveChessConfig(), { initialMs: 600_000, incrementMs: 0, afkWarnMs: 60_000, afkTimeoutMs: 90_000, maxAutoMoves: 0, repetition: true });
  assert.deepEqual(resolveChessConfig(undefined), DEFAULT_CONFIG);
  assert.deepEqual(resolveChessConfig(null, null), DEFAULT_CONFIG);
});

test('a tenant can set the clock, the increment, the AFK times, the auto moves and repetition', () => {
  const c = resolveChessConfig({ initialMs: 180_000, incrementMs: 2000, maxAutoMoves: 3, repetition: true, afk: { warnMs: 20_000, timeoutMs: 30_000 } });
  assert.deepEqual(c, { initialMs: 180_000, incrementMs: 2000, afkWarnMs: 20_000, afkTimeoutMs: 30_000, maxAutoMoves: 3, repetition: true });
});

test('everything is cut to the bounds; the warning always fits before the timeout', () => {
  const lo = resolveChessConfig({ initialMs: 1, incrementMs: -5, maxAutoMoves: -1, afk: { timeoutMs: 1, warnMs: 1 } });
  assert.equal(lo.initialMs, CONFIG_BOUNDS.initialMs[0]);
  assert.equal(lo.incrementMs, 0);
  assert.equal(lo.maxAutoMoves, 0);
  assert.equal(lo.afkTimeoutMs, CONFIG_BOUNDS.afkTimeoutMs[0]);
  assert.ok(lo.afkWarnMs >= CONFIG_BOUNDS.warnMarginMs && lo.afkWarnMs <= lo.afkTimeoutMs - CONFIG_BOUNDS.warnMarginMs);
  const hi = resolveChessConfig({ initialMs: 1e12, incrementMs: 1e12, maxAutoMoves: 99, afk: { timeoutMs: 1e12, warnMs: 1e12 } });
  assert.equal(hi.initialMs, CONFIG_BOUNDS.initialMs[1]);
  assert.equal(hi.incrementMs, CONFIG_BOUNDS.incrementMs[1]);
  assert.equal(hi.maxAutoMoves, CONFIG_BOUNDS.maxAutoMoves[1]);
  assert.equal(hi.afkTimeoutMs, CONFIG_BOUNDS.afkTimeoutMs[1]);
  assert.equal(hi.afkWarnMs, hi.afkTimeoutMs - CONFIG_BOUNDS.warnMarginMs);
});

test('the AFK numbers: gameRules.afk, then the shared afkConfig (scaled), then the defaults', () => {
  assert.deepEqual(
    [resolveChessConfig({}, { timeoutMs: 40_000, warnMs: 30_000 }).afkTimeoutMs, resolveChessConfig({}, { timeoutMs: 40_000, warnMs: 30_000 }).afkWarnMs], [40_000, 30_000]);
  const both = resolveChessConfig({ afk: { timeoutMs: 20_000 } }, { timeoutMs: 40_000, warnMs: 30_000 });
  assert.equal(both.afkTimeoutMs, 20_000, 'the game rule wins');
  assert.equal(both.afkWarnMs, 15_000, 'the warning keeps the shared ratio (3/4) of the timeout in force');
  assert.equal(resolveChessConfig({ afk: { warnMs: 10_000 } }).afkWarnMs, 10_000);
});

test('junk is ignored one field at a time and never throws', () => {
  const rnd = lcg(5);
  const junk: unknown[] = [null, undefined, 'x', 7, NaN, Infinity, -Infinity, {}, [], true, () => 1, { afk: 'no' }, { afk: [] }, { initialMs: 'soon' }];
  for (let i = 0; i < 300; i++) {
    const rules: Record<string, unknown> = {};
    for (const k of ['initialMs', 'incrementMs', 'maxAutoMoves', 'repetition', 'afk']) if (rnd() < 0.7) rules[k] = junk[Math.floor(rnd() * junk.length)];
    const c = resolveChessConfig(junk[Math.floor(rnd() * junk.length)] ?? rules, junk[Math.floor(rnd() * junk.length)] as never);
    for (const v of [c.initialMs, c.incrementMs, c.afkWarnMs, c.afkTimeoutMs, c.maxAutoMoves]) assert.ok(Number.isFinite(v));
    assert.ok(c.afkWarnMs < c.afkTimeoutMs);
  }
  assert.equal(resolveChessConfig({ initialMs: 'soon', maxAutoMoves: 2 }).initialMs, DEFAULT_CONFIG.initialMs);
  assert.equal(resolveChessConfig({ initialMs: 'soon', maxAutoMoves: 2 }).maxAutoMoves, 2);
  assert.equal(resolveChessConfig({ repetition: 'no' }).repetition, true, 'only a real boolean changes it: junk keeps the default');
  assert.equal(resolveChessConfig({ repetition: 0 }).repetition, true);
  assert.equal(resolveChessConfig({ repetition: false }).repetition, false, 'a tenant can turn it off');
  assert.equal(resolveChessConfig({ repetition: true }).repetition, true);
});

test('the config of a match is plain JSON and resolving a resolved config changes nothing', () => {
  const c = resolveChessConfig({ initialMs: 90_000, incrementMs: 1000, maxAutoMoves: 2, repetition: true, afk: { timeoutMs: 25_000, warnMs: 12_000 } });
  assert.deepEqual(JSON.parse(JSON.stringify(c)), c);
  assert.deepEqual(resolveChessConfig(c), c);
});
