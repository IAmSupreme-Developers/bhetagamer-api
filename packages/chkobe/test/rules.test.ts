import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHKOBE_MAX_HAND, CHKOBE_MAX_PLAYERS, CHKOBE_MIN_PLAYERS, CHKOBE_RULES, Chkobe, RULES_VERSION, applyDraw, applyPenalty, applyPlay, canPlay,
  declareCheck, drawPlan, isChkobeTable, legalPlays, mustDeclareCheck, removePlayer,
} from '../src/index';
import type { Card, ChkobeRules, ChkobeTable, Rank, Suit } from '../src/index';

// ── Builders ─────────────────────────────────────────────────────────────────────────────────────

const card = (rank: Rank, suit: Suit): Card => ({ id: `${rank}_${suit}`, rank, suit, isJoker: false });
const redJoker: Card = { id: 'JOKER_red', rank: 'JOKER', suit: 'red', isJoker: true };
const blackJoker: Card = { id: 'JOKER_black', rank: 'JOKER', suit: 'black', isJoker: true };

/** A table with `counts` cards in each hand (p1, p2, ...), the given top card, and p1 to move. */
function table(top: Card, counts: number[] = [5, 5], patch: Partial<ChkobeTable> = {}): ChkobeTable {
  return {
    discardPile: [card('9', 'clubs'), top],
    deckCount: 30,
    currentTurn: 0,
    activeSuit: null,
    pendingPickup: null,
    finishedPlayers: [],
    gameOver: false,
    winners: [],
    players: counts.map((handCount, i) => ({ id: `p${i + 1}`, handCount, declaredCheck: false })),
    ...patch,
  };
}

/** The original engine's rule, kept as an option: a joker is wild (playable on anything, even on a pickup you owe). */
const WILD_JOKER_RULES: ChkobeRules = {
  ...CHKOBE_RULES,
  specialCards: { ...CHKOBE_RULES.specialCards, JOKER: { ...CHKOBE_RULES.specialCards['JOKER']!, wild: true } },
};

/** The variant where a joker may go onto a waiting 7 or a waiting joker whatever the colours, adding its 4 to the pickup. */
const JOKER_OVER_PICKS: ChkobeRules = {
  ...CHKOBE_RULES,
  specialCards: {
    ...CHKOBE_RULES.specialCards,
    '7': { ...CHKOBE_RULES.specialCards['7']!, stackable: true, stackableWith: ['JOKER'] },
    JOKER: { ...CHKOBE_RULES.specialCards['JOKER']!, stackable: true, stackableWith: ['JOKER'] },
  },
};

const SUIT_COLOUR: Record<Suit, 'red' | 'black'> = { hearts: 'red', diamonds: 'red', spades: 'black', clubs: 'black' };

function ok<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as Extract<T, { ok: true }>;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

// ── The shipped rules ────────────────────────────────────────────────────────────────────────────

test('shipped rules: 2 to 8 players (one to a group; the deck is what really limits a table), 6 cards each at most, one-card draw, first to empty wins', () => {
  assert.equal(CHKOBE_MIN_PLAYERS, 2);
  assert.equal(CHKOBE_MAX_PLAYERS, 8);
  assert.equal(CHKOBE_RULES.minPlayers, 2);
  assert.equal(CHKOBE_RULES.maxPlayers, 8);
  assert.equal(CHKOBE_RULES.initialHandSize, 6);
  assert.equal(CHKOBE_MAX_HAND, 6, '8 players x 6 cards = 48 of the 53 that can be dealt; 7 each would need 56');
  assert.equal(CHKOBE_RULES.drawOnNoMatch, 1);
  assert.equal(CHKOBE_RULES.winCondition, 'first_empty');
  assert.equal(CHKOBE_RULES.turnDirection, 'clockwise');
});

// ── Which cards can be played ────────────────────────────────────────────────────────────────────

test('a card matches the top card by suit or by rank, and nothing else', () => {
  const t = table(card('5', 'hearts'));
  assert.equal(canPlay(t, card('K', 'hearts'), 'p1'), true, 'same suit');
  assert.equal(canPlay(t, card('5', 'spades'), 'p1'), true, 'same rank');
  assert.equal(canPlay(t, card('K', 'spades'), 'p1'), false, 'neither');
});

test('only the player to move can play', () => {
  const t = table(card('5', 'hearts'));
  assert.equal(canPlay(t, card('K', 'hearts'), 'p2'), false);
  assert.equal(canPlay(t, card('K', 'hearts'), 'nobody'), false);
});

