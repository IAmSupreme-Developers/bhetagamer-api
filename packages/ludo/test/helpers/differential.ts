// Differential driver (plan section 6.1): plays the same game on the ORIGINAL
// engine (reference/) and on the package, and compares the outcome and the
// complete wire state after every action. A difference is a bug in the
// package, never in the reference. Test-only.
import assert from 'node:assert/strict';
import { LudoEngine } from '../../reference/LudoEngine';
import {
  LUDO_RULES as REF_RULES,
  LUDO_RULES_CLASSIC as REF_CLASSIC,
  LUDO_RULES_FAST as REF_FAST,
} from '../../reference/rules';
import type { LudoRules as RefRules } from '../../reference/rules';
import { applyMove, applyRoll, initialState, removePlayer } from '../../src/engine';
import { legalTokenMoves } from '../../src/movement';
import { LUDO_COLORS } from '../../src/constants';
import { LUDO_RULES, LUDO_RULES_CLASSIC, LUDO_RULES_FAST, resolveRules } from '../../src/rules';
import { LEGACY_ERROR_TEXT, fromWire, toWire } from '../../src/wire';
import type { Applied, LudoColor, LudoEvent, LudoRules, LudoState } from '../../src/types';
import { forceRoll, mulberry32 } from './reference';

/** The package functions under test. A test can swap in a deliberately broken copy to prove the harness notices. */
export interface Impl {
  initialState: typeof initialState;
  applyRoll: typeof applyRoll;
  applyMove: typeof applyMove;
  removePlayer: typeof removePlayer;
  toWire: typeof toWire;
  fromWire: typeof fromWire;
}
export const REAL_IMPL: Impl = { initialState, applyRoll, applyMove, removePlayer, toWire, fromWire };

export interface RuleCell {
  name: string;
  pkg: LudoRules;
  ref: RefRules;
}

const refWith = (o: Partial<RefRules>): RefRules => ({ ...REF_RULES, safeSquares: REF_RULES.safeSquares.slice(), ...o });

/** The six rule sets of plan section 6.1. */
export const RULE_CELLS: RuleCell[] = [
  { name: 'default', pkg: LUDO_RULES, ref: REF_RULES },
  { name: 'CLASSIC', pkg: LUDO_RULES_CLASSIC, ref: REF_CLASSIC },
  { name: 'FAST', pkg: LUDO_RULES_FAST, ref: REF_FAST },
  { name: 'sixesToStart2', pkg: resolveRules({ sixesToStart: 2 }), ref: refWith({ sixesToStart: 2 }) },
  { name: 'noSixExtraRoll', pkg: resolveRules({ sixGrantsExtraRoll: false }), ref: refWith({ sixGrantsExtraRoll: false }) },
  {
    name: 'allExtraRollsAndBlock',
    pkg: resolveRules({ sixGrantsExtraRoll: true, captureGrantsExtraRoll: true, finishGrantsExtraRoll: true, stackBlocksPath: true }),
    ref: refWith({ sixGrantsExtraRoll: true, captureGrantsExtraRoll: true, finishGrantsExtraRoll: true, stackBlocksPath: true }),
  },
];

export interface Stats {
  games: number;
  actions: number;
  truncated: number;
  stalledByRemoval: number;
  injectedStates: number;
  rejections: number;
  removals: number;
  rankedRemovals: number;
  captures: number;
  multiCaptures: number;
  stacked: number;
  finished: number;
  threeSixes: number;
  noMoves: number;
  gameOvers: number;
  rejectionReasons: Record<string, number>;
}
export const newStats = (): Stats => ({
  games: 0, actions: 0, truncated: 0, stalledByRemoval: 0, injectedStates: 0, rejections: 0, removals: 0, rankedRemovals: 0, captures: 0, multiCaptures: 0,
  stacked: 0, finished: 0, threeSixes: 0, noMoves: 0, gameOvers: 0, rejectionReasons: {},
});
export function addStats(into: Stats, from: Stats): void {
  for (const k of Object.keys(from) as Array<keyof Stats>) {
    if (k === 'rejectionReasons') {
      for (const r of Object.keys(from.rejectionReasons)) into.rejectionReasons[r] = (into.rejectionReasons[r] || 0) + from.rejectionReasons[r];
    } else {
      (into[k] as number) += from[k] as number;
    }
  }
}

export const MAX_STEPS = 20_000;
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Fast path: identical JSON. Otherwise deepStrictEqual (passes if only key order differs, throws a real diff if not). */
function assertSame(actual: unknown, expected: unknown, ctx: string): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) return;
  assert.deepStrictEqual(json(actual), json(expected), ctx);
}

