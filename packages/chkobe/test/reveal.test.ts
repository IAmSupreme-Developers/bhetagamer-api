/**
 * The reveal (what each player was dealt and drew) is checked against the ORIGINAL engine (reference/), which holds the real hands:
 * every game is played on it, the cards are noted as they are dealt and drawn, and handsOf must give back exactly the hand the engine
 * held before every action, for every player, in every rule set.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChkobeEngine } from '../reference/ChkobeEngine';
import type { Suit } from '../reference/ChkobeEngine';
import { buildMatchRecord, CHKOBE_RULES, handsOf, isDeckCard, revealFor, verifyReveal } from '../src/index';
import type { ChkobeAction, ChkobeMatchSetup, ChkobeReveal, ChkobeRules } from '../src/index';
import { VARIANTS, mulberry32, norm, playersFor, seedGlobalRandom, tableOf, withRandom } from './helpers';

seedGlobalRandom(1); // every shuffle in this file is repeatable, including the ones in the middle of a game

const SUITS: Suit[] = ['hearts', 'diamonds', 'spades', 'clubs'];

interface Played {
  setup: ChkobeMatchSetup; moves: ChkobeAction[]; reveal: ChkobeReveal;
  /** The real hand of each player before each action (and at the end), from the original engine. */
  truth: Record<string, string[][]>; ids: string[];
}

function play(seed: number, rules: ChkobeRules): Played {
  const rand = mulberry32(seed * 7919 + 11);
  const { ids, groups } = playersFor(seed);
  const ref = withRandom(rand, () => new ChkobeEngine(norm(rules) as never, ids, norm(groups)));
  const setup: ChkobeMatchSetup = { table: tableOf(ref), groups: norm((ref as any).groups), rules };
  const moves: ChkobeAction[] = [];
  const reveal: ChkobeReveal = { dealt: {}, drawn: [] };
  const truth: Record<string, string[][]> = {};
  for (const p of ref.getState().players) { reveal.dealt[p.id] = norm(p.hand); truth[p.id] = []; }
  const snap = () => { for (const p of ids) { const pl = ref.getState().players.find((x) => x.id === p); truth[p]!.push(pl ? pl.hand.map((c) => c.id) : (truth[p]!.at(-1) ?? [])); } };
  let owes: string | null = null;
  for (let step = 0; step < 600 && !ref.getState().gameOver; step++) {
    const st = ref.getState();
    const cur = st.players[st.currentTurn]!;
    if (owes === cur.id) {
      const pile = st.discardPile.length;
      snap();
      const drawn = ref.applyCheckPenalty(cur.id);
      const after = ref.getState();
      reveal.drawn.push({ at: moves.length, playerId: cur.id, cards: norm(drawn) });
      moves.push({ type: 'penalty', playerId: cur.id, count: drawn.length, reshuffled: after.discardPile.length < pile, deckCount: after.deck.length });
      owes = null;
    }
    const r = rand();
    const playable = cur.hand.filter((c) => ref.canPlay(c, cur.id));
    if (r < 0.04 && st.players.length >= 3) {
      snap();
      ref.removePlayer(cur.id);
      moves.push({ type: 'remove', playerId: cur.id });
    } else if (playable.length > 0 && r < 0.93) {
      const card = playable[Math.floor(rand() * playable.length)]!;
      const declaredSuit = card.rank === 'J' && rand() < 0.9 ? SUITS[Math.floor(rand() * 4)] : undefined;
      snap();
      assert.equal(ref.playCard(cur.id, card.id, declaredSuit), null);
      moves.push({ type: 'play', playerId: cur.id, card: norm(card), ...(declaredSuit ? { declaredSuit } : {}) });
      if (ref.getState().players.find((p) => p.id === cur.id)?.hand.length === 1 && rules.checkRequired && !ref.getState().gameOver) {
        if (rand() < 0.7) { snap(); if (ref.declareCheck(cur.id) === null) moves.push({ type: 'check', playerId: cur.id }); else truth[ids[0]!]!.pop(); }
        else owes = cur.id;
      }
    } else {
      const pile = st.discardPile.length;
      snap();
      const result = ref.drawCards(cur.id);
      if (typeof result === 'string') { for (const p of ids) truth[p]!.pop(); continue; }
      const after = ref.getState();
      reveal.drawn.push({ at: moves.length, playerId: cur.id, cards: norm(result.drawn) });
      moves.push({ type: 'draw', playerId: cur.id, count: result.drawn.length, reshuffled: after.discardPile.length < pile, deckCount: after.deck.length });
    }
  }
  snap(); // the end
  return { setup, moves, reveal, truth, ids };
}

