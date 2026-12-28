import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildMatchRecord, resolveChessConfig, tryMove } from '../src/index';

const v = JSON.parse(readFileSync(new URL('../vectors/chess.json', import.meta.url), 'utf8'));
const same = (a: unknown) => JSON.parse(JSON.stringify(a));

test('vector file is for this game and this version, and is not empty', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(v.game, 'chess');
  assert.equal(v.rulesVersion, pkg.version);
  assert.ok(v.config.length > 20 && v.moves.length > 200 && v.records.length > 20);
});
test('config vectors', () => { for (const c of v.config) assert.deepEqual(same(resolveChessConfig(c.gameRules, c.shared)), c.expect); });
test('move vectors (accepted, refused, every way a game ends on the board)', () => { for (const m of v.moves) assert.deepEqual(same(tryMove(m.fen, m.input)), m.expect); });
test('record vectors', () => { for (const r of v.records) assert.deepEqual(same(buildMatchRecord(r.setup, r.moves)), r.expect); });
