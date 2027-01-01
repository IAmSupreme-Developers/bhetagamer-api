/**
 * The match record is built from public information only (what was played, how many cards were drawn, check calls, leavers).
 * Its proof: every game is played on the ORIGINAL engine (reference/), which holds the hidden hands and deck; the public actions
 * are noted as they happen, and the record built from them must end on exactly the public table the original engine ends on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChkobeEngine } from '../reference/ChkobeEngine';
import type { Suit } from '../reference/ChkobeEngine';
import { buildMatchRecord, CHKOBE_RULES, RULES_VERSION } from '../src/index';
import type { ChkobeAction, ChkobeMatchSetup, ChkobeRules } from '../src/index';
import { VARIANTS, mulberry32, norm, playersFor, seedGlobalRandom, tableOf, withRandom } from './helpers';

seedGlobalRandom(1); // every shuffle in this file is repeatable, including the ones in the middle of a game

const SUITS: Suit[] = ['hearts', 'diamonds', 'spades', 'clubs'];

interface Played { setup: ChkobeMatchSetup; moves: ChkobeAction[]; table: unknown; groups: string[][]; over: boolean; stats: Record<string, number> }

function playAndRecord(seed: number, rules: ChkobeRules): Played {
  const rand = mulberry32(seed * 104729 + 3);
  const { ids, groups } = playersFor(seed);
  const ref = withRandom(rand, () => new ChkobeEngine(norm(rules) as never, ids, norm(groups)));
  const refGroups = (): string[][] => norm((ref as any).groups);
  const setup: ChkobeMatchSetup = { table: tableOf(ref), groups: refGroups(), rules };
  const moves: ChkobeAction[] = [];
  const stats: Record<string, number> = {};
  const note = (k: string) => { stats[k] = (stats[k] ?? 0) + 1; };
  let owes: string | null = null; // played second to last without "check": a penalty card is charged at their next turn

  for (let step = 0; step < 700 && !ref.getState().gameOver; step++) {
    const st = ref.getState();
    const cur = st.players[st.currentTurn]!;
    if (owes === cur.id) {
      const pile = st.discardPile.length;
      const drawn = ref.applyCheckPenalty(cur.id);
      const after = ref.getState();
      moves.push({ type: 'penalty', playerId: cur.id, count: drawn.length, reshuffled: after.discardPile.length < pile, deckCount: after.deck.length });
      owes = null;
      note('penalty');
    }
    const r = rand();
    const playable = cur.hand.filter((c) => ref.canPlay(c, cur.id));
    if (r < 0.04 && st.players.length >= 3) {
      ref.removePlayer(cur.id);
      moves.push({ type: 'remove', playerId: cur.id });
      note('remove');
    } else if (playable.length > 0 && r < 0.93) {
      const card = playable[Math.floor(rand() * playable.length)]!;
      const declaredSuit = card.rank === 'J' && rand() < 0.9 ? SUITS[Math.floor(rand() * 4)] : undefined;
      assert.equal(ref.playCard(cur.id, card.id, declaredSuit), null);
      moves.push({ type: 'play', playerId: cur.id, card: norm(card), ...(declaredSuit ? { declaredSuit } : {}) });
      note('play');
      if (ref.getState().players.find((p) => p.id === cur.id)?.hand.length === 1 && rules.checkRequired && !ref.getState().gameOver) {
        if (rand() < 0.7) {
          if (ref.declareCheck(cur.id) === null) { moves.push({ type: 'check', playerId: cur.id }); note('check'); }
        } else {
          owes = cur.id;
        }
      }
    } else {
      const pile = st.discardPile.length;
      const result = ref.drawCards(cur.id);
      if (typeof result === 'string') continue;
      const after = ref.getState();
      const reshuffled = after.discardPile.length < pile;
      moves.push({ type: 'draw', playerId: cur.id, count: result.drawn.length, reshuffled, deckCount: after.deck.length });
      note('draw');
      if (reshuffled) note('reshuffled');
    }
  }
  return { setup, moves, table: tableOf(ref), groups: refGroups(), over: ref.getState().gameOver, stats };
}

test('no actions is the match as it started', () => {
  const { ids, groups } = playersFor(1);
  const ref = withRandom(mulberry32(5), () => new ChkobeEngine(norm(CHKOBE_RULES) as never, ids, norm(groups)));
  const setup = { table: tableOf(ref), groups: norm((ref as any).groups) };
  const out = buildMatchRecord(setup, []);
  assert.ok(out.ok);
  assert.deepEqual(out.record.snapshot, { table: setup.table, groups: setup.groups });
  assert.deepEqual(out.record.moves, []);
  assert.equal(out.record.rulesVersion, RULES_VERSION);
  assert.deepEqual(out.record.setup.rules, CHKOBE_RULES, 'the shipped rules fill in when none are given');
});

for (const variant of VARIANTS) {
  test(`${variant.name}: 120 games played on the original engine, the record ends on its public table`, () => {
    const rules = variant.make();
    const weighted = rules.winCondition === 'weighted_score';
    const totals: Record<string, number> = {};
    let finished = 0;
    let builtOk = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const played = playAndRecord(seed, rules);
      for (const [k, v] of Object.entries(played.stats)) totals[k] = (totals[k] ?? 0) + v;
      if (played.over) finished++;
      const out = buildMatchRecord(played.setup, played.moves);
      if (!out.ok) {
        // weighted_score needs every hand to settle a finishing play, which no record has
        assert.ok(weighted && out.reason === 'hands_required', `seed ${seed}: ${JSON.stringify(out)}`);
        continue;
      }
      builtOk++;
      assert.deepEqual(out.record.snapshot.table, played.table, `seed ${seed}: public table equals the original engine's`);
      assert.deepEqual(out.record.snapshot.groups, played.groups, `seed ${seed}: teams equal the original engine's`);
      assert.deepEqual(out.record.moves, played.moves, `seed ${seed}: the actions are kept`);
      const again = buildMatchRecord(out.record.setup, out.record.moves);
      assert.ok(again.ok);
      if (again.ok) assert.deepEqual(again.record, out.record, `seed ${seed}: replaying the record gives the same record`);
    }
    if (weighted) assert.equal(builtOk, 0, 'weighted_score settles on every hand, so no play of it can be recorded');
    else assert.ok(builtOk > 100, `most games should give a record, ${builtOk}`);
    assert.ok((totals.play ?? 0) > 500 && (totals.draw ?? 0) > 100, 'the generator played and drew');
    if (variant.minFinished) assert.ok(finished >= variant.minFinished, `finished ${finished}`);
    if (variant === VARIANTS[0]) assert.ok((totals.check ?? 0) > 0 && (totals.penalty ?? 0) > 0, 'check calls and penalties were exercised');
  });
}

test('the record never holds a hand or the deck, only the public table and the cards played', () => {
  const played = playAndRecord(7, CHKOBE_RULES);
  const out = buildMatchRecord(played.setup, played.moves);
  assert.ok(out.ok);
  const keys: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, path));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(path === 'setup.rules' ? 'rules.' + k : k); walk(x, path === '' && k === 'setup' ? 'setup' : path === 'setup' && k === 'rules' ? 'setup.rules' : path); }
  };
  walk(out.record, '');
  assert.deepEqual(keys.filter((k) => k === 'hand' || k === 'hands' || k === 'deck' || k === 'discards'), [], 'no hand or deck key anywhere outside the rules');
  assert.ok(keys.includes('handCount') && keys.includes('deckCount'), 'only the public counts are there');
});

test('an illegal action gives no record and says which: out of turn, a card that does not fit, check with many cards, a stranger', () => {
  const played = playAndRecord(3, CHKOBE_RULES);
  const first = played.moves.find((m) => m.type === 'play') as Extract<ChkobeAction, { type: 'play' }>;
  const { table } = played.setup;
  const cur = table.players[table.currentTurn]!.id;
  const other = table.players.find((p) => p.id !== cur)!.id;
  const s = { table: played.setup.table, groups: played.setup.groups, rules: CHKOBE_RULES };
  assert.deepEqual(buildMatchRecord(s, [{ type: 'play', playerId: other, card: first.card }]), { ok: false, reason: 'not_your_turn', at: 0 });
  assert.deepEqual(buildMatchRecord(s, [{ type: 'play', playerId: 'zed', card: first.card }]), { ok: false, reason: 'player_not_found', at: 0 });
  assert.deepEqual(buildMatchRecord(s, [{ type: 'check', playerId: cur }]), { ok: false, reason: 'needs_one_card', at: 0 });
  assert.deepEqual(buildMatchRecord(s, [{ type: 'draw', playerId: other, count: 1, reshuffled: false, deckCount: 10 }]), { ok: false, reason: 'not_your_turn', at: 0 });
  assert.deepEqual(buildMatchRecord(s, [{ type: 'remove', playerId: 'zed' }]), { ok: false, reason: 'bad_action', at: 0 });
  assert.deepEqual(buildMatchRecord(s, [null as never]), { ok: false, reason: 'bad_action', at: 0 });
  assert.deepEqual(buildMatchRecord(s, [{ type: 'jump', playerId: cur } as never]), { ok: false, reason: 'bad_action', at: 0 });
  assert.deepEqual(buildMatchRecord(s, [{ type: 'draw', playerId: cur, count: -1, reshuffled: false, deckCount: 5 }]), { ok: false, reason: 'bad_count', at: 0 });
});

test('after the game is over every further action is refused with game_over, at the index just past the last', () => {
  let found = 0;
  for (let seed = 1; seed <= 60 && found < 3; seed++) {
    const played = playAndRecord(seed, CHKOBE_RULES);
    if (!played.over) continue;
    found++;
    const who = (played.table as any).players[0].id as string;
    const extras: ChkobeAction[] = [
      { type: 'check', playerId: who },
      { type: 'remove', playerId: who },
      { type: 'draw', playerId: who, count: 1, reshuffled: false, deckCount: 1 },
      { type: 'penalty', playerId: who, count: 1, reshuffled: false, deckCount: 1 },
    ];
    for (const extra of extras) {
      assert.deepEqual(buildMatchRecord(played.setup, [...played.moves, extra]), { ok: false, reason: 'game_over', at: played.moves.length }, `seed ${seed} ${extra.type}`);
    }
  }
  assert.equal(found, 3, 'three finished games were found');
});

test('the inputs are not kept by reference, are not changed, and the record survives JSON', () => {
  const played = playAndRecord(11, CHKOBE_RULES);
  const setupBefore = JSON.stringify(played.setup);
  const movesBefore = JSON.stringify(played.moves);
  const out = buildMatchRecord(played.setup, played.moves);
  assert.ok(out.ok);
  assert.equal(JSON.stringify(played.setup), setupBefore);
  assert.equal(JSON.stringify(played.moves), movesBefore);
  assert.notEqual(out.record.setup.table, played.setup.table);
  if (played.moves[0]) assert.notEqual(out.record.moves[0], played.moves[0]);
  assert.deepEqual(JSON.parse(JSON.stringify(out.record)), out.record);
});
