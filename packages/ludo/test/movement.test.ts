import { test } from 'node:test';
import assert from 'node:assert/strict';
import { landingPosition, stackSize, isEffectivelySafe, isBlockedByOpponent, isPathBlocked, legalTokenMoves, previewMove } from '../src/movement';
import { LUDO_RULES, LUDO_RULES_CLASSIC, resolveRules } from '../src/rules';
import { toAbsolute } from '../src/board';
import { LUDO_COLORS } from '../src/constants';
import type { LudoColor, LudoRules, LudoToken } from '../src/types';
import { buildState } from './helpers/build-state';
import { LudoEngine } from '../reference/LudoEngine';
import { mulberry32, forceRoll } from './helpers/reference';

const tok = (color: LudoColor, index: number, position: number): LudoToken => ({ id: `${color}_${index}`, color, index, position, finished: position === 57 });
const land = (color: LudoColor, position: number, dice: number, rules: LudoRules = LUDO_RULES, sixes = 1) => landingPosition(tok(color, 0, position), dice, rules, sixes);

test('base exit needs a six; lands on the colour start', () => {
  for (const c of LUDO_COLORS) {
    assert.equal(land(c, -1, 6), toAbsolute(c, 1));
    for (const d of [1, 2, 3, 4, 5]) assert.equal(land(c, -1, d), -2);
  }
  assert.equal(land('red', -1, 6), 0);
  assert.equal(land('blue', -1, 6), 13);
});
test('sixesToStart 2 needs sixesSoFar 2', () => {
  const r = { ...LUDO_RULES, sixesToStart: 2 };
  assert.equal(land('red', -1, 6, r, 1), -2);
  assert.equal(land('red', -1, 6, r, 2), 0);
  assert.equal(land('red', -1, 3, r, 2), -2);
});
test('ring step and wrap across 51 to 0', () => {
  assert.equal(land('red', 5, 4), 9);
  assert.equal(land('blue', 50, 4), 2); // 50 -> 51, 0, 1, 2
  assert.equal(land('yellow', 49, 6), 3);
  assert.equal(land('green', 50, 5), 3);
});
test('entering the stretch at local 52 gives position 52', () => {
  // red absolute 50 is local 51; a 1 reaches local 52 = position 52
  assert.equal(land('red', 50, 1), 52);
  assert.equal(land('red', 47, 4), 52);
  assert.equal(land('red', 48, 4), 53);
  assert.equal(land('blue', 11, 1), 52);
  assert.equal(land('yellow', 24, 1), 52);
  assert.equal(land('green', 37, 1), 52);
});
test('exact finish from the last ring cell with a 6, and 50 + 5 = 56', () => {
  for (const [c, last] of [['red', 50], ['blue', 11], ['yellow', 24], ['green', 37]] as const) {
    assert.equal(land(c, last, 6), 57, c);
    assert.equal(land(c, last, 5), 56, c);
  }
});
test('overshoot returns -2 in the stretch and from the ring', () => {
  assert.equal(land('red', 55, 6), -2);
  assert.equal(land('red', 55, 3), -2);
  assert.equal(land('red', 56, 1), 57);
  assert.equal(land('red', 56, 2), -2);
  assert.equal(land('red', 52, 6), -2);
  assert.equal(land('red', 52, 5), 57);
  assert.equal(land('red', 52, 4), 56);
  assert.equal(land('red', 57, 1), -2);
  assert.equal(land('red', 50, 7), -2);
  assert.equal(land('red', 47, 6), 54); // local 48 + 6 = 54 -> position 52 + 2
});
test('ring tokens near the end: stretch entry and exact finish', () => {
  assert.equal(land('red', 40, 6), 46);
  assert.equal(land('red', 49, 6), 56);
  assert.equal(land('red', 50, 6), 57);
});
test('stackSize counts unfinished tokens only', () => {
  const s = buildState(['red', 'blue'], { 0: [9, 9, 57, -1] });
  assert.equal(stackSize(s.players[0], 9), 2);
  assert.equal(stackSize(s.players[0], 57), 0);
  assert.equal(stackSize(s.players[0], -1), 1);
});
test('safe squares via rules.safeSquares and via the mover own stack', () => {
  const s = buildState(['red', 'blue'], { 0: [20, 20, -1, -1] });
  assert.equal(isEffectivelySafe(8, s.players[0], LUDO_RULES), true);
  assert.equal(isEffectivelySafe(20, s.players[0], LUDO_RULES), false);
  assert.equal(isEffectivelySafe(20, s.players[0], LUDO_RULES_CLASSIC), true);
  assert.equal(isEffectivelySafe(21, s.players[0], LUDO_RULES_CLASSIC), true); // 21 is a safe square
  assert.equal(isEffectivelySafe(30, s.players[0], LUDO_RULES_CLASSIC), false);
});
test('blocked destination and blocked path with stackBlocksPath', () => {
  const s = buildState(['red', 'blue'], { 0: [5], 1: [9, 9] });
  assert.equal(isBlockedByOpponent(9, 'red', s.players, LUDO_RULES_CLASSIC), true);
  assert.equal(isBlockedByOpponent(9, 'red', s.players, LUDO_RULES), false);
  assert.equal(isBlockedByOpponent(9, 'blue', s.players, LUDO_RULES_CLASSIC), false); // own stack never blocks
  assert.equal(isPathBlocked(tok('red', 0, 5), 12, s.players, LUDO_RULES_CLASSIC), true);
  assert.equal(isPathBlocked(tok('red', 0, 5), 9, s.players, LUDO_RULES_CLASSIC), false); // dest itself is not "between"
  assert.equal(isPathBlocked(tok('red', 0, 5), 12, s.players, LUDO_RULES), false);
});
test('path blocking works across the 51 to 0 boundary (scenario E)', () => {
  const s = buildState(['red', 'blue'], { 0: [51, 51], 1: [49] }, { currentTurn: 1, dice: 6, consecutiveSixes: 1 });
  assert.equal(isPathBlocked(tok('blue', 0, 49), 3, s.players, LUDO_RULES_CLASSIC), true);
  assert.deepEqual(legalTokenMoves(s, LUDO_RULES_CLASSIC), ['blue_1', 'blue_2', 'blue_3']);
  assert.deepEqual(legalTokenMoves(s, LUDO_RULES), ['blue_0', 'blue_1', 'blue_2', 'blue_3']);
});
test('a stack never blocks the home stretch or finishing', () => {
  const s = buildState(['red', 'blue'], { 0: [50], 1: [] });
  assert.equal(isBlockedByOpponent(55, 'red', s.players, LUDO_RULES_CLASSIC), false);
  assert.equal(isBlockedByOpponent(57, 'red', s.players, LUDO_RULES_CLASSIC), false);
  assert.equal(isPathBlocked(tok('red', 0, 50), 57, s.players, LUDO_RULES_CLASSIC), false);
  assert.equal(isPathBlocked(tok('red', 0, 53), 56, s.players, LUDO_RULES_CLASSIC), false);
});
test('legalTokenMoves: empty without a die or when the game is over', () => {
  assert.deepEqual(legalTokenMoves(buildState(['red', 'blue'], { 0: [3] })), []);
  const over = buildState(['red', 'blue'], { 0: [3] }, { dice: 2 });
  over.gameOver = true;
  assert.deepEqual(legalTokenMoves(over), []);
});
test('legalTokenMoves: base tokens need a six, finished never move', () => {
  const s2 = buildState(['red', 'blue'], { 0: [57, 57, -1, 10] }, { dice: 2 });
  assert.deepEqual(legalTokenMoves(s2), ['red_3']);
  const s6 = buildState(['red', 'blue'], { 0: [57, 57, -1, 10] }, { dice: 6, consecutiveSixes: 1 });
  assert.deepEqual(legalTokenMoves(s6), ['red_2', 'red_3']);
});
test('previewMove reports exitsBase, finishes and captures', () => {
  const s = buildState(['red', 'blue', 'yellow'], { 0: [5, 50, -1], 1: [9], 2: [9, 8] }, { dice: 4 });
  assert.deepEqual(previewMove(s, 'red_0', 4), { ok: true, from: 5, dest: 9, exitsBase: false, finishes: false, captures: ['blue_0', 'yellow_0'] });
  assert.deepEqual(previewMove(s, 'red_1', 6), { ok: true, from: 50, dest: 57, exitsBase: false, finishes: true, captures: [] });
  assert.deepEqual(previewMove(s, 'red_2', 6), { ok: true, from: -1, dest: 0, exitsBase: true, finishes: false, captures: [] });
  assert.deepEqual(previewMove(s, 'red_2', 3), { ok: false });
  assert.deepEqual(previewMove(s, 'nope', 3), { ok: false });
});
test('previewMove: no capture on a safe square, or when the mover stack makes it safe', () => {
  const s = buildState(['red', 'blue'], { 0: [5], 1: [8] }, { dice: 3 });
  assert.deepEqual((previewMove(s, 'red_0', 3) as any).captures, []);
  const stacked = buildState(['red', 'blue'], { 0: [5, 9], 1: [9] }, { dice: 4 });
  assert.deepEqual((previewMove(stacked, 'red_0', 4, LUDO_RULES) as any).captures, ['blue_0']);
  assert.deepEqual((previewMove(stacked, 'red_0', 4, { ...LUDO_RULES, stackActivatesSafeZone: true }) as any).captures, []);
});
test('previewMove respects blocked destination (CLASSIC)', () => {
  const s = buildState(['red', 'blue'], { 0: [5], 1: [9, 9] }, { dice: 4 });
  assert.deepEqual(previewMove(s, 'red_0', 4, LUDO_RULES_CLASSIC), { ok: false });
  assert.equal((previewMove(s, 'red_0', 4, LUDO_RULES) as any).captures.length, 2);
});

