// Fails when a file in packages/core/src uses a browser API, a package import, or React.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src');
const BROWSER = /\bwindow\b|\bdocument\.(createElement|head|body|getElement|querySelector|cookie|title|addEventListener|documentElement)|localStorage|sessionStorage|\bnavigator\.|import\.meta|from 'react|from "react|__APP_VERSION__/;
const bad = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) { walk(full); continue; }
    if (!name.endsWith('.ts')) continue;
    const text = readFileSync(full, 'utf8');
    if (BROWSER.test(text)) bad.push(`${path.relative(SRC, full)}: uses a browser feature`);
    // `from '...'` after whitespace (not a quoted word) and dynamic import('...').
    for (const m of text.matchAll(/(?:^|\s)from\s+'([^']+)'|\bimport\(\s*'([^']+)'/g)) {
      const spec = m[1] ?? m[2];
      if (!spec.startsWith('.')) bad.push(`${path.relative(SRC, full)}: imports the package ${spec}`);
    }
  }
}
walk(SRC);
if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
console.log('packages/core is browser-free');