test('a J can be played on anything unless a pickup is waiting', () => {
  const t = table(card('5', 'hearts'));
  assert.equal(canPlay(t, card('J', 'spades'), 'p1'), true);
  const waiting = table(card('7', 'hearts'), [5, 5], { pendingPickup: { total: 2, targetPlayerIndex: 0 } });
  assert.equal(canPlay(waiting, card('J', 'spades'), 'p1'), false, 'J is blocked while a pickup is waiting');
  assert.equal(canPlay(waiting, card('K', 'hearts'), 'p1'), false, 'nothing normal is playable on a pickup');
});

test('a joker on the pile counts as its colour: red = hearts or diamonds, black = spades or clubs', () => {
  const onRed = table(redJoker);
  assert.equal(canPlay(onRed, card('4', 'hearts'), 'p1'), true);
  assert.equal(canPlay(onRed, card('4', 'diamonds'), 'p1'), true);
  assert.equal(canPlay(onRed, card('4', 'spades'), 'p1'), false);
  const onBlack = table(blackJoker);
  assert.equal(canPlay(onBlack, card('4', 'clubs'), 'p1'), true);
  assert.equal(canPlay(onBlack, card('4', 'hearts'), 'p1'), false);
});

test('a joker follows its colour: red goes on hearts and diamonds, black on spades and clubs, never on the other colour', () => {
  for (const suit of ['hearts', 'diamonds', 'spades', 'clubs'] as Suit[]) {
    const t = table(card('5', suit)); // a 5, so nothing can match by rank
    assert.equal(canPlay(t, redJoker, 'p1'), SUIT_COLOUR[suit] === 'red', `red joker on ${suit}`);
    assert.equal(canPlay(t, blackJoker, 'p1'), SUIT_COLOUR[suit] === 'black', `black joker on ${suit}`);
  }
});

test('a joker can go on any joker, whatever the colour of either, even when matching by rank is off', () => {
  const rankOff: ChkobeRules = { ...CHKOBE_RULES, matchRules: { canMatchByRank: false, canMatchBySuit: true } };
  for (const top of [redJoker, blackJoker]) {
    for (const joker of [redJoker, blackJoker]) {
      assert.equal(canPlay(table(top), joker, 'p1'), true, `${joker.id} on ${top.id}`);
      assert.equal(canPlay(table(top), joker, 'p1', rankOff), true, `${joker.id} on ${top.id}, rank matching off`);
    }
  }
});

test('a joker follows the suit a J asked for', () => {
  const asked = (suit: Suit) => table(card('J', 'spades'), [5, 5], { activeSuit: suit });
  assert.equal(canPlay(asked('diamonds'), redJoker, 'p1'), true);
  assert.equal(canPlay(asked('diamonds'), blackJoker, 'p1'), false);
  assert.equal(canPlay(asked('clubs'), blackJoker, 'p1'), true);
  assert.equal(canPlay(asked('clubs'), redJoker, 'p1'), false);
});

test('with suit matching turned off a joker only goes on another joker', () => {
  const suitOff: ChkobeRules = { ...CHKOBE_RULES, matchRules: { canMatchByRank: true, canMatchBySuit: false } };
  assert.equal(canPlay(table(card('5', 'hearts')), redJoker, 'p1', suitOff), false);
  assert.equal(canPlay(table(blackJoker), redJoker, 'p1', suitOff), true);
});

test('by default no joker can be played onto a pickup you owe, whatever its colour', () => {
  const owing7 = table(card('7', 'hearts'), [5, 5, 5], { currentTurn: 1, pendingPickup: { total: 2, targetPlayerIndex: 1 } });
  const owingJoker = table(redJoker, [5, 5, 5], { currentTurn: 1, pendingPickup: { total: 4, targetPlayerIndex: 1 } });
  for (const owing of [owing7, owingJoker]) {
    assert.equal(canPlay(owing, redJoker, 'p2'), false);
    assert.equal(canPlay(owing, blackJoker, 'p2'), false);
  }
});

test('after a J the asked-for suit is what counts, not the J', () => {
  const t = table(card('J', 'hearts'), [5, 5], { activeSuit: 'spades' });
  assert.equal(canPlay(t, card('3', 'spades'), 'p1'), true);
  assert.equal(canPlay(t, card('3', 'hearts'), 'p1'), false, "the J's own suit no longer matters");
});