// ── Differential part 1: legalTokenMoves equals the reference movableTokens ──────────────────────
test('differential part 1: legalTokenMoves equals the reference movableTokens on random states', () => {
  const rnd = mulberry32(20261204);
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
  const rulesList: LudoRules[] = [
    LUDO_RULES, LUDO_RULES_CLASSIC,
    resolveRules({ safeSquares: [0, 13, 26, 39], maxConsecutiveSixes: 99 }),
    { ...LUDO_RULES, sixesToStart: 2 },
    { ...LUDO_RULES, stackBlocksPath: true },
    { ...LUDO_RULES, stackActivatesSafeZone: true },
  ];
  let compared = 0;
  const hotCells = [3, 9, 15, 22, 30, 36, 44, 50, 51, 0, 1];
  for (let i = 0; i < 1500; i++) {
    const rules = pick(rulesList);
    const n = 2 + Math.floor(rnd() * 3);
    const colors = LUDO_COLORS.slice(0, n);
    const positions: Record<number, number[]> = {};
    for (let p = 0; p < n; p++) {
      positions[p] = [0, 1, 2, 3].map(() => {
        const r = rnd();
        if (r < 0.2) return -1;
        if (r < 0.3) return 57;
        if (r < 0.45) return 52 + Math.floor(rnd() * 5);
        if (r < 0.7) return pick(hotCells);
        return toAbsolute(colors[p], 1 + Math.floor(rnd() * 51));
      }).map((pos, _j, arr) => pos); // may put another colour's token on its own colour's local-52 cell: fixed below
    }
    // Own-colour tokens never sit on local step 52 (the cell before their start): move them one step back.
    for (let p = 0; p < n; p++) positions[p] = positions[p].map(pos => (pos >= 0 && pos < 52 && pos === (({ red: 51, blue: 12, yellow: 25, green: 38 } as any)[colors[p]]) ? pos - 1 : pos));
    const currentTurn = Math.floor(rnd() * n);
    const cs0 = Math.floor(rnd() * 3);
    for (let d = 1; d <= 6; d++) {
    if (d === 6 && cs0 + 1 >= rules.maxConsecutiveSixes) continue; // forfeit path leaves movableTokens stale in the reference
    const canon = buildState(colors, positions, { currentTurn, dice: d, rolled: true, consecutiveSixes: d === 6 ? cs0 + 1 : 0 });
    if (canon.players[currentTurn].tokens.every(t => t.finished)) continue; // the reference never gives a finished player the turn
    const eng = new LudoEngine(rules as any, canon.players.map(p => p.id), colors as any);
    const refState = eng.getState();
    refState.players = JSON.parse(JSON.stringify(canon.players));
    refState.currentTurn = currentTurn;
    refState.consecutiveSixes = d === 6 ? cs0 : 0; // before the roll; the reference increments on a six
    eng.loadState(refState);
    const res = forceRoll(eng, canon.players[currentTurn].id, d);
    assert.equal(typeof res, 'object');
    const expected = (res as any).movableTokens as string[];
    const actual = legalTokenMoves(canon, rules);
    assert.deepEqual(actual, expected, `case ${i} die ${d} rules ${JSON.stringify(rules)} state ${JSON.stringify(canon)}`);
    compared++;
    }
  }
  assert.ok(compared > 6000, `compared ${compared}`);
  console.log(`# differential part 1: ${compared} random state and die pairs compared`);
});
