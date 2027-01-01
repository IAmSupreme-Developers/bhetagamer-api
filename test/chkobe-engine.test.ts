/**
 * The server's ChkobeEngine now takes its table rules from @beta-gamer/chkobe. This proves nothing changed for the
 * server: the new engine and the ORIGINAL engine (kept verbatim in packages/chkobe/reference) play the same games side
 * by side, each operation given the same random numbers, and the WHOLE hidden state (the deck, every hand, the discard
 * pile, the teams) must be identical after every step, along with every answer the engine gives back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChkobeEngine as NewEngine } from '../src/lib/games/chkobe/ChkobeEngine';
import { ChkobeEngine as OriginalEngine } from '../packages/chkobe/reference/ChkobeEngine';
import { CHKOBE_MATCH_CONFIG, CHKOBE_MAX_PLAYERS, CHKOBE_MIN_PLAYERS, CHKOBE_RULES } from '../src/lib/games/chkobe/rules';
import { VARIANTS, mulberry32, norm, playersFor, withRandom } from '../packages/chkobe/test/helpers';
import type { Suit } from '../src/lib/games/chkobe/ChkobeEngine';

const SUITS: Suit[] = ['hearts', 'diamonds', 'spades', 'clubs'];
const GAMES_PER_VARIANT = 40;
const MAX_STEPS = 500;

const BOT_BIAS = { p2: { difficulty: 'hard' as const, elo: 1500 }, p3: { difficulty: 'medium' as const } };

function playGame(seed: number, rules: any, stats: Record<string, number>): void {
  const rand = mulberry32(seed * 104729 + 7);
  const { ids, groups } = playersFor(seed);
  // Every operation gets the same random numbers on both engines, so shuffles and draws come out the same.
  const both = <A, B>(opSeed: number, a: () => A, b: () => B): [A, B] => [withRandom(mulberry32(opSeed), a), withRandom(mulberry32(opSeed), b)];

  const [orig, next] = both(
    seed,
    () => new OriginalEngine(norm(rules), ids, norm(groups), BOT_BIAS),
    () => new NewEngine(norm(rules), ids, norm(groups), BOT_BIAS),
  );

  const same = (label: string) => {
    assert.deepEqual(norm(next.getState()), norm(orig.getState()), `seed ${seed}: ${label}: full state`);
    assert.deepEqual(norm((next as any).groups), norm((orig as any).groups), `seed ${seed}: ${label}: teams`);
    for (const id of ids) assert.deepEqual(norm(next.getPublicState(id)), norm(orig.getPublicState(id)), `seed ${seed}: ${label}: public state for ${id}`);
  };
  same('after dealing');

  for (let step = 0; step < MAX_STEPS && !orig.getState().gameOver; step++) {
    const st = orig.getState();
    const cur = st.players[st.currentTurn]!;
    const opSeed = Math.floor(rand() * 2 ** 31);
    const label = `step ${step}`;

    // canPlay agrees for every card in every hand.
    for (const p of st.players) for (const c of p.hand) assert.equal(next.canPlay(c, p.id), orig.canPlay(c, p.id), `seed ${seed} ${label}: canPlay ${c.id} for ${p.id}`);

    const pick = rand();
    const playable = cur.hand.filter((c) => orig.canPlay(c, cur.id));
    const unplayable = cur.hand.filter((c) => !orig.canPlay(c, cur.id));
    let results: [unknown, unknown];

    if (pick < 0.03 && st.players.length >= 3) {
      results = both(opSeed, () => orig.removePlayer(cur.id), () => next.removePlayer(cur.id));
      stats['removed'] = (stats['removed'] ?? 0) + 1;
    } else if (pick < 0.07) {
      // Refused plays: a card that does not fit, a card not in the hand, somebody off turn, somebody unknown.
      const attempts: Array<[string, string]> = [['zzz', cur.hand[0]?.id ?? 'x'], [cur.id, 'not_a_card'], ...(unplayable[0] ? [[cur.id, unplayable[0].id] as [string, string]] : [])];
      const other = st.players.find((p) => p.id !== cur.id && p.hand.length > 0);
      if (other) attempts.push([other.id, other.hand[0]!.id]);
      const [pid, cid] = attempts[Math.floor(rand() * attempts.length)]!;
      results = both(opSeed, () => orig.playCard(pid, cid), () => next.playCard(pid, cid));
      assert.notEqual((results[0] as string | null), null, 'the original should have refused');
      stats['refused'] = (stats['refused'] ?? 0) + 1;
    } else if (pick < 0.12) {
      const target = st.players[Math.floor(rand() * st.players.length)]!.id;
      results = both(opSeed, () => orig.declareCheck(target), () => next.declareCheck(target));
    } else if (pick < 0.16) {
      const target = st.players[Math.floor(rand() * st.players.length)]!.id;
      results = both(opSeed, () => orig.applyCheckPenalty(target), () => next.applyCheckPenalty(target));
      stats['penalty'] = (stats['penalty'] ?? 0) + 1;
    } else if (playable.length > 0 && rand() < 0.92) {
      const card = playable[Math.floor(rand() * playable.length)]!;
      const suit = rand() < 0.8 ? SUITS[Math.floor(rand() * 4)] : undefined;
      results = both(opSeed, () => orig.playCard(cur.id, card.id, suit), () => next.playCard(cur.id, card.id, suit));
      assert.equal(results[0], null, 'a playable card must be accepted');
      stats['played'] = (stats['played'] ?? 0) + 1;
    } else {
      results = both(opSeed, () => orig.drawCards(cur.id), () => next.drawCards(cur.id));
      stats['drew'] = (stats['drew'] ?? 0) + 1;
    }

    const answer = (x: unknown) => (x === undefined ? null : norm(x)); // removePlayer returns nothing
    assert.deepEqual(answer(results[1]), answer(results[0]), `seed ${seed} ${label}: the answer the engine returned`);
    same(label);
  }
  stats['games'] = (stats['games'] ?? 0) + 1;
  if (orig.getState().gameOver) stats['finished'] = (stats['finished'] ?? 0) + 1;
}

for (const variant of VARIANTS) {
  test(`${variant.name}: ${GAMES_PER_VARIANT} games, new engine === original engine, whole hidden state, every step`, () => {
    const stats: Record<string, number> = {};
    for (let seed = 1; seed <= GAMES_PER_VARIANT; seed++) playGame(seed, variant.make(), stats);
    assert.equal(stats['games'], GAMES_PER_VARIANT);
    assert.ok((stats['played'] ?? 0) > 200 && (stats['drew'] ?? 0) > 50, JSON.stringify(stats));
    assert.ok((stats['refused'] ?? 0) > 10, JSON.stringify(stats));
  });
}

test('the player limits: the package agrees with the rules object, and the matchmaker default (2 groups of one) fits inside what the package allows', () => {
  assert.equal(CHKOBE_MIN_PLAYERS, CHKOBE_MATCH_CONFIG.minGroups * CHKOBE_MATCH_CONFIG.groupMinSize);
  assert.ok(CHKOBE_MATCH_CONFIG.maxGroups * CHKOBE_MATCH_CONFIG.groupMaxSize <= CHKOBE_MAX_PLAYERS);
  assert.equal(CHKOBE_MAX_PLAYERS, 8, 'a table of up to 8 single players; a tenant or Katika asks for bigger tables than the default per match');
  assert.equal(CHKOBE_MATCH_CONFIG.groupMaxSize, 1, 'one player to a group');
  assert.equal(CHKOBE_RULES.minPlayers, CHKOBE_MIN_PLAYERS);
  assert.equal(CHKOBE_RULES.maxPlayers, CHKOBE_MAX_PLAYERS);
});

test('a fresh game deals 6 cards each, a legal starter, and keeps hands out of the public state', () => {
  const engine = withRandom(mulberry32(5), () => new NewEngine(CHKOBE_RULES, ['a', 'b', 'c']));
  const state = engine.getState();
  assert.deepEqual(state.players.map((p) => p.hand.length), [6, 6, 6]);
  assert.equal(state.discardPile.length, 1);
  assert.equal(state.discardPile[0]!.isJoker, false);
  assert.ok(!['7', 'A', 'J'].includes(state.discardPile[0]!.rank), 'the starter is never a special card');
  const publicState = engine.getPublicState();
  assert.ok(publicState.players.every((p) => p.hand === undefined), 'no hands in the shared public state');
  assert.equal(engine.getPublicState('a').players.filter((p) => p.hand !== undefined).length, 1, 'only the viewer sees their own hand');
});

test('the shipped rules treat jokers by colour: a red joker goes on red cards, a black joker on black cards, either on a joker, and none on a pickup you owe', () => {
  const engine = new NewEngine(CHKOBE_RULES, ['p1', 'p2'], [['p1'], ['p2']]);
  const st = engine.getState();
  const me = st.players[st.currentTurn]!.id;
  const red = { id: 'JOKER_red', rank: 'JOKER', suit: 'red', isJoker: true } as any;
  const black = { id: 'JOKER_black', rank: 'JOKER', suit: 'black', isJoker: true } as any;
  const five = (suit: Suit) => ({ id: `5_${suit}`, rank: '5', suit, isJoker: false }) as any;

  for (const suit of SUITS) {
    st.discardPile.push(five(suit));
    const redSuit = suit === 'hearts' || suit === 'diamonds';
    assert.equal(engine.canPlay(red, me), redSuit, `red joker on ${suit}`);
    assert.equal(engine.canPlay(black, me), !redSuit, `black joker on ${suit}`);
  }
  for (const top of [red, black]) {
    st.discardPile.push(top);
    assert.equal(engine.canPlay(red, me), true);
    assert.equal(engine.canPlay(black, me), true);
  }
  st.discardPile.push({ id: '7_hearts', rank: '7', suit: 'hearts', isJoker: false } as any);
  st.pendingPickup = { total: 2, targetPlayerIndex: st.currentTurn };
  assert.equal(engine.canPlay(red, me), false);
  assert.equal(engine.canPlay(black, me), false);
});
