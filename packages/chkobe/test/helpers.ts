import { CHKOBE_RULES as REFERENCE_RULES } from '../reference/rules';
import type { ChkobeEngine as ReferenceEngine } from '../reference/ChkobeEngine';
import { CHKOBE_MAX_HAND } from '../src/index';
import type { ChkobeRules, ChkobeTable } from '../src/index';

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Makes every Math.random in this test file repeatable. The tests below seed the shuffle of a NEW game, but the original engine also shuffles when it
 * refills the draw pile in the middle of a game, and that used the real Math.random: so the coverage counts ("more than 5 games ended by this win
 * condition") changed from run to run and failed now and then. One seed for the whole file makes every run identical.
 */
export function seedGlobalRandom(seed: number): void {
  Math.random = mulberry32(seed);
}

/** Runs `fn` with Math.random replaced by a seeded generator (the original engine shuffles with Math.random). */
export function withRandom<T>(rand: () => number, fn: () => T): T {
  const original = Math.random;
  Math.random = rand;
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

export const norm = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** The public table the server would broadcast for the original engine's current state. */
export function tableOf(engine: ReferenceEngine): ChkobeTable {
  const s = engine.getState();
  return norm({
    discardPile: s.discardPile,
    deckCount: s.deck.length,
    currentTurn: s.currentTurn,
    activeSuit: s.activeSuit,
    pendingPickup: s.pendingPickup,
    finishedPlayers: s.finishedPlayers,
    gameOver: s.gameOver,
    winners: s.winners,
    players: s.players.map((p) => ({ id: p.id, handCount: p.hand.length, declaredCheck: p.declaredCheck, position: p.position })),
  });
}

// The original engine deals 7 cards. The new rules never deal more than 6 (the owner's decision of 1 Jan 2027: 8 players x 6 = 48 of the 53 cards that
// can be dealt), so both engines are given 6 here and everything else is compared exactly. The one difference is pinned on its own in
// test/chkobe-deal.test.ts ("the one deliberate difference from the original engine").
const baseRules = (): ChkobeRules => ({ ...norm(REFERENCE_RULES), initialHandSize: CHKOBE_MAX_HAND }) as ChkobeRules;

export interface Variant {
  name: string;
  make: () => ChkobeRules;
  /**
   * How many of the random games must reach a winner within the step cap. With rank-only or suit-only matching a random
   * player rarely has a playable card, so those games mostly run on drawing (still checked step by step) and few finish.
   */
  minFinished?: number;
}

/** Rule sets the original engine can be configured with. The shipped rules are only the first; the rest keep every branch honest. */
export const VARIANTS: Variant[] = [
  { name: 'shipped rules (first_empty)', make: baseRules },
  { name: 'counter-clockwise turns', make: () => ({ ...baseRules(), turnDirection: 'counter_clockwise' }) },
  { name: 'last_standing', make: () => ({ ...baseRules(), winCondition: 'last_standing' }) },
  { name: 'weighted_score', make: () => ({ ...baseRules(), winCondition: 'weighted_score' }) },
  {
    name: 'stacking: 7 stacks on 7 and joker, J counters, A passes',
    make: () => {
      const r = baseRules();
      r.specialCards['7'] = { action: 'draw', amount: 2, stackable: true, stackableWith: ['7', 'JOKER'], counters: ['J'], passers: ['A'] };
      r.specialCards['JOKER'] = { action: 'draw', amount: 4, wild: true, stackable: true, stackableWith: ['JOKER', '7'], counters: ['J'] };
      return r;
    },
  },
  {
    name: 'draw 2 on no match, rank-only matching',
    make: () => ({ ...baseRules(), drawOnNoMatch: 2, matchRules: { canMatchByRank: true, canMatchBySuit: false } }),
    minFinished: 0,
  },
  {
    name: 'suit-only matching, no wild ranks, counter-clockwise last_standing',
    make: () => ({
      ...baseRules(), wildRanks: [], turnDirection: 'counter_clockwise', winCondition: 'last_standing',
      matchRules: { canMatchByRank: false, canMatchBySuit: true },
    }),
    minFinished: 5,
  },
];

export function playersFor(seed: number): { ids: string[]; groups: string[][] } {
  const count = 2 + (seed % 3);
  const ids = Array.from({ length: count }, (_, i) => `p${i + 1}`);
  const teams = count === 4 && seed % 2 === 0;
  return { ids, groups: teams ? [[ids[0]!, ids[2]!], [ids[1]!, ids[3]!]] : ids.map((id) => [id]) };
}
