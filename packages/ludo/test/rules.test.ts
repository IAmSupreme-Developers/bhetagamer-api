import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUDO_RULES, LUDO_RULES_CLASSIC, LUDO_RULES_FAST, LUDO_TIMINGS, LUDO_TIMINGS_FAST, toWireRules, resolveRules, RULES } from '../src/rules';
import * as ref from '../reference/rules';

test('presets deep-equal the reference once timings are merged back', () => {
  assert.deepEqual(toWireRules(LUDO_RULES), ref.LUDO_RULES);
  assert.deepEqual(toWireRules(LUDO_RULES_CLASSIC), ref.LUDO_RULES_CLASSIC);
  assert.deepEqual(toWireRules(LUDO_RULES_FAST, LUDO_TIMINGS_FAST), ref.LUDO_RULES_FAST);
});
test('presets do not share the safeSquares array', () => {
  assert.notEqual(LUDO_RULES.safeSquares, LUDO_RULES_CLASSIC.safeSquares);
  assert.notEqual(toWireRules(LUDO_RULES).safeSquares, LUDO_RULES.safeSquares);
});
test('LudoRules has no timing fields; LUDO_TIMINGS has exactly six', () => {
  assert.equal('rollAnimationMs' in LUDO_RULES, false);
  assert.equal(Object.keys(LUDO_TIMINGS).length, 6);
});
test('resolveRules forces boardSize and homeStraightLen, ignores bad values', () => {
  const r = resolveRules({ boardSize: 56, homeStraightLen: 4, sixesToStart: NaN, maxConsecutiveSixes: 5, stackBlocksPath: true } as any);
  assert.equal(r.boardSize, 52);
  assert.equal(r.homeStraightLen, 5);
  assert.equal(r.sixesToStart, 1);
  assert.equal(r.maxConsecutiveSixes, 5);
  assert.equal(r.stackBlocksPath, true);
  assert.deepEqual(resolveRules(), LUDO_RULES);
  assert.deepEqual(resolveRules({ safeSquares: 'x' } as any).safeSquares, LUDO_RULES.safeSquares);
});
test('RULES describes every rule key of LudoRules (the optional placesPaid is described but not in the defaults)', () => {
  assert.deepEqual(RULES.map(r => r.key).sort(), [...Object.keys(LUDO_RULES), 'placesPaid'].sort());
});

test('placesPaid: kept when it is a whole number from 1, left out for anything else, and never in the default rules or the wire rules', () => {
  for (const ok of [1, 2, 3, 4]) assert.equal(resolveRules({ placesPaid: ok } as never).placesPaid, ok);
  for (const bad of [0, -1, 1.5, NaN, Infinity, '2', null, undefined, true, {}]) {
    assert.equal('placesPaid' in resolveRules({ placesPaid: bad } as never), false, String(bad));
  }
  assert.equal('placesPaid' in resolveRules(), false);
  assert.equal('placesPaid' in toWireRules(LUDO_RULES), false);
  assert.equal(toWireRules(resolveRules({ placesPaid: 1 } as never)).placesPaid, 1);
});