test('legalPlays picks the playable cards out of a hand, jokers by colour', () => {
  const t = table(card('5', 'hearts'));
  const hand = [card('K', 'hearts'), card('K', 'spades'), card('5', 'clubs'), redJoker, blackJoker];
  assert.deepEqual(legalPlays(t, hand, 'p1').map((c) => c.id), ['K_hearts', '5_clubs', 'JOKER_red']);
});

// ── What playing a card does ─────────────────────────────────────────────────────────────────────

test('a plain card goes on the pile, costs a card, and passes the turn', () => {
  const t = table(card('5', 'hearts'), [5, 5, 5]);
  const r = ok(applyPlay(t, { playerId: 'p1', card: card('K', 'hearts') }));
  assert.equal(r.table.discardPile.at(-1)!.id, 'K_hearts');
  assert.equal(r.table.players[0]!.handCount, 4);
  assert.equal(r.table.currentTurn, 1);
  assert.equal(r.table.pendingPickup, null);
});

test('a 7 makes the next player owe a pickup of 2, and the turn goes to them', () => {
  const r = ok(applyPlay(table(card('5', 'hearts'), [5, 5, 5]), { playerId: 'p1', card: card('7', 'hearts') }));
  assert.deepEqual(r.table.pendingPickup, { total: 2, targetPlayerIndex: 1 });
  assert.equal(r.table.currentTurn, 1);
  assert.deepEqual(drawPlan(r.table, 'p2'), { ok: true, kind: 'pickup', count: 2 });
});

test('a joker played on a card of its colour, or on a joker, makes the next player owe 4', () => {
  const onRed = ok(applyPlay(table(card('5', 'hearts'), [5, 5, 5]), { playerId: 'p1', card: redJoker }));
  assert.deepEqual(onRed.table.pendingPickup, { total: 4, targetPlayerIndex: 1 });
  const onBlack = ok(applyPlay(table(card('5', 'clubs'), [5, 5, 5]), { playerId: 'p1', card: blackJoker }));
  assert.deepEqual(onBlack.table.pendingPickup, { total: 4, targetPlayerIndex: 1 });
  const onJoker = ok(applyPlay(table(redJoker, [5, 5, 5]), { playerId: 'p1', card: blackJoker }));
  assert.deepEqual(onJoker.table.pendingPickup, { total: 4, targetPlayerIndex: 1 });
  assert.deepEqual(applyPlay(table(card('5', 'hearts'), [5, 5, 5]), { playerId: 'p1', card: blackJoker }), { ok: false, reason: 'invalid_card' });
});

test('an A skips the next player', () => {
  const r = ok(applyPlay(table(card('5', 'hearts'), [5, 5, 5]), { playerId: 'p1', card: card('A', 'hearts') }));
  assert.equal(r.table.currentTurn, 2);
});

test('an A skips round the table in a two-player game (back to the player who played it)', () => {
  const r = ok(applyPlay(table(card('5', 'hearts'), [5, 5]), { playerId: 'p1', card: card('A', 'hearts') }));
  assert.equal(r.table.currentTurn, 0);
});

test('a J sets the suit, which stays until the next card is played', () => {
  const r = ok(applyPlay(table(card('5', 'hearts'), [5, 5, 5]), { playerId: 'p1', card: card('J', 'clubs'), declaredSuit: 'spades' }));
  assert.equal(r.table.activeSuit, 'spades');
  const next = ok(applyPlay(r.table, { playerId: 'p2', card: card('Q', 'spades') }));
  assert.equal(next.table.activeSuit, null);
});

test('a J with no suit named leaves no suit set', () => {
  const r = ok(applyPlay(table(card('5', 'hearts')), { playerId: 'p1', card: card('J', 'clubs') }));
  assert.equal(r.table.activeSuit, null);
});

test('turn order follows the direction in the rules', () => {
  const ccw: ChkobeRules = { ...CHKOBE_RULES, turnDirection: 'counter_clockwise' };
  const r = ok(applyPlay(table(card('5', 'hearts'), [5, 5, 5]), { playerId: 'p1', card: card('K', 'hearts') }, ccw));
  assert.equal(r.table.currentTurn, 2, 'counter-clockwise from seat 0 wraps to the last seat');
});

