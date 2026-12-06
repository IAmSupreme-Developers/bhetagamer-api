import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readme } from '../scripts/gen-readme';

test('README.md is the generated one (run: tsx scripts/gen-readme.ts)', () => {
  assert.equal(readFileSync(new URL('../README.md', import.meta.url), 'utf8'), readme());
});
test('README quick start uses only exported names', async () => {
  const api = await import('../src/index');
  for (const n of ['Archery', 'suggestedAim', 'swayAt', 'resolveArcheryRules', 'toWire', 'fromWire']) assert.ok(n in api, n);
});
