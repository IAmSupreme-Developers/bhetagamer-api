// Seeded playouts with injected dice (plan 6.4): every game ends, a second run from the
// same seed gives the identical final state, and the invariants hold after every action.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMove, applyRoll, fromWire, initialState, legalTokenMoves, toWire } from '../src/index';
import { LUDO_RULES, LUDO_RULES_CLASSIC, LUDO_RULES_FAST } from '../src/rules';
import type { LudoEvent, LudoRules, LudoState } from '../src/types';
import { mulberry32 } from './helpers/reference';

// 100 by default so `npm publish` (which runs the whole suite) stays fast; `npm run test:full` plays 500 (and 2,000 differential games per cell).
const GAMES = Math.max(1, parseInt(process.env.LUDO_PLAYOUT_GAMES || '100', 10) || 100);
const CAP = 20_000;
const RULESETS: LudoRules[] = [LUDO_RULES, LUDO_RULES_CLASSIC, LUDO_RULES_FAST];

function checkInvariants(s: LudoState, prev: LudoState | null, events: LudoEvent[], was: 'roll' | 'move' | 'start', ctx: string, rules: LudoRules): void {
  const ids: string[] = [];
  for (const p of s.players) {
    for (const t of p.tokens) {
      assert.ok(Number.isInteger(t.position) && t.position >= -1 && t.position <= 57, `${ctx}: position ${t.position}`);
      assert.equal(t.id, `${t.color}_${t.index}`, ctx);
      assert.equal(t.finished, t.position === 57, `${ctx}: finished flag`);
      assert.equal(ids.indexOf(t.id), -1, `${ctx}: duplicate token id`);
      ids.push(t.id);
    }
  }
  const ranks = s.players.filter(p => p.rank !== undefined).map(p => p.rank);
  assert.equal(new Set(ranks).size, ranks.length, `${ctx}: ranks unique`);
  // no removals happen in playouts, so winners are a subset of the players here
  for (const w of s.winners) assert.ok(s.players.some(p => p.id === w), `${ctx}: winner not a player`);
  if (s.gameOver) assert.ok(s.players.filter(p => p.tokens.some(t => !t.finished)).length <= 1, `${ctx}: gameOver with >1 unfinished`);
  assert.ok(s.currentTurn >= 0 && s.currentTurn < s.players.length, `${ctx}: currentTurn`);
  if (was === 'roll' && s.rolled) {
    assert.notEqual(s.dice, null, ctx);
    assert.ok(legalTokenMoves(s, rules).length > 0, `${ctx}: rolled but nothing movable`);
  } else if (was !== 'start') {
    assert.equal(s.rolled, false, `${ctx}: rolled should be false`);
    assert.equal(s.dice, null, `${ctx}: dice should be null`);
  }
  if (prev) {
    for (let i = 0; i < prev.players.length; i++) {
      prev.players[i].tokens.forEach((t, j) => {
        if (t.finished) assert.equal(s.players[i].tokens[j].position, 57, `${ctx}: a finished token moved`);
      });
    }
    for (const e of events) {
      if (e.type === 'captured') {
        const cap = s.players.flatMap(p => p.tokens).find(t => t.id === e.capturedTokenId)!;
        assert.equal(cap.position, -1, `${ctx}: captured token not in base`);
      }
    }
  }
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s, `${ctx}: JSON round trip`);
  const w = fromWire(JSON.parse(JSON.stringify(toWire(s))));
  assert.ok(w.ok, `${ctx}: fromWire rejected toWire`);
  if (w.ok) assert.deepEqual(w.state, s, `${ctx}: fromWire(toWire(s)) !== s`);
}

function play(seed: number, rules: LudoRules, n: number, check: boolean): LudoState {
  const rng = mulberry32(seed);
  let s = initialState(Array.from({ length: n }, (_, i) => `p${i}`), undefined, rules);
  let prev: LudoState | null = null;
  if (check) checkInvariants(s, null, [], 'start', `seed ${seed} start`, rules);
  for (let step = 0; step < CAP && !s.gameOver; step++) {
    const id = s.players[s.currentTurn].id;
    let a;
    let kind: 'roll' | 'move';
    if (!s.rolled) {
      kind = 'roll';
      a = applyRoll(s, { playerId: id, dice: Math.floor(rng() * 6) + 1 }, rules);
    } else {
      kind = 'move';
      const legal = legalTokenMoves(s, rules);
      a = applyMove(s, { playerId: id, tokenId: legal[Math.floor(rng() * legal.length)] }, rules);
    }
    assert.equal(a.ok, true, `seed ${seed} step ${step}: ${JSON.stringify(a)}`);
    if (!a.ok) break;
    prev = s;
    s = a.state;
    if (check) checkInvariants(s, prev, a.events, kind, `seed ${seed} step ${step}`, rules);
  }
  assert.equal(s.gameOver, true, `seed ${seed}: did not end within ${CAP} actions`);
  return s;
}

test(`${GAMES} seeded playouts: all end, invariants hold, same seed gives the same final state`, () => {
  for (let g = 0; g < GAMES; g++) {
    const rules = RULESETS[g % RULESETS.length];
    const n = 2 + (g % 3);
    const seed = 9_000_000 + g;
    const first = play(seed, rules, n, true);
    const second = play(seed, rules, n, false);
    assert.deepEqual(second, first, `seed ${seed}: not deterministic`);
  }
});
