import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, status } from '../src/index';

type Vec = { name: string; state: any; move: unknown; expect: any };
const file = JSON.parse(readFileSync(new URL('../vectors/checkers.json', import.meta.url), 'utf8')) as {
  game: string; rulesVersion: string; vectors: Vec[];
};

test('vector file is for this game and is not empty', () => {
  assert.equal(file.game, 'checkers');
  assert.ok(file.vectors.length > 100);
  const names = new Set(file.vectors.map((v) => v.name));
  assert.equal(names.size, file.vectors.length, 'vector names are unique');
});

test('the vectors cover accepted moves, every rejection reason, captures, crowning, kings and the draw', () => {
  const ok = file.vectors.filter((v) => v.expect.ok);
  const reasons = new Set(file.vectors.filter((v) => !v.expect.ok).map((v) => v.expect.reason));
  assert.ok(ok.length > 40);
  assert.deepEqual([...reasons].sort(), ['game_over', 'illegal_move']);
  assert.ok(ok.some((v) => (v.move as any).captures?.length >= 3), 'a triple jump');
  assert.ok(ok.some((v) => v.expect.status.over && v.expect.status.reason === 'no_progress'), 'the draw');
  assert.ok(ok.some((v) => v.expect.state.board.some((c: any) => c?.type === 'king')), 'a king');
});

for (const v of file.vectors) {
  test(`vector: ${v.name}`, () => {
    const result = applyMove(v.state, v.move as never);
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
