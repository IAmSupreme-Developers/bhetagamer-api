import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, status } from '../src/index';

type Vec = { name: string; state: any; move: unknown; expect: any };
const file = JSON.parse(readFileSync(new URL('../vectors/connect4.json', import.meta.url), 'utf8')) as {
  game: string; rulesVersion: string; vectors: Vec[];
};

test('vector file is for this game and is not empty', () => {
  assert.equal(file.game, 'connect4');
  assert.ok(file.vectors.length > 100);
  const names = new Set(file.vectors.map((v) => v.name));
  assert.equal(names.size, file.vectors.length, 'vector names are unique');
});

for (const v of file.vectors) {
  test(`vector: ${v.name}`, () => {
    const result = applyMove(v.state, v.move as { column: number });
    if (v.expect.ok) {
      assert.ok(result.ok);
      if (!result.ok) return;
      assert.deepEqual(result.state, v.expect.state);
      assert.deepEqual(status(result.state), v.expect.status);
      const e = result.events[0]!;
      assert.deepEqual({ column: e.column, row: e.row, index: e.index }, v.expect.landing);
    } else {
      assert.deepEqual(result, { ok: false, reason: v.expect.reason });
    }
  });
}
