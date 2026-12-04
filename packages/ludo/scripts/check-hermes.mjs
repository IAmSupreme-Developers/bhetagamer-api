// Hygiene check for React Native / Hermes safety (guide 4.7, plan 6.4).
//   node scripts/check-hermes.mjs [srcDir]     default srcDir: ../src
// Fails (exit 1) if src contains: Date.now, Math.random, structuredClone, Object.hasOwn,
// replaceAll, .at(, findLast/findLastIndex, BigInt, Map/Set, Intl, Node built-ins or globals
// (process, Buffer, require, node: imports), any import that is not a relative './' import
// (nothing outside src, no dependencies), dynamic import, top-level await, class static blocks,
// or a top-level statement that is a bare call (a side effect). Comments are ignored.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2] || fileURLToPath(new URL('../src/', import.meta.url));

const RULES = [
  [/\bDate\s*\.\s*now\b/, 'Date.now (inject time)'],
  [/\bMath\s*\.\s*random\b/, 'Math.random (inject randomness)'],
  [/\bstructuredClone\b/, 'structuredClone (Hermes support varies)'],
  [/\bObject\s*\.\s*hasOwn\b/, 'Object.hasOwn (Hermes support varies)'],
  [/\breplaceAll\b/, 'String.prototype.replaceAll (Hermes support varies)'],
  [/\.\s*at\s*\(/, 'Array.prototype.at (Hermes support varies)'],
  [/\bfindLast(Index)?\b/, 'findLast/findLastIndex (Hermes support varies)'],
  [/\bBigInt\b|\b\d+n\b/, 'BigInt'],
  [/\bnew\s+(Map|Set|WeakMap|WeakSet)\b|\b(Map|Set)\s*</, 'Map or Set (state must be plain JSON)'],
  [/\bIntl\b/, 'Intl (Hermes support varies)'],
  [/\bprocess\s*\./, 'process (Node global)'],
  [/\bBuffer\b/, 'Buffer (Node global)'],
  [/\brequire\s*\(/, 'require (Node)'],
  [/\bimport\s*\(/, 'dynamic import'],
  [/\bstatic\s*\{/, 'class static block'],
  [/^\s*await\b/m, 'top-level await'],
];

/** Remove comments, keep everything else (strings stay: a banned word in a string is still suspicious). */
function stripComments(src) {
  let out = '';
  for (let i = 0; i < src.length; ) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; }
    else if (c === '/' && n === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; } i += 2; }
    else if (c === '"' || c === "'" || c === '`') {
      const q = c; out += c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') { out += src[i++]; } out += src[i++]; }
      out += q; i++;
    } else { out += c; i++; }
  }
  return out;
}

const problems = [];
const files = readdirSync(dir).filter(f => /\.(ts|tsx|js|mjs)$/.test(f) && statSync(join(dir, f)).isFile());
for (const f of files) {
  const text = stripComments(readFileSync(join(dir, f), 'utf8'));
  const lines = text.split('\n');
  for (const [re, why] of RULES) {
    lines.forEach((line, i) => { if (re.test(line)) problems.push(`${f}:${i + 1}: ${why}`); });
  }
  lines.forEach((line, i) => {
    const m = line.match(/\bfrom\s*['"]([^'"]+)['"]/) || line.match(/^\s*import\s*['"]([^'"]+)['"]/);
    if (m && !m[1].startsWith('./')) problems.push(`${f}:${i + 1}: import "${m[1]}" is not a relative ./ import (no outside imports, no dependencies, no node: built-ins)`);
    // top-level side effect: a column-0 line that starts like a bare call or assignment
    if (/^[A-Za-z_$][\w$.]*\s*\(/.test(line) && !/^(export|import|const|let|var|type|interface|function|class|enum|declare|async)\b/.test(line)) problems.push(`${f}:${i + 1}: top-level call (side effect)`);
    if (/^(console|globalThis|window|self)\b/.test(line)) problems.push(`${f}:${i + 1}: top-level global access (side effect)`);
  });
}

if (problems.length) {
  console.error(`check-hermes: ${problems.length} problem(s) in ${dir}`);
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log(`check-hermes: ${files.length} files clean`);
