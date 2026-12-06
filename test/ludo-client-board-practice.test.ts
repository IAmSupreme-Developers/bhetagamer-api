import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUDO_COLORS, LUDO_RULES, cellFor, initialState } from '@beta-gamer/ludo';
import { BOARD_PX, CELL, boardCells, homeAreas, tokenSprites } from '../src/app/games/ludo/_lib/board';
import {
  HUMAN_ID, chooseCpuToken, cpuStep, cpuUntilHuman, humanMoves, isCpuTurn, isHumanTurn, move, roll, startPractice,
} from '../src/app/games/ludo/_lib/practice';

function mulberry32(a: number) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** An rng whose next die is `d`: floor(rng() * 6) + 1 === d */
const die = (d: number) => () => (d - 1) / 6 + 0.01;

// ── board ───────────────────────────────────────────────────────────────────
test('the board: 52 ring cells + 4 x 5 stretch cells, 8 safe squares, one start cell per colour', () => {
  const cells = boardCells(LUDO_RULES);
  assert.equal(cells.length, 72);
  assert.equal(cells.filter(c => c.kind === 'ring').length, 52);
  assert.equal(cells.filter(c => c.kind === 'stretch').length, 20);
  assert.equal(cells.filter(c => c.safe).length, 8);
  assert.deepEqual(cells.filter(c => c.start).map(c => c.color), ['red', 'blue', 'yellow', 'green']);
  assert.equal(new Set(cells.map(c => `${c.row},${c.col}`)).size, 72, 'no two track cells share a square');
  for (const c of cells) assert.ok(c.row >= 0 && c.row < 15 && c.col >= 0 && c.col < 15);
});

test('safe squares follow the rules in force (a custom safe list changes the board)', () => {
  const cells = boardCells({ ...LUDO_RULES, safeSquares: [9] });
  assert.deepEqual(cells.filter(c => c.safe).map(c => c.ring), [9]);
});

test('the four corner areas are 6 by 6 and do not overlap the track', () => {
  const areas = homeAreas();
  assert.deepEqual(areas.map(a => a.color), [...LUDO_COLORS]);
  const track = new Set(boardCells(LUDO_RULES).map(c => `${c.row},${c.col}`));
  for (const a of areas) {
    assert.equal(a.size, 6);
    for (let r = a.row; r < a.row + 6; r++) for (let c = a.col; c < a.col + 6; c++) assert.equal(track.has(`${r},${c}`), false, `${a.color} corner overlaps the track at ${r},${c}`);
  }
});

test('a fresh game: 16 tokens on 16 distinct spots, each inside its own corner', () => {
  const sp = tokenSprites(initialState(['a', 'b', 'c', 'd']));
  assert.equal(sp.length, 16);
  assert.equal(new Set(sp.map(t => `${t.x},${t.y}`)).size, 16);
  const corner: Record<string, [number, number]> = { red: [0, 0], blue: [0, 9], yellow: [9, 9], green: [9, 0] };
  for (const t of sp) {
    const [r0, c0] = corner[t.color];
    assert.ok(t.x > c0 * CELL && t.x < (c0 + 6) * CELL && t.y > r0 * CELL && t.y < (r0 + 6) * CELL, `${t.id} outside its corner`);
    assert.equal(t.stacked, false);
  }
  for (const t of sp) assert.ok(t.x < BOARD_PX && t.y < BOARD_PX);
});

test('a token sits at the centre of the cell the package names', () => {
  const s = initialState(['a', 'b']);
  s.players[0].tokens[0].position = 7;
  const t = tokenSprites(s).find(x => x.id === 'red_0')!;
  const [row, col] = cellFor('red', 7)!;
  assert.equal(t.x, (col + 0.5) * CELL);
  assert.equal(t.y, (row + 0.5) * CELL);
  assert.equal(t.r, CELL * 0.36);
});

test('tokens sharing a cell are spread so each stays visible and clickable', () => {
  const s = initialState(['a', 'b']);
  s.players[0].tokens[0].position = 20; s.players[0].tokens[1].position = 20; s.players[1].tokens[0].position = 20;
  const sp = tokenSprites(s).filter(t => t.position === 20);
  assert.equal(sp.length, 3);
  assert.equal(new Set(sp.map(t => `${t.x},${t.y}`)).size, 3);
  assert.ok(sp.every(t => t.stacked && t.r < CELL * 0.36));
});

