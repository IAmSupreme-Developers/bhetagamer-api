// Differential test (plan 6.1): the package must behave exactly like the original
// engine on every action of every game. 6 rule sets x 2/3/4 players, LUDO_DIFF_GAMES
// games per cell (default 500; `npm run test:diff:full` uses 2000).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRoll } from '../src/engine';
import { RULE_CELLS, REAL_IMPL, addStats, newStats, playGame, MAX_STEPS } from './helpers/differential';
import type { Stats } from './helpers/differential';

const GAMES = Math.max(1, parseInt(process.env.LUDO_DIFF_GAMES || '500', 10) || 500);
const total: Stats = newStats();
const seedLog: string[] = [];

RULE_CELLS.forEach((cell, ci) => {
  for (const nPlayers of [2, 3, 4]) {
    test(`differential: ${cell.name}, ${nPlayers} players, ${GAMES} games`, () => {
      const cellStats = newStats();
      const base = 20261204 + ci * 1_000_000 + nPlayers * 100_000;
      for (let g = 0; g < GAMES; g++) {
        const s = playGame({ seed: base + g, cell, nPlayers, sixesHeavy: g % 3 === 2, shuffleColors: g % 3 === 1 });
        addStats(cellStats, s);
      }
      addStats(total, cellStats);
      seedLog.push(`${cell.name}/${nPlayers}p seeds ${base}..${base + GAMES - 1}`);
      assert.equal(cellStats.games, GAMES);
    });
  }
});

test('differential: the run exercised every kind of event and rejection (coverage guard)', () => {
  console.log(
    `differential total: ${total.games} games, ${total.actions} actions, ${total.injectedStates} injected states, ` +
      `${total.truncated} hit the ${MAX_STEPS}-step cap (not a failure), ${total.stalledByRemoval} ended with only finished players left after removals, ${total.gameOvers} reached game over`,
  );
  console.log(`  captures ${total.captures} (multi ${total.multiCaptures}), stacked ${total.stacked}, finished ${total.finished}, ` +
    `three-sixes ${total.threeSixes}, no-moves passes ${total.noMoves}, removals ${total.removals} (of ranked players, Q10: ${total.rankedRemovals}), rejections ${total.rejections}`);
  console.log(`  rejection reasons: ${JSON.stringify(total.rejectionReasons)}`);
  console.log(`  seeds: ${seedLog.join('; ')}`);
  // Common events must always appear. multiCaptures and rankedRemovals are rare (about 3 ranked removals in
  // 2,700 games), so they are only demanded from runs big enough to expect them (150+ games per cell).
  const common = ['captures', 'stacked', 'finished', 'threeSixes', 'noMoves', 'removals', 'gameOvers', 'injectedStates'] as const;
  const rare = GAMES >= 150 ? (['multiCaptures', 'rankedRemovals'] as const) : [];
  for (const k of [...common, ...rare]) {
    assert.ok(total[k] > 0, `no ${k} seen in the whole run: the harness is not exercising it`);
  }
  for (const r of ['game_over', 'not_your_turn', 'already_rolled', 'roll_first', 'token_cannot_move']) {
    assert.ok((total.rejectionReasons[r] || 0) > 0, `rejection ${r} never seen`);
  }
});

test('differential: the harness catches a broken package (non-six no longer resets the six counter)', () => {
  const broken = {
    ...REAL_IMPL,
    applyRoll: ((state, roll, rules) => {
      const r = applyRoll(state, roll, rules);
      if (r.ok && roll.dice !== 6) r.state.consecutiveSixes = state.consecutiveSixes; // the bug
      return r;
    }) as typeof applyRoll,
  };
  assert.throws(() => {
    for (let g = 0; g < 200; g++) {
      playGame({ seed: 777 + g, cell: RULE_CELLS[0], nPlayers: 3, sixesHeavy: true, shuffleColors: false, impl: broken });
    }
  });
});

test('differential: the harness catches a broken wire layer (lastEvent precedence)', () => {
  const broken = {
    ...REAL_IMPL,
    toWire: ((state, opts) => {
      const w = REAL_IMPL.toWire(state, opts);
      if (w.lastEvent && w.lastEvent.type === 'captured') delete w.lastEvent; // the bug
      return w;
    }) as typeof REAL_IMPL.toWire,
  };
  assert.throws(() => {
    for (let g = 0; g < 200; g++) {
      playGame({ seed: 4242 + g, cell: RULE_CELLS[0], nPlayers: 2, sixesHeavy: false, shuffleColors: false, impl: broken });
    }
  });
});
