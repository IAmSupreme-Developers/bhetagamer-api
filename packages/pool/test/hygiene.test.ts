import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { sin, cos, atan2 } from '../src/index';

const dir = new URL('../src/', import.meta.url);
const files = readdirSync(dir).filter(f => f.endsWith('.ts') && f !== 'version.ts');

// The package must give the same answer on every JS engine, and must run on React Native / Hermes.
const BANNED: Array<[RegExp, string]> = [
  [/Math\.random/, 'Math.random'], [/Date\.now/, 'Date.now'], [/new Date/, 'new Date'], [/structuredClone/, 'structuredClone'],
  [/\.at\(/, 'Array.at'], [/Object\.hasOwn/, 'Object.hasOwn'], [/from ['"]node:/, 'node: built-in'], [/require\(/, 'require'],
  [/Math\.(sin|cos|tan|atan|atan2|asin|acos|pow|exp|log|log2|log10|cbrt|hypot|sinh|cosh|tanh|expm1|log1p)\b/, 'engine-dependent Math function'],
  [/\*\*/, '** (pow)'], [/setTimeout|setInterval|process\./, 'timers/process'],
];

test('src uses no banned API', () => {
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map(l => l.replace(/\s\/\/.*$/, '')).filter(l => !l.trim().startsWith('//')).join('\n');
    for (const [re, name] of BANNED) assert.ok(!re.test(text), `${f} uses ${name}`);
  }
});

test('own sin, cos and atan2 agree with Math to 1e-12 over the whole circle and large angles', () => {
  for (let i = -4000; i <= 4000; i++) {
    const x = i * 0.0123;
    assert.ok(Math.abs(sin(x) - Math.sin(x)) < 1e-12, `sin ${x}`);
    assert.ok(Math.abs(cos(x) - Math.cos(x)) < 1e-12, `cos ${x}`);
  }
  for (let i = -200; i <= 200; i++) {
    for (let j = -200; j <= 200; j += 7) {
      const y = i * 3.1, x = j * 2.7;
      assert.ok(Math.abs(atan2(y, x) - Math.atan2(y, x)) < 1e-12, `atan2 ${y},${x}`);
    }
  }
  assert.equal(atan2(0, 0), 0);
  assert.equal(atan2(5, 0), Math.PI / 2);
  assert.equal(atan2(-5, 0), -Math.PI / 2);
});
