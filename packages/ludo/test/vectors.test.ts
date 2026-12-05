// Replays vectors/ludo.json on the package. The expectations were recorded from the ORIGINAL
// engine (scripts/record-vectors.ts), so this is the contract every client and server shares.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LUDO_RULES, LUDO_RULES_CLASSIC, LUDO_RULES_FAST, resolveRules } from '../src/rules';
import { applyMove, applyRoll, initialState, legalTokenMoves, removePlayer, fromWire, toWire } from '../src/index';
import type { Applied, LudoEvent, LudoRules, LudoState } from '../src/types';
import { buildHandVectors, buildReplays, buildSeededVectors } from '../scripts/record-vectors';
import type { VectorFile, Vector } from '../scripts/record-vectors';

const file: VectorFile = JSON.parse(readFileSync(new URL('../vectors/ludo.json', import.meta.url), 'utf8'));

function rulesOf(sel: Vector['rules']): LudoRules {
  if (sel === 'default') return LUDO_RULES;
  if (sel === 'classic') return LUDO_RULES_CLASSIC;
  if (sel === 'fast') return LUDO_RULES_FAST;
  return resolveRules(sel as Partial<LudoRules>);
}
type Act = Vector['action'];
function step(s: LudoState, a: Act, rules: LudoRules): Applied {
  if (a.kind === 'roll') return applyRoll(s, { playerId: a.playerId, dice: a.dice }, rules);
  if (a.kind === 'move') return applyMove(s, { playerId: a.playerId, tokenId: a.tokenId }, rules);
  return { ok: true, state: removePlayer(s, a.playerId), events: [] };
}

test('file shape and unique names', () => {
  assert.equal(file.format, 1);
  assert.ok(file.vectors.length >= 200, `only ${file.vectors.length} vectors`);
  assert.ok(file.replays.length >= 4);
  const names = file.vectors.map(v => v.name).concat(file.replays.map(r => r.name));
  assert.equal(new Set(names).size, names.length, 'duplicate vector names');
});

test(`every vector: the package reproduces what the original engine did (${file.vectors.length})`, () => {
  for (const v of file.vectors) {
    const rules = rulesOf(v.rules);
    const parsed = fromWire(JSON.parse(JSON.stringify(v.state)));
    assert.equal(parsed.ok, true, `${v.name}: fromWire rejected the input state`);
    if (!parsed.ok) continue;
    const before = parsed.state;
    // the movable list the original had stored must be what the package derives from the same state
    assert.deepEqual(legalTokenMoves(before, rules), v.state.movableTokens, `${v.name}: legal moves of the input state`);
    const got = step(before, v.action, rules);
    if (!v.expect.ok) {
      assert.deepEqual(got, { ok: false, reason: v.expect.reason }, v.name);
      continue;
    }
    assert.equal(got.ok, true, `${v.name}: package rejected (${got.ok ? '' : got.reason})`);
    if (!got.ok) continue;
    const events: LudoEvent[] = v.action.kind === 'remove' ? (v.state.lastEvent ? [v.state.lastEvent] : []) : got.events;
    assert.deepEqual(toWire(got.state, { events, rules }), v.expect.state, v.name);
  }
});

test(`every replay: a whole game reaches the same final state (${file.replays.length})`, () => {
  for (const r of file.replays) {
    const rules = rulesOf(r.rules);
    let s = initialState(r.playerIds, r.colors, rules);
    let events: LudoEvent[] = [];
    r.actions.forEach((a, i) => {
      const got = step(s, a, rules);
      assert.equal(got.ok, true, `${r.name} action ${i}: ${JSON.stringify(a)} rejected (${got.ok ? '' : got.reason})`);
      if (got.ok) { s = got.state; if (a.kind !== 'remove') events = got.events; }
    });
    assert.deepEqual(toWire(s, { events, rules }), r.expect.state, r.name);
  }
});

test('the vectors are the original engine: hand, seeded and replay entries equal a fresh recording from the reference', () => {
  const byName = new Map<string, unknown>();
  file.vectors.forEach(v => byName.set(v.name, v));
  file.replays.forEach(r => byName.set(r.name, r));
  const fresh = [...buildHandVectors(), ...buildSeededVectors(), ...buildReplays()];
  assert.equal(fresh.length, byName.size, 'the file has entries the recorder no longer produces, or is missing some');
  for (const f of fresh) assert.deepEqual(JSON.parse(JSON.stringify(f)), byName.get(f.name), `${f.name}: the original engine now behaves differently from this vector`);
});

// ── coverage (plan Stage 5: every quirk, every flag, every rejection, every colour, every safe square) ──
const tagsOf = (): Set<string> => { const t = new Set<string>(); file.vectors.forEach(v => v.tags.forEach(x => t.add(x))); return t; };

test('coverage: quirks Q1 to Q7', () => {
  const t = tagsOf();
  for (const q of ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7']) assert.ok(t.has(q), `no vector tagged ${q}`);
});
test('coverage: every configurable rules flag has a vector', () => {
  const t = tagsOf();
  for (const f of ['tokensPerPlayer', 'safeSquares', 'stackActivatesSafeZone', 'stackBlocksPath', 'sixGrantsExtraRoll', 'captureGrantsExtraRoll', 'finishGrantsExtraRoll', 'maxConsecutiveSixes', 'sixesToStart']) {
    assert.ok(t.has(`rule:${f}`), `no vector for rules flag ${f}`);
  }
});
test('coverage: all five rejection reasons, all four colours (wrap and exact finish), all eight safe squares, stacks, ranks, removal', () => {
  const reasons = new Set(file.vectors.filter(v => !v.expect.ok).map(v => (v.expect as { reason: string }).reason));
  for (const r of ['game_over', 'not_your_turn', 'already_rolled', 'roll_first', 'token_cannot_move']) assert.ok(reasons.has(r), r);
  const names = file.vectors.map(v => v.name);
  for (const col of ['blue', 'yellow', 'green']) assert.ok(names.some(n => n.startsWith(`wrap: ${col}`)), `wrap ${col}`);
  for (const col of ['red', 'blue', 'yellow', 'green']) assert.ok(names.some(n => n.startsWith(`exact finish: ${col}`)), `finish ${col}`);
  for (const sq of [0, 8, 13, 21, 26, 34, 39, 47]) assert.ok(names.some(n => n.startsWith(`no capture on safe square ${sq} `)), `safe ${sq}`);
  const t = tagsOf();
  for (const x of ['capture', 'stack', 'rank', 'win', 'remove', 'turn', 'seeded']) assert.ok(t.has(x), x);
});