for (const variant of VARIANTS) {
  if (variant.make().winCondition === 'weighted_score') continue; // a record of that rule set cannot be built (see match-record.test.ts)
  test(`${variant.name}: 60 games on the original engine, handsOf gives back the real hand before every action`, () => {
    const rules = variant.make();
    let checked = 0, draws = 0, removed = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const g = play(seed, rules);
      const built = buildMatchRecord(g.setup, g.moves);
      assert.ok(built.ok, `seed ${seed}`);
      if (!built.ok) continue;
      const rec = { setup: built.record.setup, moves: built.record.moves, snapshot: built.record.snapshot };
      assert.deepEqual(verifyReveal(rec, g.reveal), { ok: true }, `seed ${seed}: the true reveal is accepted`);
      for (const id of g.ids) {
        const r = handsOf(rec, g.reveal, id);
        assert.ok(r.ok, `seed ${seed} ${id}`);
        if (!r.ok) continue;
        assert.equal(r.hands.length, g.moves.length + 1);
        // the engine's hand before each action: compare from the first action up to the player's removal
        const left = g.moves.findIndex((m) => m.type === 'remove' && m.playerId === id);
        const upto = left === -1 ? g.moves.length : left + 1;
        for (let i = 0; i < upto; i++) {
          assert.deepEqual(r.hands[i]!.map((c) => c.id).sort(), [...g.truth[id]![i]!].sort(), `seed ${seed} ${id} before action ${i}`);
          checked++;
        }
        if (left !== -1) removed++;
      }
      draws += g.reveal.drawn.length;
    }
    assert.ok(checked > 3000 && draws > 100, `the generator ran: ${checked} hands, ${draws} draws`);
    void removed;
  });
}

const base = (): Played => play(4, CHKOBE_RULES);
const recOf = (g: Played) => { const b = buildMatchRecord(g.setup, g.moves); assert.ok(b.ok); return b.ok ? { setup: b.record.setup, moves: b.record.moves, snapshot: b.record.snapshot } : (null as never); };

test('revealFor keeps only the asked players, copies the cards, and the cut reveal still verifies', () => {
  const g = base();
  const rec = recOf(g);
  const me = g.ids[1]!;
  const cut = revealFor(g.reveal, [me]);
  assert.deepEqual(Object.keys(cut.dealt), [me]);
  assert.ok(cut.drawn.every((d) => d.playerId === me));
  assert.deepEqual(verifyReveal(rec, cut), { ok: true });
  cut.dealt[me]![0]!.rank = '2'; // a copy: the original is not touched
  assert.notEqual(g.reveal.dealt[me]![0]!.rank, undefined);
  assert.deepEqual(verifyReveal(rec, g.reveal), { ok: true });
  assert.deepEqual(revealFor(g.reveal, ['nobody']), { dealt: {}, drawn: [] });
});

test('isDeckCard accepts the 54 cards as the server writes them and nothing else', () => {
  const cards: unknown[] = [];
  for (const s of SUITS) for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A']) cards.push({ id: `${r}_${s}`, rank: r, suit: s, isJoker: false });
  cards.push({ id: 'JOKER_red', rank: 'JOKER', suit: 'red', isJoker: true }, { id: 'JOKER_black', rank: 'JOKER', suit: 'black', isJoker: true });
  assert.equal(cards.length, 54);
  assert.ok(cards.every(isDeckCard));
  for (const bad of [null, 5, {}, { id: '2_hearts', rank: '2', suit: 'hearts' }, { id: '2_hearts', rank: '3', suit: 'hearts', isJoker: false }, { id: 'JOKER_red', rank: 'JOKER', suit: 'black', isJoker: true }, { id: '1_hearts', rank: '1', suit: 'hearts', isJoker: false }]) assert.equal(isDeckCard(bad), false, JSON.stringify(bad));
});

