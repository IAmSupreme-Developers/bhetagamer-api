import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyDraw, applyPenalty, applyPlay, declareCheck, removePlayer } from '../src/index';
import type { ChkobeRules } from '../src/index';
import { norm } from './helpers';

type Vec = { name: string; ruleset: string; groups: string[][]; table: any; op: string; input: any; options?: any; expect: any };
const file = JSON.parse(readFileSync(new URL('../vectors/chkobe.json', import.meta.url), 'utf8')) as {
  game: string; rulesVersion: string; rulesets: Record<string, ChkobeRules>; vectors: Vec[];
};

test('the vector file is for this game, covers every operation and every rule set', () => {
  assert.equal(file.game, 'chkobe');
  assert.ok(file.vectors.length > 150, `only ${file.vectors.length} vectors`);
  const ops = new Set(file.vectors.map((v) => v.op));
  for (const op of ['play', 'draw', 'penalty', 'check', 'remove']) assert.ok(ops.has(op), `no ${op} vectors`);
  const sets = new Set(file.vectors.map((v) => v.ruleset));
  for (const id of Object.keys(file.rulesets)) assert.ok(sets.has(id), `no vectors for ruleset ${id}`);
  assert.ok(file.vectors.some((v) => v.op === 'play' && v.expect.ok === false), 'no refused-play vectors');
  assert.ok(file.vectors.some((v) => v.op === 'draw' && v.name.includes('absorbs a pickup')), 'no pickup-absorbing vectors');
});

for (const v of file.vectors) {
  test(`vector: ${v.name}`, () => {
    const rules = file.rulesets[v.ruleset]!;
    let result: any;
    switch (v.op) {
      case 'play': result = applyPlay(v.table, v.input, rules, { groups: v.groups, ...(v.options ?? {}) }); break;
      case 'draw': result = applyDraw(v.table, v.input.playerId, v.input.drawn, rules, v.options); break;
      case 'penalty': result = applyPenalty(v.table, v.input.playerId, v.input.drawn, v.options); break;
      case 'check': result = declareCheck(v.table, v.input.playerId); break;
      case 'remove': result = removePlayer(v.table, v.groups, v.input.playerId, rules); break;
      default: throw new Error(`unknown op ${v.op}`);
    }
    if (v.expect.ok === false) {
      assert.deepEqual(result, { ok: false, reason: v.expect.reason });
      return;
    }
    assert.deepEqual(norm(result.table), v.expect.table);
    if (v.op === 'remove') assert.deepEqual(result.groups, v.expect.groups);
  });
}
