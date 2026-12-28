import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterMove, resolveChessConfig, startClocks } from '../src/index';

test('clocks start equal at the configured time', () => {
  assert.deepEqual(startClocks(resolveChessConfig()), { white: 600_000, black: 600_000 });
  assert.deepEqual(startClocks(resolveChessConfig({ initialMs: 60_000 })), { white: 60_000, black: 60_000 });
});

test('a move takes its time off the mover\'s clock only (the original arithmetic), and the increment is added when there is one', () => {
  const c = { white: 100_000, black: 100_000 };
  assert.deepEqual(afterMove(c, 'white', 4_000, { incrementMs: 0 }), { clocks: { white: 96_000, black: 100_000 }, flagged: false });
  assert.deepEqual(afterMove(c, 'black', 4_000, { incrementMs: 2_000 }), { clocks: { white: 100_000, black: 98_000 }, flagged: false });
  assert.deepEqual(afterMove(c, 'white', 0, { incrementMs: 0 }).clocks, c);
});

test('a move that takes all the time flags (and gets no increment); negative or odd elapsed times are treated as zero', () => {
  const c = { white: 5_000, black: 5_000 };
  assert.deepEqual(afterMove(c, 'white', 5_000, { incrementMs: 3_000 }), { clocks: { white: 0, black: 5_000 }, flagged: true });
  assert.deepEqual(afterMove(c, 'white', 9_999_999, { incrementMs: 0 }), { clocks: { white: 0, black: 5_000 }, flagged: true });
  assert.deepEqual(afterMove(c, 'white', -50, { incrementMs: 0 }).clocks, c);
});

test('the input is not changed', () => {
  const c = Object.freeze({ white: 10_000, black: 10_000 });
  const r = afterMove(c, 'white', 1000, { incrementMs: 0 });
  assert.notEqual(r.clocks, c);
  assert.deepEqual(c, { white: 10_000, black: 10_000 });
});
