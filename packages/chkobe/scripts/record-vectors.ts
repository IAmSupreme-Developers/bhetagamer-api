/**
 * Regenerates vectors/chkobe.json from the ORIGINAL engine (reference/ChkobeEngine.ts): seeded games on five rule sets,
 * a sample of the steps recorded as { table before, what was asked, what the original engine answered }.
 * The expected answers come from the original engine, not from this package, so the vectors are independent evidence.
 * Run: pnpm gen:vectors
 *
 * Vectors are DATA. Never edit the JSON to make a test pass: if a vector must change, behaviour changed, and that needs
 * a major version bump. The recorded discard pile is cut to its last three cards (the rules only ever read the top one).
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChkobeEngine } from '../reference/ChkobeEngine';
import type { Suit } from '../reference/ChkobeEngine';
import { VARIANTS, mulberry32, norm, playersFor, tableOf, withRandom } from '../test/helpers';
import { RULES_VERSION } from '../src/index';

const SUITS: Suit[] = ['hearts', 'diamonds', 'spades', 'clubs'];
const RULESET_IDS = ['shipped', 'counter_clockwise', 'last_standing', 'weighted_score', 'stacking'];
const GAMES_PER_RULESET = 6;
const RECORD_PROBABILITY = 0.1;
const MAX_STEPS = 300;
const PILE_KEPT = 3;

const rulesets: Record<string, unknown> = {};
RULESET_IDS.forEach((id, i) => { rulesets[id] = VARIANTS[i]!.make(); });

const ERROR_REASON: Record<string, string> = { 'Player not found': 'player_not_found', 'Not your turn': 'not_your_turn', 'Invalid card': 'invalid_card' };

type Vector = Record<string, unknown>;
const vectors: Vector[] = [];

function cut<T extends { discardPile: unknown[] }>(table: T, keep: number): T {
  return { ...table, discardPile: table.discardPile.slice(-keep) };
}

RULESET_IDS.forEach((rulesetId, variantIndex) => {
  const rules = VARIANTS[variantIndex]!.make();
  for (let game = 1; game <= GAMES_PER_RULESET; game++) {
    const seed = variantIndex * 100 + game;
    const rand = mulberry32(seed * 7919 + 13);
    const { ids, groups } = playersFor(seed);
    const ref = withRandom(rand, () => new ChkobeEngine(norm(rules), ids, norm(groups)));
    let step = 0;

    while (!ref.getState().gameOver && step++ < MAX_STEPS) {
      const st = ref.getState();
      const cur = st.players[st.currentTurn]!;
      const before = norm(tableOf(ref));
      const beforeCut = cut(before, PILE_KEPT);
      const record = rand() < RECORD_PROBABILITY;
      const base = { ruleset: rulesetId, groups: norm((ref as any).groups), table: beforeCut };
      const name = `${rulesetId} game ${game} step ${step}`;
      const pileBefore = st.discardPile.length;
      const playable = cur.hand.filter((c) => ref.canPlay(c, cur.id));
      const pick = rand();

      if (pick < 0.02 && st.players.length >= 3) {
        const groupsBefore = norm((ref as any).groups);
        ref.removePlayer(cur.id);
        // Removals are rare, so every one is recorded.
        vectors.push({ name, ...base, groups: groupsBefore, op: 'remove', input: { playerId: cur.id }, expect: { table: cut(norm(tableOf(ref)), PILE_KEPT), groups: norm((ref as any).groups) } });
      } else if (pick < 0.05) {
        const wrong = st.players.find((p) => p.id !== cur.id && p.hand.length > 0);
        if (wrong) {
          const err = ref.playCard(wrong.id, wrong.hand[0]!.id);
          if (record) vectors.push({ name: `${name} (off-turn play)`, ...base, op: 'play', input: { playerId: wrong.id, card: wrong.hand[0] }, expect: { ok: false, reason: ERROR_REASON[err!] } });
        }
      } else if (pick < 0.08) {
        const target = st.players[Math.floor(rand() * st.players.length)]!;
        const err = ref.declareCheck(target.id);
        if (record) vectors.push({ name, ...base, op: 'check', input: { playerId: target.id }, expect: err === null ? { ok: true, table: cut(norm(tableOf(ref)), PILE_KEPT) } : { ok: false, reason: target.hand.length !== 1 ? 'needs_one_card' : 'unknown' } });
      } else if (pick < 0.11) {
        const target = st.players[Math.floor(rand() * st.players.length)]!;
        const drawn = ref.applyCheckPenalty(target.id);
        const after = ref.getState();
        const options = { reshuffled: after.discardPile.length < pileBefore, deckCount: after.deck.length };
        if (record) vectors.push({ name, ...base, op: 'penalty', input: { playerId: target.id, drawn: drawn.length }, options, expect: { ok: true, table: cut(norm(tableOf(ref)), PILE_KEPT) } });
      } else if (playable.length > 0 && rand() < 0.9) {
        const c = playable[Math.floor(rand() * playable.length)]!;
        const declaredSuit = rand() < 0.8 ? SUITS[Math.floor(rand() * 4)] : undefined;
        const finishing = cur.hand.length === 1;
        const hands = rulesetId === 'weighted_score' && finishing
          ? Object.fromEntries(st.players.map((p) => [p.id, p.id === cur.id ? [] : p.hand.slice()]))
          : undefined;
        ref.playCard(cur.id, c.id, declaredSuit);
        if (record) {
          const after = norm(tableOf(ref));
          vectors.push({
            name, ...base, op: 'play', input: { playerId: cur.id, card: c, declaredSuit }, ...(hands ? { options: { hands: norm(hands) } } : {}),
            expect: { ok: true, table: cut(after, beforeCut.discardPile.length + 1) },
          });
        }
      } else {
        const owed = st.pendingPickup && st.pendingPickup.targetPlayerIndex === st.currentTurn;
        const result = ref.drawCards(cur.id);
        if (typeof result === 'string') continue;
        const after = ref.getState();
        const options = { reshuffled: after.discardPile.length < pileBefore, deckCount: after.deck.length };
        if (record) {
          vectors.push({ name: `${name}${owed ? ' (absorbs a pickup)' : ''}`, ...base, op: 'draw', input: { playerId: cur.id, drawn: result.drawn.length }, options, expect: { ok: true, table: cut(norm(tableOf(ref)), beforeCut.discardPile.length) } });
        }
      }
    }
  }
});

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'vectors', 'chkobe.json');
const lines = vectors.map((v) => '  ' + JSON.stringify(v)).join(',\n');
writeFileSync(out, `{"game":"chkobe","rulesVersion":${JSON.stringify(RULES_VERSION)},"rulesets":${JSON.stringify(rulesets)},"vectors":[\n${lines}\n]}\n`);
const ops = vectors.reduce<Record<string, number>>((m, v) => { m[v.op as string] = (m[v.op as string] ?? 0) + 1; return m; }, {});
console.log(`wrote ${vectors.length} vectors`, JSON.stringify(ops));
