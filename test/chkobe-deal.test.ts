/**
 * The real chkobe engine deals any table the deck can serve, the same number of cards to everyone, and refuses one it cannot.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChkobeEngine } from '../src/lib/games/chkobe/ChkobeEngine';
import { CHKOBE_MAX_HAND, CHKOBE_RULES } from '../src/lib/games/chkobe/rules';
import { ChkobeEngine as OriginalEngine } from '../packages/chkobe/reference/ChkobeEngine';
import { CHKOBE_RULES as ORIGINAL_RULES } from '../packages/chkobe/reference/rules';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`);
/** Teams of `size` in order: [[p0,p1],[p2,p3],...] */
const teams = (n: number, size: number) => Array.from({ length: Math.ceil(n / size) }, (_, t) => ids(n).slice(t * size, t * size + size));

const isSpecial = (c: { isJoker?: boolean; rank: string }) => Boolean(c.isJoker) || c.rank in CHKOBE_RULES.specialCards;
/** The deck is 54 cards. The starter is the first plain card off the deck; any special card drawn before it is thrown away (the original's behaviour), so some specials may be missing. */
function accountFor(s: { players: Array<{ hand: Array<{ id: string; rank: string; isJoker?: boolean }> }>; deck: Array<{ id: string; rank: string; isJoker?: boolean }>; discardPile: Array<{ id: string; rank: string; isJoker?: boolean }> }, label: string) {
  const all = [...s.players.flatMap((p) => p.hand), ...s.deck, ...s.discardPile];
  assert.equal(new Set(all.map((c) => c.id)).size, all.length, `${label}: no card twice`);
  assert.ok(all.length <= 54 && all.length >= 54 - 14, `${label}: ${all.length} cards`);
  const seen = new Set(all.map((c) => c.id));
  const missing = buildFullIds().filter((c) => !seen.has(c.id));
  assert.ok(missing.every((c) => isSpecial(c)), `${label}: only special cards may be missing`);
}
function buildFullIds() {
  const out: Array<{ id: string; rank: string; isJoker: boolean }> = [];
  for (const suit of ['hearts', 'diamonds', 'spades', 'clubs']) for (const rank of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A']) out.push({ id: `${rank}_${suit}`, rank, isJoker: false });
  out.push({ id: 'JOKER_red', rank: 'JOKER', isJoker: true }, { id: 'JOKER_black', rank: 'JOKER', isJoker: true });
  return out;
}

test('every table size from 2 to 53 players is dealt: same hand for everyone, no card twice, a plain starter to play over', () => {
  for (let n = 2; n <= 53; n++) {
    const e = new ChkobeEngine(CHKOBE_RULES, ids(n));
    const s = e.getState();
    const hands = s.players.map((p) => p.hand.length);
    assert.equal(new Set(hands).size, 1, `n=${n}: everyone has the same number of cards (${hands.join(',')})`);
    assert.equal(hands[0], Math.min(CHKOBE_MAX_HAND, Math.floor(53 / n)), `n=${n}`);
    accountFor(s, `n=${n}`);
    assert.equal(s.discardPile.length, 1);
    const top = s.discardPile[0]!;
    assert.equal(top.isJoker, false, 'the starter is not a joker');
    assert.equal(top.rank in CHKOBE_RULES.specialCards, false, 'and not a special card');
  }
});

test('every table from 2 to 8 players is dealt 6 each, and the rules the engine reports say so', () => {
  for (const n of [2, 3, 4, 5, 6, 7, 8]) {
    const e = new ChkobeEngine(CHKOBE_RULES, ids(n));
    assert.equal(e.getState().players[0]!.hand.length, 6);
    assert.equal(e.getRules(), CHKOBE_RULES, 'the very same rules object: nothing was changed');
  }
});

test('a table of 8 (2v2v2v2 or 1v1v1v1v1v1v1v1) is dealt 6 each and the rules the engine reports say 6', () => {
  for (const groups of [teams(8, 2), teams(8, 1), teams(8, 4)]) {
    const e = new ChkobeEngine(CHKOBE_RULES, ids(8), groups);
    assert.equal(e.getState().players.every((p) => p.hand.length === 6), true);
    assert.equal(e.getRules().initialHandSize, 6);
    assert.equal(CHKOBE_RULES.initialHandSize, 6, 'the shipped rules are not touched');
    assert.ok(e.getState().deck.length <= 5 && e.getState().deck.length >= 0, 'the draw pile is what is left of 54 - 48 - the starter (less any special card passed over)');
    accountFor(e.getState(), '8 players');
  }
});

test('the one deliberate difference from the original engine: it deals as many cards as its rules say (7 in its own), this one never more than 6', () => {
  const original = new OriginalEngine(JSON.parse(JSON.stringify(ORIGINAL_RULES)), ['a', 'b', 'c'], [['a'], ['b'], ['c']], {} as never);
  assert.deepEqual(original.getState().players.map((p) => p.hand.length), [7, 7, 7], 'the original deals 7');
  for (const asked of [7, 13, 20]) {
    const next = new ChkobeEngine({ ...CHKOBE_RULES, initialHandSize: asked }, ['a', 'b', 'c']);
    assert.deepEqual(next.getState().players.map((p) => p.hand.length), [6, 6, 6], `asked for ${asked}, dealt 6`);
    assert.equal(next.getRules().initialHandSize, 6, 'and the rules it reports say what was dealt');
  }
  const fewer = new ChkobeEngine({ ...CHKOBE_RULES, initialHandSize: 4 }, ['a', 'b', 'c']);
  assert.deepEqual(fewer.getState().players.map((p) => p.hand.length), [4, 4, 4], 'a tenant can ask for fewer');
});

test('a table the deck cannot deal is refused before anything is built', () => {
  for (const n of [54, 60]) assert.throws(() => new ChkobeEngine(CHKOBE_RULES, ids(n)), /chkobe_cannot_deal:deck_too_small/);
  assert.throws(() => new ChkobeEngine(CHKOBE_RULES, ids(1)), /chkobe_cannot_deal:too_few_players/);
});

test('an 8 player table can be played: cards are played and drawn, the draw pile runs out and is refilled, and nobody is ever short', () => {
  // A fixed shuffle (the same deal every run). With a real random one, about 1 game in 6 is simply won early (someone empties their hand after
  // fewer than 50 moves), which made this test fail now and then for no reason. Seed 2 plays 106 moves and refills the pile 7 times.
  const realRandom = Math.random;
  let seed = 2;
  Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  try {
    const e = new ChkobeEngine(CHKOBE_RULES, ids(8), teams(8, 2));
    let moves = 0, refills = 0, pile = e.getState().deck.length;
    for (let i = 0; i < 400 && !e.getState().gameOver; i++) {
      const s = e.getState();
      const who = s.players[s.currentTurn]!;
      const playable = who.hand.find((c) => c.rank !== 'J' && e.playCard(who.id, c.id) === null);
      if (playable) moves++;
      else {
        const d = e.drawCards(who.id);
        assert.ok(typeof d !== 'string', `draw refused: ${d}`);
        moves++;
      }
      const now = e.getState().deck.length;
      if (now > pile) refills++;
      pile = now;
    }
    assert.ok(moves > 50, `${moves} moves played`);
    assert.ok(refills > 0, 'the draw pile ran out and was refilled at least once');
    const s = e.getState();
    const all = [...s.players.flatMap((p) => p.hand), ...s.deck, ...s.discardPile];
    assert.equal(new Set(all.map((c) => c.id)).size, all.length, 'no card twice after all that');
  } finally {
    Math.random = realRandom;
  }
});

test('many deals at a very big table never fail and never leave someone short (the deal is shuffled again if only special cards were left)', () => {
  for (let i = 0; i < 300; i++) {
    const n = 45 + (i % 9); // 45..53 players: 1 card each, very few left
    const e = new ChkobeEngine(CHKOBE_RULES, ids(n));
    assert.equal(e.getState().players.every((p) => p.hand.length === 1), true);
    assert.equal(isSpecial(e.getState().discardPile[0]!), false);
  }
});