test('refusals: not your turn, unknown player, a card that does not fit, no cards, game over', () => {
  const t = table(card('5', 'hearts'));
  assert.deepEqual(applyPlay(t, { playerId: 'p2', card: card('K', 'hearts') }), { ok: false, reason: 'not_your_turn' });
  assert.deepEqual(applyPlay(t, { playerId: 'zzz', card: card('K', 'hearts') }), { ok: false, reason: 'player_not_found' });
  assert.deepEqual(applyPlay(t, { playerId: 'p1', card: card('K', 'spades') }), { ok: false, reason: 'invalid_card' });
  assert.deepEqual(applyPlay(table(card('5', 'hearts'), [0, 5]), { playerId: 'p1', card: card('K', 'hearts') }), { ok: false, reason: 'no_cards' });
  assert.deepEqual(applyPlay(table(card('5', 'hearts'), [5, 5], { gameOver: true }), { playerId: 'p1', card: card('K', 'hearts') }), { ok: false, reason: 'game_over' });
});

// ── Pickups, passing, countering (the options the shipped rules leave off) ───────────────────────

const stacking: ChkobeRules = {
  ...CHKOBE_RULES,
  specialCards: {
    ...CHKOBE_RULES.specialCards,
    '7': { action: 'draw', amount: 2, stackable: true, stackableWith: ['7'], counters: ['J'], passers: ['A'] },
  },
};

test('with stacking on, a 7 can be answered with a 7 (adds 2), an A (passes it on) or a J (cancels it)', () => {
  const owing = table(card('7', 'hearts'), [5, 5, 5], { pendingPickup: { total: 2, targetPlayerIndex: 0 } });
  const stacked = ok(applyPlay(owing, { playerId: 'p1', card: card('7', 'clubs') }, stacking));
  assert.deepEqual(stacked.table.pendingPickup, { total: 4, targetPlayerIndex: 1 });
  const passed = ok(applyPlay(owing, { playerId: 'p1', card: card('A', 'hearts') }, stacking));
  assert.deepEqual(passed.table.pendingPickup, { total: 2, targetPlayerIndex: 1 });
  const countered = ok(applyPlay(owing, { playerId: 'p1', card: card('J', 'hearts') }, stacking));
  assert.equal(countered.table.pendingPickup, null);
  assert.equal(canPlay(owing, card('K', 'hearts'), 'p1', stacking), false, 'anything else is still refused');
});

// ── Finishing and winning ────────────────────────────────────────────────────────────────────────

test('emptying your hand wins the game and the turn does not move on', () => {
  const t = table(card('5', 'hearts'), [1, 5, 5]);
  const r = ok(applyPlay(t, { playerId: 'p1', card: card('K', 'hearts') }));
  assert.equal(r.table.gameOver, true);
  assert.deepEqual(r.table.winners, ['p1']);
  assert.deepEqual(r.table.finishedPlayers, ['p1']);
  assert.equal(r.table.players[0]!.position, 1);
  assert.equal(r.table.currentTurn, 0);
  assert.deepEqual(r.events.map((e) => e.type), ['played', 'finished', 'game_over']);
});

test('in teams, a teammate emptying their hand wins for the whole team', () => {
  const t = table(card('5', 'hearts'), [1, 5, 5, 5]);
  const r = ok(applyPlay(t, { playerId: 'p1', card: card('K', 'hearts') }, CHKOBE_RULES, { groups: [['p1', 'p3'], ['p2', 'p4']] }));
  assert.deepEqual(r.table.winners, ['p1', 'p3']);
});

test('last_standing: the game ends when only one player still has cards', () => {
  const rules: ChkobeRules = { ...CHKOBE_RULES, winCondition: 'last_standing' };
  const first = ok(applyPlay(table(card('5', 'hearts'), [1, 3, 3]), { playerId: 'p1', card: card('K', 'hearts') }, rules));
  assert.equal(first.table.gameOver, false, 'two players still have cards');
  assert.equal(first.table.currentTurn, 1);
  const second = ok(applyPlay(
    { ...first.table, discardPile: [card('9', 'clubs'), card('5', 'hearts')], currentTurn: 1, players: first.table.players.map((p) => (p.id === 'p2' ? { ...p, handCount: 1 } : p)) },
    { playerId: 'p2', card: card('K', 'hearts') }, rules,
  ));
  assert.equal(second.table.gameOver, true);
  assert.deepEqual(second.table.finishedPlayers, ['p1', 'p2', 'p3']);
  assert.equal(second.table.players[2]!.position, 3, 'the last player is ranked last');
});