type RefResult = ReturnType<LudoEngine['rollDice']>;

/** Outcome check: the reference's string must be the legacy text of the package's reason; success must match success. */
function assertSameOutcome(ref: RefResult, pkg: Applied, ctx: string): void {
  if (typeof ref === 'string') {
    assert.equal(pkg.ok, false, `${ctx}: reference rejected (${ref}) but package accepted`);
    if (!pkg.ok) {
      assert.equal(
        (LEGACY_ERROR_TEXT as Record<string, string>)[pkg.reason],
        ref,
        `${ctx}: reference said "${ref}", package said ${pkg.reason}`,
      );
    }
  } else {
    assert.equal(pkg.ok, true, `${ctx}: reference accepted but package rejected (${pkg.ok ? '' : pkg.reason})`);
  }
}

export interface GameOpts {
  seed: number;
  cell: RuleCell;
  nPlayers: number;
  sixesHeavy: boolean;
  shuffleColors: boolean;
  impl?: Impl;
  /** Called with the final canonical state when the game ends or hits the step cap. */
  onEnd?: (state: LudoState) => void;
}

export function playGame(o: GameOpts): Stats {
  const impl = o.impl || REAL_IMPL;
  const rng = mulberry32(o.seed);
  const stats = newStats();
  stats.games = 1;
  const ids = Array.from({ length: o.nPlayers }, (_, i) => `p${i}`);
  let colors: LudoColor[] | undefined;
  if (o.shuffleColors) {
    const pool = LUDO_COLORS.slice();
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
    }
    colors = pool.slice(0, o.nPlayers);
  }
  const refRules = o.cell.ref;
  const pkgRules = o.cell.pkg;
  const tag = (step: number, what: string) => `[${o.cell.name} n=${o.nPlayers} seed=${o.seed} step=${step}] ${what}`;

  const ref = new LudoEngine(refRules, ids, colors);
  let st: LudoState = impl.initialState(ids, colors, pkgRules);
  let events: LudoEvent[] = [];
  const view = () => impl.toWire(st, { events, rules: pkgRules });
  assertSame(view(), ref.getState(), tag(0, 'initial state'));

  const pickDice = () => (o.sixesHeavy && rng() < 0.5 ? 6 : Math.floor(rng() * 6) + 1);

  const count = (evs: LudoEvent[]) => {
    let caps = 0;
    for (const e of evs) {
      if (e.type === 'captured') { caps++; stats.captures++; }
      else if (e.type === 'stacked') stats.stacked++;
      else if (e.type === 'finished') stats.finished++;
      else if (e.type === 'turn_passed' && e.reason === 'three_sixes') stats.threeSixes++;
      else if (e.type === 'turn_passed' && e.reason === 'no_moves') stats.noMoves++;
    }
    if (caps > 1) stats.multiCaptures++;
  };
  const reject = (a: Applied) => {
    if (!a.ok) {
      stats.rejections++;
      stats.rejectionReasons[a.reason] = (stats.rejectionReasons[a.reason] || 0) + 1;
    }
  };

  let probesAfterEnd = 0;
  for (let step = 1; step <= MAX_STEPS; step++) {
    if (st.gameOver && ++probesAfterEnd > 3) break;
    // Removals can leave only finished players with gameOver still false (removePlayer never sets it;
    // the real server ends the game itself when one player would remain). Nothing more can happen.
    if (!st.gameOver && st.players.every(p => p.tokens.every(t => t.finished))) { stats.stalledByRemoval++; break; }
    stats.actions++;
    const n = st.players.length;
    const cur = st.players[st.currentTurn];
    const r = rng();

    if (r < 0.01 && n >= 2 && !st.gameOver) {
      // Removal: the current player (as AFK does), or, when no die is pending, any other player.
      let victim = cur.id;
      if (!st.rolled && rng() < 0.5) victim = st.players[Math.floor(rng() * n)].id;
      const victimWasRanked = st.players.find(p => p.id === victim)!.rank !== undefined;
      ref.removePlayer(victim);
      if (victimWasRanked) {
        // Q10: the original keeps an in-memory finish counter that still counts a removed ranked
        // player; the package (by decision, plan 4.5) derives the next rank from the state it sees.
        // A Redis rehydrate does the same re-derivation in production (loadState), so re-sync the
        // reference's counter exactly that way. The divergence itself is pinned in engine.test.ts.
        ref.loadState(ref.getState());
        stats.rankedRemovals++;
      }
      st = impl.removePlayer(st, victim);
      stats.removals++;
      assertSame(view(), ref.getState(), tag(step, `removePlayer ${victim}`));
    } else {
      // Choose an action: mostly sensible, sometimes random (to compare rejections and precedence).
      let kind: 'roll' | 'move';
      let playerId = cur.id;
      let tokenId = '';
      // Only needed for token picks (a pending die, or a random probe).
      const legal = st.rolled || r < 0.3 ? legalTokenMoves(st, pkgRules) : [];
      if (r < 0.3) {
        kind = rng() < 0.5 ? 'roll' : 'move';
        const q = rng();
        if (q < 0.25) playerId = st.players[Math.floor(rng() * n)].id;
        else if (q < 0.4) playerId = 'ghost';
        const t = rng();
        if (t < 0.4 && legal.length) tokenId = legal[Math.floor(rng() * legal.length)];
        else if (t < 0.8) tokenId = cur.tokens[Math.floor(rng() * cur.tokens.length)].id;
        else if (t < 0.9) { const other = st.players[Math.floor(rng() * n)]; tokenId = other.tokens[Math.floor(rng() * other.tokens.length)].id; }
        else tokenId = 'bogus_9';
      } else if (!st.rolled) {
        kind = 'roll';
      } else {
        kind = 'move';
        tokenId = legal.length ? legal[Math.floor(rng() * legal.length)] : cur.tokens[0].id;
      }

      if (kind === 'roll') {
        const dice = pickDice();
        const rr = forceRoll(ref, playerId, dice);
        const pr = impl.applyRoll(st, { playerId, dice }, pkgRules);
        const ctx = tag(step, `roll ${playerId} dice=${dice}`);
        assertSameOutcome(rr, pr, ctx);
        reject(pr);
        if (pr.ok) { st = pr.state; events = pr.events; count(events); }
        assertSame(view(), ref.getState(), ctx);
      } else {
        const rr = ref.moveToken(playerId, tokenId);
        const pr = impl.applyMove(st, { playerId, tokenId }, pkgRules);
        const ctx = tag(step, `move ${playerId} ${tokenId}`);
        assertSameOutcome(rr, pr, ctx);
        reject(pr);
        if (pr.ok) { st = pr.state; events = pr.events; count(events); }
        assertSame(view(), ref.getState(), ctx);
      }
    }

    if (st.gameOver && probesAfterEnd === 0) stats.gameOvers++;

    // State injection: every 10th state is loaded into fresh engines on both sides and every die (and every token) is tried.
    if (step % 10 === 0) {
      inject(step);
    }
  }
  if (!st.gameOver && !st.players.every(p => p.tokens.every(t => t.finished))) stats.truncated++;
  if (o.onEnd) o.onEnd(st);
  return stats;

  function loadRef(wire: unknown): LudoEngine {
    const e = new LudoEngine(refRules, ids, colors);
    e.loadState(json(wire) as ReturnType<LudoEngine['getState']>);
    return e;
  }

  function inject(step: number): void {
    const wire = ref.getState();
    const parsed = impl.fromWire(json(wire));
    assert.equal(parsed.ok, true, tag(step, `fromWire rejected the reference state: ${parsed.ok ? '' : parsed.reason}`));
    if (!parsed.ok) return;
    stats.injectedStates++;
    const base = parsed.state;
    const curId = base.players[base.currentTurn].id;

    const tryMoves = (rolledWire: unknown, from: LudoState) => {
      const cur2 = from.players[from.currentTurn];
      const ids2 = cur2.tokens.map(t => t.id).concat(['bogus_9']);
      for (const tokenId of ids2) {
        const e = loadRef(rolledWire);
        const rr = e.moveToken(cur2.id, tokenId);
        const pr = impl.applyMove(from, { playerId: cur2.id, tokenId }, pkgRules);
        const ctx = tag(step, `injected move ${tokenId}`);
        assertSameOutcome(rr, pr, ctx);
        if (pr.ok) assertSame(impl.toWire(pr.state, { events: pr.events, rules: pkgRules }), e.getState(), ctx);
      }
    };

    if (!base.rolled && !base.gameOver) {
      for (let dice = 1; dice <= 6; dice++) {
        const e = loadRef(wire);
        const rr = forceRoll(e, curId, dice);
        const pr = impl.applyRoll(base, { playerId: curId, dice }, pkgRules);
        const ctx = tag(step, `injected roll dice=${dice}`);
        assertSameOutcome(rr, pr, ctx);
        if (pr.ok && typeof rr !== 'string') {
          assertSame(impl.toWire(pr.state, { events: pr.events, rules: pkgRules }), rr, ctx);
          if (pr.state.rolled) tryMoves(rr, pr.state);
        }
      }
    } else {
      tryMoves(wire, base);
    }
  }
}
