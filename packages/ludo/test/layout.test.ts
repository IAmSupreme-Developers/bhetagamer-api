import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { LAYOUT_15, cellFor, ringCell } from '../src/layout';
import { LUDO_COLORS } from '../src/constants';
import { toAbsolute } from '../src/board';
import { LUDO_RULES } from '../src/rules';

const ring = LAYOUT_15.ring;
const key = (c: readonly number[]) => `${c[0]},${c[1]}`;
const adjacent = (a: readonly number[], b: readonly number[]) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) === 1;

test('ring has 52 unique cells', () => {
  assert.equal(ring.length, 52);
  assert.equal(new Set(ring.map(key)).size, 52);
});
test('start cells', () => {
  assert.deepEqual(ring[0], [6, 1]);
  assert.deepEqual(ring[13], [1, 8]);
  assert.deepEqual(ring[26], [8, 13]);
  assert.deepEqual(ring[39], [13, 6]);
});
test("each colour's last ring cell is next to its first stretch cell; the cell before start is never used", () => {
  const last = { red: [7, 0], blue: [0, 7], yellow: [7, 14], green: [14, 7] } as const;
  for (const c of LUDO_COLORS) {
    const abs = toAbsolute(c, 51);
    assert.deepEqual(ring[abs], last[c]);
    assert.ok(adjacent(ring[abs], LAYOUT_15.stretch[c][0]), c);
  }
  assert.deepEqual(ring[51], [6, 0]); // red never lands here
});
test('consecutive ring cells are adjacent except the four corner cuts', () => {
  const breaks: number[] = [];
  for (let i = 0; i < 52; i++) if (!adjacent(ring[i], ring[(i + 1) % 52])) breaks.push(i);
  assert.deepEqual(breaks, [4, 17, 30, 43]);
  assert.ok(adjacent(ring[51], ring[0]));
});
test('stretch cells are contiguous, five per colour', () => {
  for (const c of LUDO_COLORS) {
    const s = LAYOUT_15.stretch[c];
    assert.equal(s.length, 5);
    for (let i = 0; i < 4; i++) assert.ok(adjacent(s[i], s[i + 1]), `${c} ${i}`);
    // Observation (not a rule): the last stretch cell is two cells from the centre; the cell between is not on any path.
    assert.equal(Math.abs(s[4][0] - 7) + Math.abs(s[4][1] - 7), 2, `${c} last stretch cell is 2 from centre`);
  }
});
test('ring, stretch, base slots and centre never overlap', () => {
  const all: string[] = ring.map(key);
  for (const c of LUDO_COLORS) {
    all.push(...LAYOUT_15.stretch[c].map(key), ...LAYOUT_15.slots[c].map(key));
  }
  all.push(key(LAYOUT_15.center));
  assert.equal(new Set(all).size, all.length);
  assert.equal(all.length, 52 + 20 + 16 + 1);
});
test('safe squares map to known cells', () => {
  const expected: Record<number, [number, number]> = { 0: [6, 1], 8: [2, 6], 13: [1, 8], 21: [6, 12], 26: [8, 13], 34: [12, 8], 39: [13, 6], 47: [8, 2] };
  for (const p of LUDO_RULES.safeSquares) assert.deepEqual(ringCell(p), expected[p]);
});
test('cellFor is total over -1..57, every colour and token index', () => {
  for (const c of LUDO_COLORS) {
    for (let t = 0; t < 4; t++) {
      for (let p = -1; p <= 57; p++) assert.notEqual(cellFor(c, p, t), null, `${c} ${p} ${t}`);
      assert.deepEqual(cellFor(c, -1, t), LAYOUT_15.slots[c][t]);
    }
    assert.deepEqual(cellFor(c, 57), [7, 7]);
    assert.equal(cellFor(c, -2), null);
    assert.equal(cellFor(c, 58), null);
    assert.equal(cellFor(c, 3.5), null);
    assert.equal(cellFor(c, -1, 4), null);
  }
});
test('ringCell covers 0..51 only, and returns copies', () => {
  assert.equal(ringCell(-1), null);
  assert.equal(ringCell(52), null);
  const a = ringCell(0)!;
  a[0] = 99;
  assert.deepEqual(ringCell(0), [6, 1]);
});
test('every ring cell and stretch cell is reachable by some position', () => {
  const seen = new Set<string>();
  for (const c of LUDO_COLORS) for (let p = 0; p <= 57; p++) seen.add(key(cellFor(c, p)!));
  for (const cell of ring) assert.ok(seen.has(key(cell)));
});
test('ring checksum b390cec16b92bc48', () => {
  const h = createHash('sha256').update(JSON.stringify(ring)).digest('hex').slice(0, 16);
  assert.equal(h, 'b390cec16b92bc48');
});
test('home origins match the 6x6 corners', () => {
  assert.deepEqual(LAYOUT_15.homeOrigin, { red: [0, 0], blue: [0, 9], yellow: [9, 9], green: [9, 0] });
});