test('weighted_score needs every hand, which only the server has; with them the lightest hand wins', () => {
  const rules: ChkobeRules = { ...CHKOBE_RULES, winCondition: 'weighted_score' };
  const t = table(card('5', 'hearts'), [1, 2, 2]);
  assert.deepEqual(applyPlay(t, { playerId: 'p1', card: card('K', 'hearts') }, rules), { ok: false, reason: 'hands_required' });
  const r = ok(applyPlay(t, { playerId: 'p1', card: card('K', 'hearts') }, rules, {
    hands: { p1: [], p2: [card('A', 'clubs'), redJoker], p3: [card('3', 'clubs'), card('4', 'clubs')] },
  }));
  assert.equal(r.table.gameOver, true);
  assert.deepEqual(r.table.winners, ['p1'], 'p1 holds no cards, so the lowest weight');
});

// ── Drawing ──────────────────────────────────────────────────────────────────────────────────────

test('a voluntary draw takes the number the rules say, ends the turn and clears the check flag', () => {
  const t = table(card('5', 'hearts'), [5, 5], { players: [{ id: 'p1', handCount: 1, declaredCheck: true }, { id: 'p2', handCount: 5, declaredCheck: false }] });
  assert.deepEqual(drawPlan(t, 'p1'), { ok: true, kind: 'voluntary', count: 1 });
  const r = ok(applyDraw(t, 'p1', 1));
  assert.equal(r.table.players[0]!.handCount, 2);
  assert.equal(r.table.players[0]!.declaredCheck, false);
  assert.equal(r.table.currentTurn, 1);
  assert.equal(r.table.deckCount, 29);
});

test('absorbing a pickup draws the whole pickup and clears it', () => {
  const t = table(card('7', 'hearts'), [5, 5], { currentTurn: 1, pendingPickup: { total: 2, targetPlayerIndex: 1 } });
  assert.deepEqual(drawPlan(t, 'p2'), { ok: true, kind: 'pickup', count: 2 });
  const r = ok(applyDraw(t, 'p2', 2));
  assert.equal(r.table.pendingPickup, null);
  assert.equal(r.table.players[1]!.handCount, 7);
  assert.equal(r.table.currentTurn, 0);
});

test('a reshuffle sends the discard pile (except the top card) back to the deck', () => {
  const t = table(card('5', 'hearts'));
  const r = ok(applyDraw(t, 'p1', 1, CHKOBE_RULES, { reshuffled: true, deckCount: 40 }));
  assert.deepEqual(r.table.discardPile.map((c) => c.id), ['5_hearts']);
  assert.equal(r.table.deckCount, 40);
});

test('draw refusals: not your turn, unknown player, game over, silly counts', () => {
  const t = table(card('5', 'hearts'));
  assert.deepEqual(drawPlan(t, 'p2'), { ok: false, reason: 'not_your_turn' });
  assert.deepEqual(drawPlan(t, 'zzz'), { ok: false, reason: 'player_not_found' });
  assert.deepEqual(drawPlan(table(card('5', 'hearts'), [5, 5], { gameOver: true }), 'p1'), { ok: false, reason: 'game_over' });
  assert.deepEqual(applyDraw(t, 'p1', -1), { ok: false, reason: 'bad_count' });
  assert.deepEqual(applyDraw(t, 'p1', 1.5), { ok: false, reason: 'bad_count' });
});

// ── Check ────────────────────────────────────────────────────────────────────────────────────────

test('"check" is only allowed with one card left, and the penalty draw does not change the turn', () => {
  const t = table(card('5', 'hearts'), [2, 5]);
  assert.equal(mustDeclareCheck(t, 'p1'), true, 'playing from two cards leaves one: check is required');
  assert.equal(mustDeclareCheck(t, 'p2'), false);
  assert.deepEqual(declareCheck(t, 'p1'), { ok: false, reason: 'needs_one_card' });
  assert.deepEqual(declareCheck(t, 'zzz'), { ok: false, reason: 'player_not_found' });
  const one = table(card('5', 'hearts'), [1, 5]);
  const declared = ok(declareCheck(one, 'p1'));
  assert.equal(declared.table.players[0]!.declaredCheck, true);
  const penalised = ok(applyPenalty(declared.table, 'p1', 1));
  assert.equal(penalised.table.players[0]!.handCount, 2);
  assert.equal(penalised.table.players[0]!.declaredCheck, false);
  assert.equal(penalised.table.currentTurn, 0, 'a penalty is not a turn');
});

// ── Leaving ──────────────────────────────────────────────────────────────────────────────────────

