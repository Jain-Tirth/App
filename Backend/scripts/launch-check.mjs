/**
 * Launch-readiness check for the three security items that must be done before public launch
 * (spec/15 SEC-24, SEC-43, SEC-45). It reads the repository and says READY or BLOCKED for each, with the reason.
 * It cannot do the human parts (name the people, run the exercise, commission the test); it only refuses to
 * pretend they are done. Usage: npm run launch:check   (exit code 1 while anything is blocked)
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (relative) => (existsSync(path.join(ROOT, relative)) ? readFileSync(path.join(ROOT, relative), 'utf8') : null);
const results = [];
const check = (id, title, problems) => results.push({ id, title, problems });

// SEC-24 breach readiness: a plan with real people in it, and a tabletop that has actually been run.
{
  const problems = [];
  const plan = read('docs/security/incident-response-plan.md');
  if (plan === null) problems.push('docs/security/incident-response-plan.md is missing');
  else {
    const open = (plan.match(/\[TO BE FILLED/g) ?? []).length;
    if (open > 0) problems.push(`incident-response-plan.md still has ${open} [TO BE FILLED] placeholder(s) (roles, regulator contacts, last review date)`);
  }
  const exercise = read('docs/security/tabletop-exercise.md');
  if (exercise === null) problems.push('docs/security/tabletop-exercise.md is missing');
  else if (/\[TO BE FILLED: first exercise/.test(exercise)) problems.push('no tabletop exercise has been recorded yet');
  check('SEC-24', 'Breach readiness', problems);
}

// SEC-43 monitoring and alerting: the code exists (checked by tests); the human part is where alerts go.
{
  const problems = [];
  const env = read('Backend/.env.production') ?? read('Backend/.env.production.example') ?? '';
  if (!/^SECURITY_ALERT_EMAIL=\S+/m.test(env)) problems.push('SECURITY_ALERT_EMAIL is not set for production (alerts would only reach the server log)');
  problems.push('confirm by hand that `npm run security:evaluate` runs every minute on the production scheduler');
  check('SEC-43', 'Security monitoring and alerting', problems);
}

// SEC-45 disclosure and penetration test.
{
  const problems = [];
  const txt = read('UserWeb/public/.well-known/security.txt');
  if (txt === null) problems.push('security.txt is missing');
  else {
    if (/\.invalid/.test(txt)) problems.push('security.txt still has ".invalid" placeholder contact or policy addresses');
    const expires = /^Expires:\s*(\S+)/m.exec(txt)?.[1];
    if (!expires || Number.isNaN(Date.parse(expires)) || Date.parse(expires) < Date.now()) problems.push('security.txt "Expires" is missing or in the past');
  }
  const policy = read('docs/security/vulnerability-disclosure.md');
  if (policy === null) problems.push('docs/security/vulnerability-disclosure.md is missing');
  else if (/\[TO BE FILLED/.test(policy)) problems.push('vulnerability-disclosure.md still has a [TO BE FILLED] placeholder');
  const report = read('docs/security/pentest-report.md');
  if (report === null) problems.push('no external penetration test report (docs/security/pentest-report.md); the report must state "Open high or critical findings: 0"');
  else if (!/Open high or critical findings:\s*0\b/.test(report)) problems.push('the penetration test report does not state "Open high or critical findings: 0"');
  check('SEC-45', 'Vulnerability disclosure and penetration test', problems);
}

let blocked = false;
for (const { id, title, problems } of results) {
  const state = problems.length === 0 ? 'READY  ' : 'BLOCKED';
  if (problems.length > 0) blocked = true;
  console.log(`${state} ${id} ${title}`);
  for (const problem of problems) console.log(`          - ${problem}`);
}
console.log(blocked ? '\nNot ready for public launch.' : '\nAll three launch prerequisites are ready.');
process.exit(blocked ? 1 : 0);
