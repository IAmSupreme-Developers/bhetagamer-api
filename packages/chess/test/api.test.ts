import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../src/index';

test('public API is exactly this list (adding or removing an export is a deliberate change)', () => {
  assert.deepEqual(Object.keys(api).sort(), [
    'CONFIG_BOUNDS', 'DEFAULT_CONFIG', 'RULES_VERSION', 'START_FEN', 'afterMove', 'autoMove', 'boardResult', 'buildMatchRecord', 'colorOf',
    'flipSquare', 'legalMoves', 'other', 'replay', 'resolveChessConfig', 'startClocks', 'tryMove',
  ]);
});
test('RULES_VERSION equals package.json version', async () => {
  const { readFileSync } = await import('node:fs');
  assert.equal(api.RULES_VERSION, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
});