test('when the player on turn leaves, play passes on, their pickup lapses and they leave their team', () => {
  const t = table(card('5', 'hearts'), [5, 5, 5], { currentTurn: 1, pendingPickup: { total: 2, targetPlayerIndex: 1 } });
  const out = removePlayer(t, [['p1'], ['p2', 'p3']], 'p2');
  assert.deepEqual(out.table.players.map((p) => p.id), ['p1', 'p3']);
  assert.equal(out.table.players[out.table.currentTurn]!.id, 'p3');
  assert.equal(out.table.pendingPickup, null);
  assert.deepEqual(out.groups, [['p1'], ['p3']]);
});

test('removing an unknown player changes nothing', () => {
  const t = table(card('5', 'hearts'));
  const out = removePlayer(t, [['p1'], ['p2']], 'zzz');
  assert.equal(out.table, t);
});

// ── Properties every package function shares ─────────────────────────────────────────────────────

test('nothing mutates its input (all functions run on a deeply frozen table)', () => {
  const t = deepFreeze(table(card('5', 'hearts'), [2, 5, 5]));
  ok(applyPlay(t, { playerId: 'p1', card: card('K', 'hearts') }));
  ok(applyDraw(t, 'p1', 1));
  ok(applyPenalty(t, 'p1', 1));
  removePlayer(t, deepFreeze([['p1'], ['p2'], ['p3']]), 'p1');
  legalPlays(t, [card('K', 'hearts')], 'p1');
  declareCheck(t, 'p1');
});

test('results are plain JSON and carry no hand, even when the input table does', () => {
  const withHands = table(card('5', 'hearts'), [2, 5]) as ChkobeTable & { players: Array<{ hand?: Card[] }> };
  withHands.players[0]!.hand = [card('K', 'hearts'), card('2', 'clubs')];
  const r = ok(applyPlay(withHands, { playerId: 'p1', card: card('K', 'hearts') }));
  assert.deepEqual(JSON.parse(JSON.stringify(r.table)), r.table);
  for (const p of r.table.players) assert.equal('hand' in p, false, 'the package must never hand back anybody\'s cards');
  assert.deepEqual(Object.keys(r.table).sort(), ['activeSuit', 'currentTurn', 'deckCount', 'discardPile', 'finishedPlayers', 'gameOver', 'pendingPickup', 'players', 'winners']);
});

test('isChkobeTable accepts a real table and refuses junk', () => {
  assert.equal(isChkobeTable(table(card('5', 'hearts'))), true);
  for (const junk of [null, 1, 'x', {}, { ...table(card('5', 'hearts')), discardPile: [] }, { ...table(card('5', 'hearts')), players: [{ id: 'a' }] }]) {
    assert.equal(isChkobeTable(junk), false);
  }
});

test('the class wrapper plays a small game and keeps teams in step', () => {
  const g = new Chkobe(table(card('5', 'hearts'), [2, 2, 2]));
  assert.equal(g.turnPlayerId(), 'p1');
  assert.equal(g.canPlay(card('K', 'hearts'), 'p1'), true);
  assert.deepEqual(g.legalPlays([card('K', 'hearts'), card('K', 'spades')], 'p1').map((c) => c.id), ['K_hearts']);
  ok(g.play({ playerId: 'p1', card: card('K', 'hearts') }));
  assert.equal(g.turnPlayerId(), 'p2');
  ok(g.draw('p2', 1));
  g.removePlayer('p3');
  assert.deepEqual(g.state().players.map((p) => p.id), ['p1', 'p2']);
  assert.equal(g.isGameOver(), false);
  assert.throws(() => new Chkobe({} as ChkobeTable), TypeError);
});

test('RULES_VERSION equals the package.json version', async () => {
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(RULES_VERSION, pkg.version);
});

// ── Behaviour of the original engine that looks odd but is kept as it was (see STATUS.md "Observed, not changed") ───

// ── Jokers: the owner's rule (colour), the variant (over pick cards) and the original wild joker as an option ───

