import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAbsolute, toLocal, startCell, isSafeSquare } from '../src/board';
import { LUDO_COLORS, COLOR_START } from '../src/constants';
import { LUDO_RULES, LUDO_RULES_FAST } from '../src/rules';

test('toAbsolute and toLocal are inverses for local 1 to 51, every colour', () => {
  for (const c of LUDO_COLORS) {
    for (let l = 1; l <= 51; l++) assert.equal(toLocal(c, toAbsolute(c, l)), l);
  }
});
test('toAbsolute(color, 1) is the start cell', () => {
  for (const c of LUDO_COLORS) {
    assert.equal(toAbsolute(c, 1), COLOR_START[c]);
    assert.equal(startCell(c), COLOR_START[c]);
  }
});
test('toLocal returns 52 instead of 0 (the cell just before the start)', () => {
  assert.equal(toLocal('red', 51), 52);
  assert.equal(toLocal('blue', 12), 52);
  assert.equal(toLocal('yellow', 25), 52);
  assert.equal(toLocal('green', 38), 52);
});
test('wrap across 51 to 0 is positive modulo', () => {
  assert.equal(toAbsolute('green', 20), (39 - 1 + 20) % 52);
  assert.equal(toAbsolute('blue', 45), 5);
  assert.equal(toAbsolute('blue', 40), 0);
  assert.equal(toAbsolute('red', 0), 51);
});
test("each colour's last ring cell is (start - 2) mod 52 (local 51)", () => {
  const expected = { red: 50, blue: 11, yellow: 24, green: 37 };
  for (const c of LUDO_COLORS) {
    assert.equal(toAbsolute(c, 51), expected[c]);
    assert.equal(toAbsolute(c, 51), (COLOR_START[c] - 2 + 52) % 52);
  }
});
test('isSafeSquare follows the rules', () => {
  for (const p of [0, 8, 13, 21, 26, 34, 39, 47]) assert.equal(isSafeSquare(p, LUDO_RULES), true);
  assert.equal(isSafeSquare(9, LUDO_RULES), false);
  assert.equal(isSafeSquare(8, LUDO_RULES_FAST), false);
  assert.equal(isSafeSquare(13, LUDO_RULES_FAST), true);
});
