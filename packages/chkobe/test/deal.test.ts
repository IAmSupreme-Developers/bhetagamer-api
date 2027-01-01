import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHKOBE_DECK_SIZE, CHKOBE_MAX_HAND, CHKOBE_MAX_PLAYERS, CHKOBE_RULES, dealPlan } from '../src';

test('the deck is 54 cards', () => assert.equal(CHKOBE_DECK_SIZE, 54));

test('every table from 2 to 8 players is dealt 6 each (8 x 6 = 48 of the 53 cards that can be dealt; 7 each would need 56); beyond that it shrinks so everyone has the same and one card is left to play over', () => {
  assert.equal(CHKOBE_MAX_HAND, 6);
  for (let n = 2; n <= CHKOBE_MAX_PLAYERS; n++) { const p = dealPlan(n); assert.ok(p.ok && p.handSize === 6, `n=${n}`); }
  const expected: Record<number, number> = { 8: 6, 9: 5, 10: 5, 11: 4, 12: 4, 13: 4, 14: 3, 17: 3, 18: 2, 26: 2, 27: 1, 53: 1 };
  for (const [n, hand] of Object.entries(expected)) { const p = dealPlan(Number(n)); assert.ok(p.ok && p.handSize === hand, `n=${n} got ${JSON.stringify(p)}`); }
});

test('for every table size the deal adds up: cards dealt + one to play over + the draw pile = the whole deck, and there is always a card to play over', () => {
  for (let n = 2; n <= 53; n++) {
    const p = dealPlan(n);
    assert.ok(p.ok, `n=${n}`);
    if (!p.ok) continue;
    assert.ok(p.handSize >= 1 && p.handSize <= CHKOBE_MAX_HAND);
    assert.equal(p.handSize * n + p.starter + p.drawPile, CHKOBE_DECK_SIZE, `n=${n}`);
    assert.ok(p.drawPile >= 0);
    // the hand size is the largest that fits: one more card each would not
    if (p.handSize < CHKOBE_MAX_HAND) assert.ok((p.handSize + 1) * n + 1 > CHKOBE_DECK_SIZE, `n=${n} could have dealt one more each`);
  }
});

test('a table the deck cannot deal fails: 54 players or more, fewer than 2 players, and not-a-number', () => {
  for (const n of [54, 55, 100, 1000]) assert.deepEqual(dealPlan(n), { ok: false, reason: 'deck_too_small' });
  for (const n of [0, 1, -3, 2.5, NaN, Infinity]) assert.deepEqual(dealPlan(n), { ok: false, reason: 'too_few_players' });
});

test('the hand size the rules ask for is the most anyone gets, never above 6; a bad one falls back to the shipped 6', () => {
  const p5 = dealPlan(4, 5); assert.ok(p5.ok && p5.handSize === 5);
  const p1 = dealPlan(4, 1); assert.ok(p1.ok && p1.handSize === 1);
  for (const asked of [7, 13, 20, 1000]) { const big = dealPlan(4, asked); assert.ok(big.ok && big.handSize === 6, `asking for ${asked} is cut to 6, the most anyone is dealt`); }
  const crowded = dealPlan(10, 6); assert.ok(crowded.ok && crowded.handSize === 5, 'and a hand is still cut to what the deck can deal at a big table');
  for (const bad of [0, -1, 1.5, NaN]) { const p = dealPlan(4, bad); assert.ok(p.ok && p.handSize === CHKOBE_RULES.initialHandSize); }
});