test('variant: a joker can go onto a waiting 7 or joker whatever the colour, and adds its 4 to the pickup', () => {
  const owing7 = table(card('7', 'hearts'), [5, 5, 5], { currentTurn: 1, pendingPickup: { total: 2, targetPlayerIndex: 1 } });
  for (const joker of [redJoker, blackJoker]) assert.equal(canPlay(owing7, joker, 'p2', JOKER_OVER_PICKS), true, `${joker.id} over a 7`);
  assert.equal(canPlay(owing7, card('K', 'hearts'), 'p2', JOKER_OVER_PICKS), false, 'only the joker, not any card');
  const stacked = ok(applyPlay(owing7, { playerId: 'p2', card: blackJoker }, JOKER_OVER_PICKS));
  assert.deepEqual(stacked.table.pendingPickup, { total: 6, targetPlayerIndex: 2 });
  assert.equal(stacked.table.currentTurn, 2);

  const owingJoker = table(redJoker, [5, 5, 5], { currentTurn: 1, pendingPickup: { total: 4, targetPlayerIndex: 1 } });
  for (const joker of [redJoker, blackJoker]) assert.equal(canPlay(owingJoker, joker, 'p2', JOKER_OVER_PICKS), true, `${joker.id} over a joker`);
  const again = ok(applyPlay(owingJoker, { playerId: 'p2', card: blackJoker }, JOKER_OVER_PICKS));
  assert.deepEqual(again.table.pendingPickup, { total: 8, targetPlayerIndex: 2 });
});

test('variant: allowed over a 7 only, or over a joker only', () => {
  const sevenOnly: ChkobeRules = { ...CHKOBE_RULES, specialCards: { ...CHKOBE_RULES.specialCards, '7': { ...CHKOBE_RULES.specialCards['7']!, stackable: true, stackableWith: ['JOKER'] } } };
  const owing7 = table(card('7', 'hearts'), [5, 5, 5], { currentTurn: 1, pendingPickup: { total: 2, targetPlayerIndex: 1 } });
  const owingJoker = table(redJoker, [5, 5, 5], { currentTurn: 1, pendingPickup: { total: 4, targetPlayerIndex: 1 } });
  assert.equal(canPlay(owing7, blackJoker, 'p2', sevenOnly), true);
  assert.equal(canPlay(owingJoker, blackJoker, 'p2', sevenOnly), false);

  const jokerOnly: ChkobeRules = { ...CHKOBE_RULES, specialCards: { ...CHKOBE_RULES.specialCards, JOKER: { ...CHKOBE_RULES.specialCards['JOKER']!, stackable: true, stackableWith: ['JOKER'] } } };
  assert.equal(canPlay(owing7, blackJoker, 'p2', jokerOnly), false);
  assert.equal(canPlay(owingJoker, blackJoker, 'p2', jokerOnly), true);
});

test('wild jokers, the original engine\'s rule, stay available as an option: playable on anything, even on a pickup you owe', () => {
  assert.equal(canPlay(table(card('5', 'hearts')), blackJoker, 'p1', WILD_JOKER_RULES), true);
  assert.equal(canPlay(table(card('5', 'clubs')), redJoker, 'p1', WILD_JOKER_RULES), true);
  const owing = table(card('7', 'hearts'), [5, 5, 5], { currentTurn: 1, pendingPickup: { total: 2, targetPlayerIndex: 1 } });
  assert.equal(canPlay(owing, redJoker, 'p2', WILD_JOKER_RULES), true, 'the wild joker is allowed even on a pickup');
  const r = ok(applyPlay(owing, { playerId: 'p2', card: redJoker }, WILD_JOKER_RULES));
  assert.deepEqual(r.table.pendingPickup, { total: 2, targetPlayerIndex: 1 }, 'the pickup is neither stacked nor cleared, and the joker adds no 4');
  assert.equal(r.table.currentTurn, 1, 'it is still the same player\'s turn');
});

test('kept as the original: in last_standing a player who has finished is not skipped', () => {
  const rules: ChkobeRules = { ...CHKOBE_RULES, winCondition: 'last_standing' };
  const t = table(card('5', 'hearts'), [0, 3, 3, 3], {
    currentTurn: 3, finishedPlayers: ['p1'],
    players: [
      { id: 'p1', handCount: 0, declaredCheck: false, position: 1 }, { id: 'p2', handCount: 3, declaredCheck: false },
      { id: 'p3', handCount: 3, declaredCheck: false }, { id: 'p4', handCount: 3, declaredCheck: false },
    ],
  });
  const r = ok(applyPlay(t, { playerId: 'p4', card: card('K', 'hearts') }, rules));
  assert.equal(r.table.currentTurn, 0, 'play passes to p1, who already finished and has no cards');
});

