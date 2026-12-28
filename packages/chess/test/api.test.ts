import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../src/index';

test('public API is exactly this list (adding or removing an export is a deliberate change)', () => {
  assert.deepEqual(Object.keys(api).sort(), [
    'CONFIG_BOUNDS', 'CP_CLAMP', 'DEFAULT_CONFIG', 'RULES_VERSION', 'START_FEN', 'afterMove', 'analysisPositions', 'autoMove', 'boardResult',
    'buildMatchRecord', 'colorOf', 'flipSquare', 'gradeFromAccuracy', 'labelFor', 'legalMoves', 'moveAccuracy', 'other', 'performanceFromAcpl',
    'rateGame', 'rateMatchRecord', 'replay', 'resolveChessConfig', 'startClocks', 'toCp', 'tryMove', 'winChance',
  ]);
});
test('RULES_VERSION equals package.json version', async () => {
  const { readFileSync } = await import('node:fs');
  assert.equal(api.RULES_VERSION, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
});