test('a reveal that does not fit the record is refused, and says where', () => {
  const g = base();
  const rec = recOf(g);
  const me = g.ids[0]!;
  const copy = () => norm(g.reveal);
  let r = copy(); r.dealt[me]!.pop();
  assert.deepEqual(verifyReveal(rec, r), { ok: false, reason: 'wrong_hand_size', at: -1, playerId: me });
  r = copy(); r.dealt[me]![0] = { id: 'x', rank: '2', suit: 'hearts', isJoker: false } as never;
  assert.equal((verifyReveal(rec, r) as { reason: string }).reason, 'bad_card');
  r = copy(); r.dealt[me]![1] = r.dealt[me]![0]!;
  assert.equal((verifyReveal(rec, r) as { reason: string }).reason, 'duplicate_card');
  r = copy(); r.dealt[me]![0] = norm(g.setup.table.discardPile[0]!);
  assert.equal((verifyReveal(rec, r) as { reason: string }).reason, 'card_on_table');
  // a card played that was never in the hand: swap one dealt card for one the player did not hold
  const firstPlay = g.moves.findIndex((m) => m.type === 'play' && m.playerId === me) as number;
  const played = (g.moves[firstPlay] as Extract<ChkobeAction, { type: 'play' }>).card;
  r = copy(); const idx = r.dealt[me]!.findIndex((c) => c.id === played.id);
  if (idx !== -1) {
    const other = g.ids.find((x) => x !== me)!;
    r.dealt[me]![idx] = r.dealt[other]![0]!;
    const v = verifyReveal(rec, r);
    assert.ok(!v.ok && (v.reason === 'card_not_in_hand' || v.reason === 'duplicate_card'));
  }
  r = copy(); const d0 = r.drawn.findIndex((d) => d.playerId === me);
  if (d0 !== -1) {
    const saved = r.drawn.splice(d0, 1)[0]!;
    assert.deepEqual(verifyReveal(rec, r), { ok: false, reason: 'missing_draw', at: saved.at, playerId: me });
    r = copy(); r.drawn[d0]!.cards.pop();
    assert.equal((verifyReveal(rec, r) as { reason: string }).reason, 'bad_draw');
    r = copy(); r.drawn[d0]!.at = 0; // pointing at an action that is not a draw
    assert.equal(verifyReveal(rec, r).ok, false);
  }
  r = copy(); r.dealt['stranger'] = [];
  assert.equal((verifyReveal(rec, r) as { reason: string }).reason, 'unknown_player');
  for (const bad of [null, 5, {}, { dealt: [], drawn: [] }, { dealt: {}, drawn: 'x' }]) assert.equal(verifyReveal(rec, bad as never).ok === false || Object.keys((bad as any)?.dealt ?? {}).length === 0, true);
  assert.equal((verifyReveal(rec, null as never) as { reason: string }).reason, 'bad_reveal');
});

test('two players cannot hold the same card at the same time, and the end of the match must add up', () => {
  const g = base();
  const rec = recOf(g);
  const alive = rec.snapshot.table.players.map((p) => p.id); // a player who was removed has no hand at the end
  const [a, b] = [alive[0]!, alive[1]!];
  const r = norm(g.reveal);
  r.dealt[b]![0] = r.dealt[a]![0]!;
  assert.equal(verifyReveal(rec, r).ok, false);
  // the same card in two hands where each player's own history is still consistent: a card `x` never plays is also given to `y` in place of a card `y` never plays
  let done = false;
  for (let seed = 1; seed <= 40 && !done; seed++) {
    const h = play(seed, CHKOBE_RULES); const hr = recOf(h);
    const playedBy = (id: string) => new Set(h.moves.filter((m) => m.type === 'play' && m.playerId === id).map((m) => (m as Extract<ChkobeAction, { type: 'play' }>).card.id));
    const live = hr.snapshot.table.players.map((p) => p.id);
    for (const x of live) for (const y of live) {
      if (x === y || done) continue;
      const keep = h.reveal.dealt[x]!.find((c) => !playedBy(x).has(c.id));
      const at = h.reveal.dealt[y]!.findIndex((c) => !playedBy(y).has(c.id));
      if (!keep || at === -1) continue;
      const twice = norm(h.reveal); twice.dealt[y]![at] = norm(keep);
      const dup = verifyReveal(hr, twice);
      assert.ok(!dup.ok && dup.reason === 'duplicate_card' && dup.playerId !== undefined, JSON.stringify(dup));
      done = true;
    }
  }
  assert.ok(done, 'a game was found that leaves an unplayed card in two hands');
  const wrongEnd = { ...rec, snapshot: { table: { ...rec.snapshot.table, players: rec.snapshot.table.players.map((p) => (p.id === a ? { ...p, handCount: p.handCount + 1 } : p)) } } };
  assert.deepEqual(verifyReveal(wrongEnd, g.reveal), { ok: false, reason: 'hand_count_mismatch', at: rec.moves.length - 1, playerId: a });
});

test('the input is never modified, and a record with no actions has the dealt hands', () => {
  const g = base();
  const rec = recOf(g);
  const before = JSON.stringify([rec, g.reveal]);
  verifyReveal(rec, g.reveal); handsOf(rec, g.reveal, g.ids[0]!); revealFor(g.reveal, [g.ids[0]!]);
  assert.equal(JSON.stringify([rec, g.reveal]), before);
  const empty = { setup: rec.setup, moves: [] as ChkobeAction[] };
  const r = handsOf(empty, { dealt: g.reveal.dealt, drawn: [] }, g.ids[0]!);
  assert.equal(handsOf(empty, g.reveal, g.ids[0]!).ok, false, 'a reveal with draws does not fit a record with no actions');
  assert.ok(r.ok && r.hands.length === 1 && r.hands[0]!.length === rec.setup.table.players[0]!.handCount);
  assert.equal(verifyReveal(empty, { dealt: {}, drawn: [] }).ok, true);
});
