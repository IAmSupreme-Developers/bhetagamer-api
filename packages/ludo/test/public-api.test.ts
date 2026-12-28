import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from '../src/index';
import { buildReadme } from '../scripts/gen-readme';

const EXPECTED_RUNTIME_EXPORTS = [
  'BASE', 'COLOR_START', 'FINISHED', 'GRID_SIZE', 'LAYOUT_15', 'LEGACY_ERROR_TEXT', 'LUDO_COLORS', 'LUDO_RULES',
  'LUDO_RULES_CLASSIC', 'LUDO_RULES_FAST', 'LUDO_TIMINGS', 'LUDO_TIMINGS_FAST', 'Ludo', 'RING_SIZE', 'RULES',
  'RULES_VERSION', 'STRETCH_LEN', 'STRETCH_START', 'applyMove', 'applyRoll', 'buildMatchRecord', 'cellFor', 'fromWire', 'initialState',
  'isBlockedByOpponent', 'isEffectivelySafe', 'isPathBlocked', 'isSafeSquare', 'landingPosition', 'legalTokenMoves',
  'previewMove', 'removePlayer', 'resolveRules', 'ringCell', 'stackSize', 'startCell', 'status', 'toAbsolute',
  'toLocal', 'toWire', 'toWireRules',
].sort();

test('public surface: exactly the documented names, nothing internal leaks', () => {
  assert.deepEqual(Object.keys(api).sort(), EXPECTED_RUNTIME_EXPORTS);
  for (const leaked of ['cloneState', 'deriveLastEvent', 'canMove']) assert.equal(leaked in api, false, leaked);
});

test('RULES_VERSION equals package.json version', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(api.RULES_VERSION, pkg.version);
  assert.match(api.RULES_VERSION, /^\d+\.\d+\.\d+/);
});

test('README.md is exactly what gen-readme produces from the code', () => {
  assert.equal(readFileSync(new URL('../README.md', import.meta.url), 'utf8'), buildReadme());
});

test('README rules table shows the real defaults', () => {
  const md = buildReadme();
  for (const [k, v] of Object.entries(api.LUDO_RULES)) {
    if (k === 'boardSize' || k === 'homeStraightLen') continue;
    assert.ok(md.includes(`\`${k}\``) && md.includes(Array.isArray(v) ? v.join(', ') : String(v)), k);
  }
});

const hermes = (dir?: string) => spawnSync(process.execPath, ['scripts/check-hermes.mjs', ...(dir ? [dir] : [])], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' });

test('check-hermes passes on src', () => {
  const r = hermes();
  assert.equal(r.status, 0, r.stderr);
});

test('check-hermes fails on every banned construct (the checker itself works)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-'));
  const bad: Array<[string, string]> = [
    ['Date.now', 'export const t = Date.now();'], ['Math.random', 'export const r = Math.random();'],
    ['structuredClone', 'export const c = structuredClone({});'], ['Object.hasOwn', "export const h = Object.hasOwn({}, 'a');"],
    ['replaceAll', "export const q = 'a'.replaceAll('a', 'b');"], ['.at(', 'export const z = [1].at(-1);'],
    ['findLast', 'export const l = [1].findLast(x => x);'], ['BigInt', 'export const b = BigInt(1);'],
    ['Map', 'export const m = new Map();'], ['Set', 'export const s = new Set();'], ['Intl', 'export const i = Intl.NumberFormat;'],
    ['process', 'export const p = process.env;'], ['Buffer', "export const f = Buffer.from('');"],
    ['require', "export const q = require('x');"], ['node: import', "import fs from 'node:fs';\nexport const f = fs;"],
    ['outside import', "import { a } from '../outside';\nexport const f = a;"], ['package import', "import x from 'lodash';\nexport const f = x;"],
    ['multi-line outside import', "import {\n  a,\n} from '../outside';\nexport const f = a;"],
    ['dynamic import', "export const d = import('y');"], ['top-level call', 'doThing();'],
  ];
  for (const [name, code] of bad) {
    writeFileSync(join(dir, 'x.ts'), code + '\n');
    const r = hermes(dir);
    assert.equal(r.status, 1, `${name} was not flagged`);
  }
  writeFileSync(join(dir, 'x.ts'), '// Date.now Math.random in a comment is fine\nexport const ok = 1;\n');
  assert.equal(hermes(dir).status, 0);
});
