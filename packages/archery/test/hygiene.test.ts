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
  ['dynamic import', /\bimport\(/], ['structuredClone', /structuredClone/],
  ['engine-dependent Math', /Math\.(sin|cos|tan|asin|acos|atan|atan2|pow|exp|log|log2|log10|cbrt|hypot|sinh|cosh|tanh|expm1|log1p)\b/],
  ['exponent operator', /\*\*/],
];

for (const f of files) {
  test(`hygiene: ${f}`, () => {
    const src = strip(readFileSync(new URL(f, dir), 'utf8'));
    for (const [name, re] of banned) assert.ok(!re.test(src), `${f} uses ${name}`);
  });
}
test('hygiene: package has no runtime dependencies', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
});
