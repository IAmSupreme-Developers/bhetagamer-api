const fs = require('fs'), path = require('path');
const root = 'C:/l/k/node_modules/.pnpm';
const names = ['expo-gl', 'expo-modules-core', 'expo-updates'];
let patched = 0, skipped = 0;
for (const dir of fs.readdirSync(root)) {
  const name = names.find((n) => dir.startsWith(n + '@'));
  if (!name) continue;
  const f = path.join(root, dir, 'node_modules', name, 'android', 'build.gradle');
  if (!fs.existsSync(f)) continue;
  let s = fs.readFileSync(f, 'utf8');
  if (s.includes('buildStagingDirectory')) { skipped++; continue; }
  const crlf = s.includes('\r\n');
  const re = /(\n(\s*)externalNativeBuild\s*\{\r?\n\s*cmake\s*\{\r?\n\s*path "CMakeLists\.txt"\r?\n)/;
  if (!re.test(s)) { console.log('NO MATCH', dir); continue; }
  const nl = crlf ? '\r\n' : '\n';
  s = s.replace(re, (m) => m + `      if (org.gradle.internal.os.OperatingSystem.current().isWindows()) {${nl}        buildStagingDirectory file("C:/cxx/${name}")${nl}      }${nl}`);
  fs.writeFileSync(f, s);
  patched++; console.log('patched', dir.slice(0, 40));
}
console.log({ patched, skipped });
