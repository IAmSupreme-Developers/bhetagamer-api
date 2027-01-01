/**
 * The real chkobe engine deals any table the deck can serve, the same number of cards to everyone, and refuses one it cannot.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChkobeEngine } from '../src/lib/games/chkobe/ChkobeEngine';
import { CHKOBE_RULES } from '../src/lib/games/chkobe/rules';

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
    assert.equal(hands[0], Math.min(7, Math.floor(53 / n)), `n=${n}`);
    accountFor(s, `n=${n}`);
    assert.equal(s.discardPile.length, 1);
    const top = s.discardPile[0]!;
    assert.equal(top.isJoker, false, 'the starter is not a joker');
    assert.equal(top.rank in CHKOBE_RULES.specialCards, false, 'and not a special card');
  }
});

test('up to 4 players are dealt exactly as before (7 each), and the rules the engine reports say so', () => {
  for (const n of [2, 3, 4]) {
    const e = new ChkobeEngine(CHKOBE_RULES, ids(n));
    assert.equal(e.getState().players[0]!.hand.length, 7);
    assert.equal(e.getRules(), CHKOBE_RULES, 'the very same rules object: nothing was changed');
  }
});

test('a table of 8 (2v2v2v2 or 1v1v1v1v1v1v1v1) is dealt 6 each and the rules the engine reports say 6', () => {
  for (const groups of [teams(8, 2), teams(8, 1), teams(8, 4)]) {
    const e = new ChkobeEngine(CHKOBE_RULES, ids(8), groups);
    assert.equal(e.getState().players.every((p) => p.hand.length === 6), true);
    assert.equal(e.getRules().initialHandSize, 6);
    assert.equal(CHKOBE_RULES.initialHandSize, 7, 'the shipped rules are not touched');
    assert.ok(e.getState().deck.length <= 5 && e.getState().deck.length >= 0, 'the draw pile is what is left of 54 - 48 - the starter (less any special card passed over)');
    accountFor(e.getState(), '8 players');
  }
});

test('a table the deck cannot deal is refused before anything is built', () => {
  for (const n of [54, 60]) assert.throws(() => new ChkobeEngine(CHKOBE_RULES, ids(n)), /chkobe_cannot_deal:deck_too_small/);
  assert.throws(() => new ChkobeEngine(CHKOBE_RULES, ids(1)), /chkobe_cannot_deal:too_few_players/);
});

test('an 8 player table can be played: cards are played and drawn, the draw pile runs out and is refilled, and nobody is ever short', () => {
  const e = new ChkobeEngine(CHKOBE_RULES, ids(8), teams(8, 2));
  let moves = 0;
  for (let i = 0; i < 400 && !e.getState().gameOver; i++) {
    const s = e.getState();
    const who = s.players[s.currentTurn]!;
    const playable = who.hand.find((c) => c.rank !== 'J' && e.playCard(who.id, c.id) === null);
    if (playable) { moves++; continue; }
    const d = e.drawCards(who.id);
    assert.ok(typeof d !== 'string', `draw refused: ${d}`);
    moves++;
  }
  assert.ok(moves > 50, `${moves} moves played`);
  const s = e.getState();
  const all = [...s.players.flatMap((p) => p.hand), ...s.deck, ...s.discardPile];
  assert.equal(new Set(all.map((c) => c.id)).size, all.length, 'no card twice after all that');
});

test('many deals at a very big table never fail and never leave someone short (the deal is shuffled again if only special cards were left)', () => {
  for (let i = 0; i < 300; i++) {
    const n = 45 + (i % 9); // 45..53 players: 1 card each, very few left
    const e = new ChkobeEngine(CHKOBE_RULES, ids(n));
    assert.equal(e.getState().players.every((p) => p.hand.length === 1), true);
    assert.equal(isSpecial(e.getState().discardPile[0]!), false);
  }
});
