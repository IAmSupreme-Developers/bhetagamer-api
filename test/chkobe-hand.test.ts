/**
 * The hand a chkobe match is dealt: the shipped hand is 6 (the most that can be dealt at every table from 2 to 8: 8 x 6 = 48 of the 53 cards that can
 * be dealt), a tenant may ask for fewer with gameRules.initialHandSize, and is brought back to 6 when it asks for more. What a tenant asks for that
 * is not a whole number of 1 or more is ignored, and the shipped hand is played.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveHandSize } from '../src/lib/games/chkobe/hand';
import { ChkobeEngine } from '../src/lib/games/chkobe/ChkobeEngine';
import { CHKOBE_MAX_HAND, CHKOBE_RULES } from '../src/lib/games/chkobe/rules';

test('a whole number of 1 to 6 is taken as it is', () => {
  for (const n of [1, 2, 3, 4, 5, 6]) assert.equal(resolveHandSize({ initialHandSize: n }), n);
});

test('more than 6 is brought back to 6', () => {
  for (const n of [7, 8, 13, 100, Number.MAX_SAFE_INTEGER]) assert.equal(resolveHandSize({ initialHandSize: n }), CHKOBE_MAX_HAND, String(n));
});

test('anything else is ignored (the shipped hand is played): missing, zero, negative, a fraction, not a number, or no rules at all', () => {
  for (const bad of [0, -1, -6, 1.5, 6.0001, NaN, Infinity, -Infinity, '4', null, undefined, true, {}, [], [4]]) {
    assert.equal(resolveHandSize({ initialHandSize: bad }), undefined, JSON.stringify(bad) ?? String(bad));
  }
  for (const noRules of [undefined, null, 4, '4', [], [{ initialHandSize: 4 }], () => 4]) assert.equal(resolveHandSize(noRules), undefined);
  assert.equal(resolveHandSize({}), undefined);
  assert.equal(resolveHandSize({ placesPaid: 2 }), undefined, 'other rules do not matter');
});

test('what it resolves to is what the engine deals, at every table from 2 to 8, and never more than 6', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`);
  for (let n = 2; n <= 8; n++) {
    for (const asked of [1, 3, 6, 7, 20]) {
      const hand = resolveHandSize({ initialHandSize: asked })!;
      const e = new ChkobeEngine({ ...CHKOBE_RULES, initialHandSize: hand }, ids(n));
      const expected = Math.min(asked, CHKOBE_MAX_HAND);
      assert.deepEqual(e.getState().players.map((p) => p.hand.length), Array(n).fill(expected), `${n} players, asked for ${asked}`);
      assert.equal(e.getRules().initialHandSize, expected);
    }
  }
});

test('the hand of a tenant is never passed on by mistake: no request, no change to the shipped rules object', () => {
  assert.equal(CHKOBE_RULES.initialHandSize, 6);
  resolveHandSize({ initialHandSize: 2 });
  assert.equal(CHKOBE_RULES.initialHandSize, 6);
});
