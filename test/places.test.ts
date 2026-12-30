/**
 * Paid places: the tenant sets `gameRules.placesPaid` per match, ludo and chkobe end the match once that many places are decided, and the
 * end report says who took which place. The helpers are checked on their own, then the whole way through the real engines.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePlacesPaid as ludoPlaces, finishingPlaces as ludoFinishing } from '../src/lib/games/ludo/places';
import { resolvePlacesPaid as chkobePlaces, finishingPlaces as chkobeFinishing } from '../src/lib/games/chkobe/places';
import { resultGroups } from '../src/lib/games/shared/session';
import { startState, moveAction } from '../src/lib/games/ludo/actions';
import { LUDO_RULES } from '../src/lib/games/ludo/rules';
import { ChkobeEngine } from '../src/lib/games/chkobe/ChkobeEngine';
import { CHKOBE_RULES } from '../src/lib/games/chkobe/rules';
import { mulberry32, withRandom } from '../packages/chkobe/test/helpers';

for (const [game, resolve, finishing] of [['ludo', ludoPlaces, ludoFinishing], ['chkobe', chkobePlaces, chkobeFinishing]] as const) {
  test(`${game}: placesPaid is read from gameRules and only a whole number from 1 to players minus 1 counts`, () => {
    assert.equal(resolve({ placesPaid: 1 }, 4), 1);
    assert.equal(resolve({ placesPaid: 2 }, 4), 2);
    assert.equal(resolve({ placesPaid: 3 }, 4), 3);
    assert.equal(resolve({ placesPaid: 4 }, 4), undefined, 'every place is the whole game');
    assert.equal(resolve({ placesPaid: 1 }, 2), 1);
    assert.equal(resolve({ placesPaid: 2 }, 2), undefined);
    for (const bad of [0, -1, 1.5, NaN, Infinity, '2', null, undefined, true, {}, []]) assert.equal(resolve({ placesPaid: bad }, 4), undefined, String(bad));
    for (const bad of [null, undefined, 'x', 7, [], { afk: {} }, {}]) assert.equal(resolve(bad, 4), undefined);
  });

  test(`${game}: the finishing order to report is the winner first, then the others who finished, each once`, () => {
    assert.deepEqual(finishing('b', ['b', 'a', 'c']), ['b', 'a', 'c']);
    assert.deepEqual(finishing('b', ['a', 'c']), ['b', 'a', 'c'], 'a winner named by a forfeit goes first');
    assert.deepEqual(finishing(undefined, ['a', 'b']), ['a', 'b']);
    assert.deepEqual(finishing('a', undefined), ['a']);
    assert.deepEqual(finishing(undefined, undefined), []);
  });
}

test('the result groups carry a place for each player who took one, first place first, and none for the rest', () => {
  const players = [{ id: 'a', username: 'A' }, { id: 'b', username: 'B' }, { id: 'c', username: 'C' }, { id: 'd', username: 'D' }];
  const g = resultGroups(players, 'c', ['c', 'a']);
  assert.deepEqual(g.map((x) => [x.id, x.won, x.place]), [['a', false, 2], ['b', false, undefined], ['c', true, 1], ['d', false, undefined]]);
  assert.equal('place' in g[1]!, false, 'no place key at all for a player who took none');
  assert.deepEqual(resultGroups(players, 'a').map((x) => 'place' in x), [false, false, false, false], 'a game that decides no places adds none');
  assert.deepEqual(resultGroups(players, undefined, []).map((x) => x.won), [false, false, false, false]);
});

// ── ludo, all the way through the server's own actions ──
const NINE_FOR_RED = [57, 57, 57, 56];
function ludoAboutToFinish(rules: typeof LUDO_RULES) {
  const s = startState(['a', 'b', 'c', 'd'], ['red', 'blue', 'yellow', 'green'], rules);
  s.players[0]!.tokens.forEach((t, i) => { t.position = NINE_FOR_RED[i]!; t.finished = NINE_FOR_RED[i] === 57; });
  s.players[1]!.tokens.forEach((t, i) => { t.position = NINE_FOR_RED[i]!; t.finished = NINE_FOR_RED[i] === 57; });
  s.dice = 1; s.rolled = true; s.currentTurn = 0;
  return s;
}

test('ludo: a match with placesPaid 1 ends when the first player finishes, and the report says who won', () => {
  const rules = { ...LUDO_RULES, placesPaid: 1 };
  const r = moveAction(ludoAboutToFinish(rules), 'a', 'red_3', rules);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.state.gameOver, true);
    assert.deepEqual(r.state.winners, ['a']);
    assert.deepEqual(ludoFinishing('a', r.state.winners), ['a']);
  }
});

test('ludo: without placesPaid the same move does not end the match (all places are played)', () => {
  const r = moveAction(ludoAboutToFinish(LUDO_RULES), 'a', 'red_3', LUDO_RULES);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual([r.state.gameOver, r.state.winners], [false, ['a']]);
});

test('ludo: the rules a room starts with carry placesPaid into the wire state and the engine', () => {
  const rules = { ...LUDO_RULES, placesPaid: 2 };
  let s = ludoAboutToFinish(rules);
  let r = moveAction(s, 'a', 'red_3', rules);
  assert.equal(r.ok && r.state.gameOver, false, 'one of two paid places decided');
  if (!r.ok) return;
  s = r.state; s.currentTurn = 1; s.dice = 1; s.rolled = true;
  r = moveAction(s, 'b', 'blue_3', rules);
  assert.equal(r.ok && r.state.gameOver, true);
  if (r.ok) assert.deepEqual(r.state.winners, ['a', 'b']);
});

// ── chkobe, with the real engine ──
function playOut(placesPaid: number | undefined, players: number, seed: number) {
  const ids = Array.from({ length: players }, (_, i) => `p${i}`);
  const rules = placesPaid === undefined ? CHKOBE_RULES : { ...CHKOBE_RULES, placesPaid };
  const rnd = mulberry32(seed);
  return withRandom(rnd, () => {
    const e = new ChkobeEngine(rules, ids);
    let turns = 0;
    while (!e.getState().gameOver && turns < 4000) {
      const st = e.getState();
      const me = st.players[st.currentTurn]!;
      const playable = me.hand.filter((c) => e.canPlay(c, me.id));
      if (playable.length) { const c = playable[Math.floor(rnd() * playable.length)]!; e.playCard(me.id, c.id, c.rank === 'J' ? 'hearts' : undefined); }
      else e.drawCards(me.id);
      turns++;
    }
    return e.getState();
  });
}

test('chkobe: placesPaid 2 at a table of four plays on past the first finisher and ends with two places', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const st = playOut(2, 4, seed);
    assert.equal(st.gameOver, true, `seed ${seed}`);
    assert.equal(st.winners.length >= 2, true, `seed ${seed}: two places decided`);
    assert.deepEqual(st.winners.slice(0, 2), st.finishedPlayers.slice(0, 2));
    assert.equal(st.finishedPlayers.length >= 2, true);
  }
});

test('chkobe: without placesPaid, or with 1, the first to empty their hand ends the match as before', () => {
  for (const paid of [undefined, 1]) {
    for (let seed = 1; seed <= 15; seed++) {
      const st = playOut(paid, 4, seed);
      assert.equal(st.gameOver, true);
      assert.equal(st.finishedPlayers.length, 1, `placesPaid ${paid} seed ${seed}`);
    }
  }
});

test('chkobe: the engine reports the rules it plays by', () => {
  const e = withRandom(mulberry32(3), () => new ChkobeEngine({ ...CHKOBE_RULES, placesPaid: 2 }, ['a', 'b', 'c']));
  assert.equal(e.getRules().placesPaid, 2);
  assert.equal('placesPaid' in new ChkobeEngine(CHKOBE_RULES, ['a', 'b']).getRules(), false);
});