test('finished tokens rest around the centre, one side per colour, never on top of each other', () => {
  const s = initialState(['a', 'b', 'c', 'd']);
  for (const p of s.players) { p.tokens[0].position = 57; p.tokens[0].finished = true; }
  const sp = tokenSprites(s).filter(t => t.finished);
  assert.equal(sp.length, 4);
  assert.equal(new Set(sp.map(t => `${t.x},${t.y}`)).size, 4);
  const centre = 7.5 * CELL;
  for (const t of sp) assert.ok(Math.abs(t.x - centre) <= 0.3 * CELL && Math.abs(t.y - centre) <= 0.3 * CELL);
});

// ── practice ────────────────────────────────────────────────────────────────
test('practice: you are red (first), the others are computer seats; 2 to 4 players', () => {
  for (const n of [2, 3, 4]) {
    const p = startPractice(n);
    assert.equal(p.state.players.length, n);
    assert.equal(p.state.players[0].id, HUMAN_ID);
    assert.equal(p.state.players[0].color, 'red');
    assert.equal(isHumanTurn(p), true);
  }
  assert.equal(startPractice(9).state.players.length, 4);
  assert.equal(startPractice(1).state.players.length, 2);
  assert.equal(startPractice(Number.NaN).state.players.length, 2);
});

test('practice: a six leaves base, then a move; the die is remembered even when nothing moves', () => {
  let p = startPractice(2);
  p = roll(p, die(3));
  assert.equal(p.state.dice, null); // nothing can leave base on a 3: the turn passed
  assert.deepEqual(p.lastDie, { playerId: HUMAN_ID, dice: 3 });
  assert.equal(isCpuTurn(p), true);
  p = startPractice(2);
  p = roll(p, die(6));
  assert.deepEqual(humanMoves(p), ['red_0', 'red_1', 'red_2', 'red_3']);
  p = move(p, 'red_0');
  assert.equal(p.state.players[0].tokens[0].position, 0);
  assert.equal(isHumanTurn(p), true); // a six grants another roll
});

test('practice: an illegal move or a roll out of turn is refused and nothing changes', () => {
  const p = startPractice(2);
  const bad = move(p, 'red_0'); // no die pending
  assert.equal(bad.error, 'roll_first');
  assert.deepEqual(bad.state, p.state);
  const cpu = roll(p, die(3)); // now it is the computer's turn
  assert.deepEqual(humanMoves(cpu), []);
  assert.equal(cpuStep(startPractice(2), die(1)).state.dice, null); // human's turn: the computer does nothing
});

test('the computer prefers a capture, then finishing, then leaving base, then progress', () => {
  const p = startPractice(2);
  const s = initialState([HUMAN_ID, 'cpu1']);
  // cpu1 (blue) at 20 and 25; the human's red token at 28 sits on a non-safe cell: a 3 from 25 captures
  s.currentTurn = 1;
  s.players[1].tokens[0].position = 20; s.players[1].tokens[1].position = 25;
  s.players[0].tokens[0].position = 28;
  s.dice = 3; s.rolled = true;
  assert.equal(chooseCpuToken(s, p.rules), 'blue_1');
  // no capture available: the token furthest along
  s.players[0].tokens[0].position = 40;
  assert.equal(chooseCpuToken(s, p.rules), 'blue_1');
  // a six with everything in base: leave base
  const b = initialState([HUMAN_ID, 'cpu1']); b.currentTurn = 1; b.dice = 6; b.rolled = true; b.consecutiveSixes = 1; // as after a real roll of six
  assert.equal(chooseCpuToken(b, p.rules), 'blue_0');
  b.dice = 2;
  assert.equal(chooseCpuToken(b, p.rules), null);
});

test('practice: the computer plays until it is your turn, and never gets stuck', () => {
  const rng = mulberry32(11);
  let p = roll(startPractice(4), die(3)); // human wastes a roll
  p = cpuUntilHuman(p, rng);
  assert.ok(isHumanTurn(p) || p.state.gameOver);
});

test('practice: whole games finish, for every player count, with random human moves', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const rng = mulberry32(seed);
    let p = startPractice(2 + (seed % 3));
    let steps = 0;
    while (!p.state.gameOver && steps++ < 20000) {
      if (isHumanTurn(p)) {
        if (!p.state.rolled) p = roll(p, rng);
        else { const m = humanMoves(p); p = move(p, m[Math.floor(rng() * m.length)]); }
      } else p = cpuUntilHuman(p, rng);
      assert.equal(p.error, null, `seed ${seed}: ${p.error}`);
    }
    assert.equal(p.state.gameOver, true, `seed ${seed} did not finish`);
  }
});
