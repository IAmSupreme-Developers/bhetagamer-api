import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePoolConfig, DEFAULT_CONFIG, CONFIG_BOUNDS } from '../src/index';

test('defaults are the numbers the server has always used', () => {
  assert.deepEqual(resolvePoolConfig(), { afkWarnMs: 60_000, afkTimeoutMs: 90_000, maxAutoShots: 0 });
  assert.deepEqual(resolvePoolConfig(undefined, null), DEFAULT_CONFIG);
  assert.deepEqual(resolvePoolConfig('x'), DEFAULT_CONFIG);
  assert.deepEqual(resolvePoolConfig([1, 2]), DEFAULT_CONFIG);
});

test('a tenant sets the timeout, the warning and the number of automatic shots', () => {
  assert.deepEqual(resolvePoolConfig({ maxAutoShots: 2, afk: { timeoutMs: 30_000, warnMs: 20_000 } }), { afkWarnMs: 20_000, afkTimeoutMs: 30_000, maxAutoShots: 2 });
});

test('the warning follows the timeout when only the timeout is set', () => {
  const c = resolvePoolConfig({ afk: { timeoutMs: 30_000 } });
  assert.equal(c.afkTimeoutMs, 30_000);
  assert.equal(c.afkWarnMs, 20_000); // 60/90 of it, like the default
});

test('values are cut to the bounds and rounded; junk is ignored on its own', () => {
  const B = CONFIG_BOUNDS;
  assert.equal(resolvePoolConfig({ afk: { timeoutMs: 1 } }).afkTimeoutMs, B.afkTimeoutMs[0]);
  assert.equal(resolvePoolConfig({ afk: { timeoutMs: 1e12 } }).afkTimeoutMs, B.afkTimeoutMs[1]);
  assert.equal(resolvePoolConfig({ maxAutoShots: 99 }).maxAutoShots, 10);
  assert.equal(resolvePoolConfig({ maxAutoShots: -3 }).maxAutoShots, 0);
  assert.equal(resolvePoolConfig({ maxAutoShots: 1.6 }).maxAutoShots, 2);
  const c = resolvePoolConfig({ maxAutoShots: 'two', afk: { timeoutMs: NaN, warnMs: 'soon' } });
  assert.deepEqual(c, DEFAULT_CONFIG);
  const w = resolvePoolConfig({ afk: { timeoutMs: 10_000, warnMs: 99_999 } });
  assert.equal(w.afkWarnMs, 9_000, 'the warning always comes before the timeout');
  assert.equal(resolvePoolConfig({ afk: { timeoutMs: 10_000, warnMs: 0 } }).afkWarnMs, 1_000);
});

test('the platform-wide afk config is used when gameRules does not say, and gameRules wins', () => {
  assert.deepEqual(resolvePoolConfig({}, { timeoutMs: 40_000, warnMs: 20_000 }), { afkWarnMs: 20_000, afkTimeoutMs: 40_000, maxAutoShots: 0 });
  assert.equal(resolvePoolConfig({ afk: { timeoutMs: 15_000 } }, { timeoutMs: 40_000, warnMs: 20_000 }).afkTimeoutMs, 15_000);
  assert.deepEqual(resolvePoolConfig({}, { timeoutMs: 0, warnMs: 0 }), DEFAULT_CONFIG);
});

test('resolving a resolved config changes nothing', () => {
  for (const g of [{}, { maxAutoShots: 3, afk: { timeoutMs: 12_345, warnMs: 5_000 } }, { afk: { timeoutMs: 9_000 } }]) {
    const once = resolvePoolConfig(g);
    assert.deepEqual(resolvePoolConfig(once), once);
  }
});
