// Runs ONE *.api.mjs suite against the test database (the suite boots its own app instances if it needs them).
// Usage: node tests/e2e/run-one-api.mjs forgot-password.api.mjs   (build first: npm --prefix Backend run build)
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(HERE, '..', '..', 'Backend', 'package.json'));
const pg = require('pg');
const DB = 'postgresql://postgres:postgres@localhost:5428/dhobi_matrimony_test';
const file = process.argv[2];
const db = new pg.Client({ connectionString: DB });
await db.connect();
const m = await import(pathToFileURL(path.join(HERE, file)).href);
let rows;
try {
  rows = await m.run({ baseUrl: 'http://127.0.0.1:3101/api/v1', databaseUrl: DB, database: { query: (s, p) => db.query(s, p) } });
} catch (e) {
  console.log(`SUITE CRASHED ${e.stack}`);
  process.exit(1);
}
await db.end();
let bad = 0;
for (const r of rows) {
  if (r.status !== 'PASS') bad++;
  console.log(`${r.status} | ${r.ac} | ${r.evidence}`);
}
console.log(`rows=${rows.length} nonpass=${bad}`);
process.exit(bad ? 1 : 0);