// ── placesPaid: several places before the game ends (optional, off by default) ──
test('placesPaid is not set in the shipped rules, and 1 or nothing is the original game: the first to empty their hand ends it', () => {
  assert.equal('placesPaid' in CHKOBE_RULES, false);
  for (const placesPaid of [undefined, 1]) {
    const rules: ChkobeRules = { ...CHKOBE_RULES, ...(placesPaid ? { placesPaid } : {}) };
    const r = ok(applyPlay(table(card('5', 'hearts'), [1, 3, 3, 3]), { playerId: 'p1', card: card('K', 'hearts') }, rules));
    assert.equal(r.table.gameOver, true);
    assert.deepEqual(r.table.winners, ['p1']);
    assert.deepEqual(r.table.finishedPlayers, ['p1']);
  }
});

test('placesPaid 2 with four players: the first to empty does not end it, the second does, and the places are the finishing order', () => {
  const rules: ChkobeRules = { ...CHKOBE_RULES, placesPaid: 2 };
  const first = ok(applyPlay(table(card('5', 'hearts'), [1, 3, 1, 3]), { playerId: 'p1', card: card('K', 'hearts') }, rules));
  assert.equal(first.table.gameOver, false);
  assert.deepEqual(first.table.finishedPlayers, ['p1']);
  assert.equal(first.table.currentTurn, 1);
  assert.ok(!first.events.some((e) => e.type === 'game_over'));
  const second = ok(applyPlay(
    { ...first.table, currentTurn: 2, discardPile: [card('9', 'clubs'), card('5', 'hearts')] },
    { playerId: 'p3', card: card('Q', 'hearts') }, rules,
  ));
  assert.equal(second.table.gameOver, true);
  assert.deepEqual(second.table.winners, ['p1', 'p3']);
  assert.deepEqual(second.table.players.map((p) => p.position), [1, undefined, 2, undefined], 'the two still playing get no place');
});

test('placesPaid 3 with four players ends with three places, and one more than the players left behind is the same as playing to the end', () => {
  const rules: ChkobeRules = { ...CHKOBE_RULES, placesPaid: 3 };
  let t = table(card('5', 'hearts'), [1, 1, 1, 4]);
  let r = ok(applyPlay(t, { playerId: 'p1', card: card('K', 'hearts') }, rules));
  assert.equal(r.table.gameOver, false);
  r = ok(applyPlay({ ...r.table, currentTurn: 1, discardPile: [card('9', 'clubs'), card('5', 'hearts')] }, { playerId: 'p2', card: card('K', 'hearts') }, rules));
  assert.equal(r.table.gameOver, false);
  r = ok(applyPlay({ ...r.table, currentTurn: 2, discardPile: [card('9', 'clubs'), card('5', 'hearts')] }, { playerId: 'p3', card: card('K', 'hearts') }, rules));
  // three finished and one player is left: that player takes the last place, exactly as if the game were played to the end
  assert.deepEqual([r.table.gameOver, r.table.winners, r.table.players.map((p) => p.position)], [true, ['p1', 'p2', 'p3', 'p4'], [1, 2, 3, 4]]);
});

test('placesPaid 2 with three players: after the second finishes one player is left, who is placed last', () => {
  const rules: ChkobeRules = { ...CHKOBE_RULES, placesPaid: 2 };
  let r = ok(applyPlay(table(card('5', 'hearts'), [1, 3, 1]), { playerId: 'p1', card: card('K', 'hearts') }, rules));
  assert.equal(r.table.gameOver, false);
  r = ok(applyPlay({ ...r.table, currentTurn: 2, discardPile: [card('9', 'clubs'), card('5', 'hearts')] }, { playerId: 'p3', card: card('Q', 'hearts') }, rules));
  assert.deepEqual([r.table.gameOver, r.table.winners, r.table.players.map((p) => p.position)], [true, ['p1', 'p3', 'p2'], [1, 3, 2]]);
});

test('placesPaid is ignored in teams (the first to empty wins for the whole team) and with a bad value', () => {
  const teams = ok(applyPlay(table(card('5', 'hearts'), [1, 5, 5, 5]), { playerId: 'p1', card: card('K', 'hearts') }, { ...CHKOBE_RULES, placesPaid: 3 }, { groups: [['p1', 'p3'], ['p2', 'p4']] }));
  assert.deepEqual([teams.table.gameOver, teams.table.winners], [true, ['p1', 'p3']]);
  for (const bad of [0, -2, 1.5, NaN, Infinity]) {
    const r = ok(applyPlay(table(card('5', 'hearts'), [1, 3, 3, 3]), { playerId: 'p1', card: card('K', 'hearts') }, { ...CHKOBE_RULES, placesPaid: bad }));
    assert.equal(r.table.gameOver, true, String(bad));
  }
});
