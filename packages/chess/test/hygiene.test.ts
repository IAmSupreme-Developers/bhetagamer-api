import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../src/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const banned: Array<[string, RegExp]> = [
  ['Math.random', /Math\.random/], ['Date.now', /Date\.now/], ['new Date', /new Date/], ['performance.now', /performance\.now/],
  ['Node built-in import', /from ['"](node:|fs|path|crypto|os|util|events|buffer)/], ['require', /\brequire\(/],
  ['process', /\bprocess\./], ['setTimeout', /setTimeout|setInterval/], ['console', /console\./],
  ['dynamic import', /\bimport\(/], ['structuredClone', /structuredClone/], ['Array.prototype.at', /\.at\(/], ['Object.hasOwn', /Object\.hasOwn/],
];

for (const f of files) {
  test(`hygiene: ${f}`, () => {
    const src = strip(readFileSync(new URL(f, dir), 'utf8'));
    for (const [name, re] of banned) assert.ok(!re.test(src), `${f} uses ${name}`);
  });
}
test('hygiene: chess.js is a peer dependency, the package has no runtime dependencies', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.ok(pkg.peerDependencies['chess.js']);
  for (const f of files) for (const m of readFileSync(new URL(f, dir), 'utf8').matchAll(/from ['"]([^'"./][^'"]*)['"]/g)) assert.equal(m[1], 'chess.js', `${f} imports ${m[1]}`);
});
