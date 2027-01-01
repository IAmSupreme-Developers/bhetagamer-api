/**
 * The proof that the package plays exactly like the engine the server ran before.
 *
 * Each game is played on the ORIGINAL engine (reference/ChkobeEngine.ts), with a seeded Math.random so it is
 * repeatable. After every single action (a play, a draw, a check, a penalty, a player leaving, and a batch of
 * moves that must be refused) the package is asked the same thing about the same public table, and its answer
 * and resulting table must match the original's exactly. The package never sees the deck or any hand, only what
 * everybody at the table can see, plus the few facts the server passes in (the cards drawn, a reshuffle).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChkobeEngine } from '../reference/ChkobeEngine';
import type { Card, Suit } from '../reference/ChkobeEngine';
import { applyDraw, applyPenalty, applyPlay, canPlay, declareCheck, drawPlan, legalPlays, removePlayer } from '../src/index';
import type { ChkobeEvent, ChkobeRules, ChkobeTable } from '../src/index';
import { VARIANTS, mulberry32, norm, playersFor, seedGlobalRandom, tableOf, withRandom } from './helpers';

seedGlobalRandom(1); // every shuffle in this file is repeatable, including the ones in the middle of a game

const SUITS: Suit[] = ['hearts', 'diamonds', 'spades', 'clubs'];
const GAMES_PER_VARIANT = 120;
const MAX_STEPS = 700;

const REASON_FOR_ERROR: Record<string, string> = {
  'Player not found': 'player_not_found',
  'Not your turn': 'not_your_turn',
  'Invalid card': 'invalid_card',
};

interface Coverage { [key: string]: number }

function playGame(seed: number, rules: ChkobeRules, coverage: Coverage): void {
  const rand = mulberry32(seed * 7919 + 13);
  const { ids, groups } = playersFor(seed);
  const ref = withRandom(rand, () => new ChkobeEngine(norm(rules), ids, norm(groups)));
  const refGroups = (): string[][] => norm((ref as any).groups);
  let table: ChkobeTable = tableOf(ref);

  const count = (events: ChkobeEvent[]) => { for (const e of events) coverage[e.type] = (coverage[e.type] ?? 0) + 1; };
  const expectSame = (label: string) => assert.deepEqual(table, tableOf(ref), `seed ${seed}: ${label}`);

  for (let step = 0; step < MAX_STEPS && !ref.getState().gameOver; step++) {
    const st = ref.getState();
    const cur = st.players[st.currentTurn]!;
    const where = `seed ${seed} step ${step}`;

    // canPlay and legalPlays agree for every card in every hand (for the player to move and for everybody else).
    for (const p of st.players) {
      for (const c of p.hand) assert.equal(canPlay(table, c, p.id, rules), ref.canPlay(c, p.id), `${where}: canPlay ${c.id} for ${p.id}`);
    }
    assert.deepEqual(
      legalPlays(table, cur.hand, cur.id, rules).map((c) => c.id),
      cur.hand.filter((c) => ref.canPlay(c, cur.id)).map((c) => c.id),
      `${where}: legalPlays`,
    );

    const r = rand();
    const playable = cur.hand.filter((c) => ref.canPlay(c, cur.id));
    const unplayable = cur.hand.filter((c) => !ref.canPlay(c, cur.id));

    if (r < 0.04 && st.players.length >= 3) {
      // A player leaves (AFK forfeit). Only the player to move can be timed out in the real server (see afk-timers.ts),
      // so that is the case played here. Removing somebody else can leave the original engine with a pickup aimed at a
      // seat that no longer exists, after which its own canPlay throws (recorded in STATUS.md, not exercised here).
      const leaver = cur;
      const out = removePlayer(table, refGroups(), leaver.id, rules);
      ref.removePlayer(leaver.id);
      table = out.table;
      expectSame(`after ${leaver.id} left`);
      assert.deepEqual(out.groups, refGroups(), `${where}: groups after removal`);
      coverage['removed'] = (coverage['removed'] ?? 0) + 1;
    } else if (r < 0.1) {
      // Somebody who is not on turn tries to play: both refuse, nothing changes.
      const other = st.players.find((p) => p.id !== cur.id && p.hand.length > 0);
      if (other) {
        const res = applyPlay(table, { playerId: other.id, card: other.hand[0]! }, rules);
        assert.equal(ref.playCard(other.id, other.hand[0]!.id), 'Not your turn');
        assert.deepEqual(res, { ok: false, reason: 'not_your_turn' }, `${where}: off-turn play`);
        coverage['refused'] = (coverage['refused'] ?? 0) + 1;
      }
    } else if (r < 0.14 && unplayable.length > 0) {
      // A card that does not fit: both refuse.
      const card = unplayable[0]!;
      const res = applyPlay(table, { playerId: cur.id, card }, rules);
      assert.equal(ref.playCard(cur.id, card.id), 'Invalid card');
      assert.deepEqual(res, { ok: false, reason: 'invalid_card' }, `${where}: unplayable card`);
      coverage['refused'] = (coverage['refused'] ?? 0) + 1;
    } else if (r < 0.2) {
      // "Check!" (only valid with exactly one card; otherwise both refuse).
      const target = st.players[Math.floor(rand() * st.players.length)]!;
      const res = declareCheck(table, target.id);
      const err = ref.declareCheck(target.id);
      assert.equal(res.ok, err === null, `${where}: declareCheck ok`);
      if (res.ok) { table = res.table; count(res.events); }
      expectSame('after declareCheck');
    } else if (r < 0.24) {
      // The "check" penalty draw.
      const target = st.players[Math.floor(rand() * st.players.length)]!;
      const pileBefore = st.discardPile.length;
      const drawn = ref.applyCheckPenalty(target.id);
      const res = applyPenalty(table, target.id, drawn.length, {
        reshuffled: ref.getState().discardPile.length < pileBefore, deckCount: ref.getState().deck.length,
      });
      assert.ok(res.ok, `${where}: penalty`);
      if (res.ok) { table = res.table; count(res.events); }
      expectSame('after penalty');
    } else if (playable.length > 0 && rand() < 0.92) {
      // Play a legal card.
      const card: Card = playable[Math.floor(rand() * playable.length)]!;
      const declaredSuit = rand() < 0.8 ? SUITS[Math.floor(rand() * 4)] : undefined;
      const hands = Object.fromEntries(st.players.map((p) => [p.id, p.id === cur.id ? p.hand.filter((c) => c.id !== card.id) : p.hand.slice()]));
      const res = applyPlay(table, { playerId: cur.id, card, declaredSuit }, rules, { groups: refGroups(), hands });
      const err = ref.playCard(cur.id, card.id, declaredSuit);
      assert.equal(err, null, `${where}: the original refused a card the package thought legal`);
      assert.ok(res.ok, `${where}: package refused ${card.id}: ${res.ok ? '' : res.reason}`);
      if (res.ok) { table = res.table; count(res.events); }
      expectSame(`after playing ${card.id}`);
    } else {
      // Draw (a voluntary draw, or absorbing a pending pickup).
      const plan = drawPlan(table, cur.id, rules);
      assert.ok(plan.ok, `${where}: drawPlan`);
      const deckBefore = st.deck.length;
      const pileBefore = st.discardPile.length;
      const owed = st.pendingPickup && st.pendingPickup.targetPlayerIndex === st.currentTurn ? st.pendingPickup.total : null;
      const result = ref.drawCards(cur.id);
      assert.ok(typeof result !== 'string', `${where}: draw refused: ${String(result)}`);
      if (typeof result === 'string') return;
      const after = ref.getState();
      const reshuffled = after.discardPile.length < pileBefore;
      if (plan.ok) {
        assert.equal(plan.kind, owed !== null ? 'pickup' : 'voluntary', `${where}: draw kind`);
        assert.equal(plan.count, owed ?? rules.drawOnNoMatch, `${where}: draw count`);
        assert.ok(result.drawn.length <= plan.count);
      }
      const res = applyDraw(table, cur.id, result.drawn.length, rules, { reshuffled, deckCount: after.deck.length });
      assert.ok(res.ok, `${where}: applyDraw`);
      if (res.ok) { table = res.table; count(res.events); }
      expectSame('after draw');
      if (reshuffled) coverage['reshuffled'] = (coverage['reshuffled'] ?? 0) + 1;
      void deckBefore;
    }
  }
  coverage['games'] = (coverage['games'] ?? 0) + 1;
  if (ref.getState().gameOver) coverage['finishedGames'] = (coverage['finishedGames'] ?? 0) + 1;
}

for (const variant of VARIANTS) {
  test(`${variant.name}: ${GAMES_PER_VARIANT} random games match the original engine step by step`, () => {
    const coverage: Coverage = {};
    for (let seed = 1; seed <= GAMES_PER_VARIANT; seed++) playGame(seed, variant.make(), coverage);

    // The generator really did exercise the interesting branches.
    assert.equal(coverage['games'], GAMES_PER_VARIANT);
    assert.ok((coverage['finishedGames'] ?? 0) >= (variant.minFinished ?? GAMES_PER_VARIANT / 3), `too few games finished: ${JSON.stringify(coverage)}`);
    assert.ok((coverage['played'] ?? 0) > 500, `too few plays: ${JSON.stringify(coverage)}`);
    assert.ok((coverage['drew'] ?? 0) > 100, `too few draws: ${JSON.stringify(coverage)}`);
    assert.ok((coverage['refused'] ?? 0) > 20, `too few refusals: ${JSON.stringify(coverage)}`);
    assert.ok((coverage['pickup_started'] ?? 0) > 10, `too few pickups: ${JSON.stringify(coverage)}`);
    if (variant.make().specialCards['J']) assert.ok((coverage['suit_changed'] ?? 0) > 5, `too few suit changes: ${JSON.stringify(coverage)}`);
    if (variant.name.startsWith('stacking')) {
      for (const k of ['pickup_stacked', 'pickup_passed', 'pickup_countered']) assert.ok((coverage[k] ?? 0) > 0, `${k} never happened: ${JSON.stringify(coverage)}`);
    }
    if (variant.name.includes('last_standing') || variant.name.includes('weighted_score')) {
      assert.ok((coverage['game_over'] ?? 0) > 5, `no game ended by this win condition: ${JSON.stringify(coverage)}`);
    }
  });
}
