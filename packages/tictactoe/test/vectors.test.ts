import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, status } from '../src/index';

type Vec = { name: string; state: any; move: unknown; expect: any };
const file = JSON.parse(readFileSync(new URL('../vectors/tictactoe.json', import.meta.url), 'utf8')) as {
  game: string; rulesVersion: string; vectors: Vec[];
};

test('vector file is for this game and is not empty', () => {
  assert.equal(file.game, 'tictactoe');
  assert.ok(file.vectors.length > 100);
});

for (const v of file.vectors) {
  test(`vector: ${v.name}`, () => {
    const result = applyMove(v.state, v.move as { cell: number });
    if (v.expect.ok) {
      assert.ok(result.ok);
      if (!result.ok) return;
      assert.deepEqual(result.state, v.expect.state);
      assert.deepEqual(status(result.state), v.expect.status);
    } else {
      assert.deepEqual(result, { ok: false, reason: v.expect.reason });
    }
  });
}
