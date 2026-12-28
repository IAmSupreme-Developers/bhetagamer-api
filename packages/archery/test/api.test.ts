import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../src/index';

test('public API is exactly this list (adding or removing an export is a deliberate change)', () => {
  assert.deepEqual(Object.keys(api).sort(), [
    'ARROWS', 'Archery', 'BOWS', 'DEFAULT_CONFIG', 'EYE_HEIGHT', 'GRAVITY', 'MAX_PITCH_DEG', 'MAX_YAW_DEG', 'MIN_PITCH_DEG',
    'RINGS', 'RULES_VERSION', 'TARGET_RADIUS', 'applyReady', 'applyShot', 'applyTimeout', 'buildMatchRecord', 'compactState', 'createMatch', 'findArrow', 'findBow',
    'flight', 'fromWire', 'generateScene', 'isArcheryState', 'removePlayer', 'residualFor', 'resolveArcheryRules', 'ringFor',
    'simulateShot', 'status', 'suggestedAim', 'swayAt', 'toWire', 'validateInput',
  ]);
});
test('RULES_VERSION equals package.json version', async () => {
  const { readFileSync } = await import('node:fs');
  assert.equal(api.RULES_VERSION, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
});
