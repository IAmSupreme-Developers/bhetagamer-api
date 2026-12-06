import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyReady, applyShot, applyTimeout, createMatch, removePlayer, generateScene, simulateShot, swayAt,
  resolveArcheryRules, findBow, RULES_VERSION,
} from '../src/index';

const file = JSON.parse(readFileSync(new URL('../vectors/archery.json', import.meta.url), 'utf8'));
const same = (a: unknown, b: unknown) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b);

test('vector file is for this game and this version, and is not empty', () => {
  assert.equal(file.game, 'archery');
  assert.equal(file.rulesVersion, RULES_VERSION);
  assert.ok(file.scenes.length >= 100 && file.shots.length >= 90 && file.sway.length >= 20 && file.matches.length >= 10);
});

test('scene vectors', () => {
  for (const v of file.scenes) same(generateScene(resolveArcheryRules(v.config), v.seed, v.end), v.expect);
});
test('shot vectors (including rejections)', () => {
  const reasons = new Set<string>(), outcomes = new Set<string>();
  for (const v of file.shots) {
    const input = { ...v.input }; for (const k of Object.keys(input)) if (input[k] === null) input[k] = NaN;
    const got = simulateShot(resolveArcheryRules(v.config), v.scene, v.shooter, input, v.secretSeed);
    same(got, v.expect);
    if (got.ok) outcomes.add(got.shot.outcome); else reasons.add(got.reason);
  }
  for (const r of ['bad_input', 'bad_equipment', 'draw_too_low']) assert.ok(reasons.has(r), 'vector for ' + r);
  assert.ok(outcomes.has('hit') && outcomes.has('low'), 'vectors cover hit and low: ' + [...outcomes]);
});
test('sway vectors', () => {
  for (const v of file.sway) same(swayAt(generateScene(resolveArcheryRules({}), v.seed, 0), v.shooter, findBow(v.bowId)!, v.draw, v.holdMs), v.expect);
});
test('match vectors replay step by step', () => {
  const reasons = new Set<string>(), events = new Set<string>();
  for (const m of file.matches) {
    const c = createMatch(m.players, { seed: m.seed, nowMs: m.nowMs, config: m.config });
    assert.ok(c.ok);
    if (!c.ok) continue;
    let s = c.state;
    m.steps.forEach((st: any, i: number) => {
      const r = st.op === 'ready' ? applyReady(s, st.player, st.nowMs)
        : st.op === 'timeout' ? applyTimeout(s, st.kind, st.nowMs)
        : st.op === 'remove' ? removePlayer(s, st.player)
        : applyShot(s, st.player, st.input, { nowMs: st.nowMs, secretSeed: st.secretSeed });
      same(r, st.expect);
      if (r.ok) { s = r.state; for (const e of r.events) events.add(e.type); } else reasons.add(r.reason);
    });
    same(s, m.final);
  }
  for (const r of ['not_your_turn', 'too_early']) assert.ok(reasons.has(r), 'match vectors cover ' + r + ' (have ' + [...reasons] + ')');
  for (const e of ['end_started', 'ready', 'shot_resolved', 'autoshot', 'end_over', 'forfeit', 'match_over']) assert.ok(events.has(e), 'match vectors cover event ' + e);
});
