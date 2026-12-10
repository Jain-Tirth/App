/**
 * Phase 2 story 11 - security prerequisites against a real API and PostgreSQL: monitoring and alerting
 * (SEC-43), the admin network allowlist (SEC-17) and the real-time origin check (SEC-33).
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BACKEND_DIR } from '../../Backend/scripts/test-db.mjs';

export const name = 'Phase 2 story 11 - security';
const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });

async function call(baseUrl, method, p, { token, body, headers = {} } = {}) {
  const r = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* empty or not json */ }
  return { status: r.status, body: json };
}

function boot(port, databaseUrl, extraEnv) {
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: BACKEND_DIR,
    env: { ...process.env, DATABASE_URL: databaseUrl, PORT: String(port), NODE_ENV: 'development', STORAGE_PROVIDER: 'fake', KYC_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (c) => (output += c));
  child.stderr.on('data', (c) => (output += c));
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, exited, out: () => output };
}

async function waitUp(url) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${url}/consents/current`);
      if (r.status === 401 || r.ok) return true;
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

export async function run({ baseUrl, databaseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const adminEmail = `admin-sec${Date.now()}@example.test`;
  const adminId = randomUUID();
  const adminPassword = 'AdminPass123!';
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Sec Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash(adminPassword, 10), `6${String(Date.now()).slice(-9)}`]);
  const login = async (url, headers = {}) => call(url, 'POST', '/admin/login', { body: { email: adminEmail, password: adminPassword }, headers });
  const A = (await login(baseUrl)).body?.accessToken;
  if (!A) throw new Error('no admin token');
  const count = async (type) => (await db(`select coalesce(sum("count"),0)::int n from "SecurityEvents" where type=$1`, [type])).rows[0].n;
  const settle = () => new Promise((r) => setTimeout(r, 1200));

  // AC1 failed sign-ins, forged webhooks and refused admin calls are counted; planned maintenance is not.
  const loginBefore = await count('auth.login_failed');
  const fiveBefore = await count('http.4xx');
  await call(baseUrl, 'POST', '/auth/login', { body: { email: `nobody${Date.now()}@example.test`, password: 'Wrong12345' } });
  await call(baseUrl, 'POST', '/auth/login', { body: { email: `nobody${Date.now()}@example.test`, password: 'Wrong12345' } });
  await settle();
  const loginAfter = await count('auth.login_failed');
  const fourAfter = await count('http.4xx');
  const deniedBefore = await count('admin.denied');
  await call(baseUrl, 'GET', '/admin/operations/state');
  await settle();
  const deniedAfter = await count('admin.denied');
  await call(baseUrl, 'PUT', '/admin/operations/maintenance', { token: A, body: { enabled: true, message: 'Test.' } });
  const fiveXxBefore = await count('http.5xx');
  await call(baseUrl, 'GET', '/discovery/recommendations');
  await call(baseUrl, 'PUT', '/admin/operations/maintenance', { token: A, body: { enabled: false } });
  await settle();
  const fiveXxAfter = await count('http.5xx');
  out.push(row('AC1-signals-counted', loginAfter - loginBefore === 2 && fourAfter - fiveBefore >= 2 && deniedAfter - deniedBefore === 1 && fiveXxAfter === fiveXxBefore,
    `failed sign-ins +${loginAfter - loginBefore}, 4xx +${fourAfter - fiveBefore}, refused admin call +${deniedAfter - deniedBefore}, 5xx during maintenance +${fiveXxAfter - fiveXxBefore}`));

  // AC2 a burst of forged payment webhooks raises one alert, once per window; the team can read and acknowledge it.
  await db(`delete from "SecurityAlerts" where type='payments.webhook_signature_invalid'`);
  await db(`delete from "SecurityEvents" where type='payments.webhook_signature_invalid'`);
  for (let i = 0; i < 4; i++) await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { body: { event: `forged-${i}` }, headers: { 'x-razorpay-signature': 'forged' } });
  await settle();
  const first = await call(baseUrl, 'POST', '/admin/security/evaluate', { token: A });
  const second = await call(baseUrl, 'POST', '/admin/security/evaluate', { token: A });
  const raised = (first.body?.raised ?? []).find((a) => a.type === 'payments.webhook_signature_invalid');
  const again = (second.body?.raised ?? []).find((a) => a.type === 'payments.webhook_signature_invalid');
  const list = await call(baseUrl, 'GET', '/admin/security/alerts?status=open', { token: A });
  const mine = (list.body?.items ?? []).find((a) => a.id === raised?.id);
  const ack = await call(baseUrl, 'POST', `/admin/security/alerts/${raised?.id}/acknowledge`, { token: A });
  const ackAgain = await call(baseUrl, 'POST', `/admin/security/alerts/${raised?.id}/acknowledge`, { token: A });
  const anonymous = await call(baseUrl, 'GET', '/admin/security/alerts');
  const audited = (await db(`select count(*)::int n from "AdminAuditLog" where "adminId"=$1 and action='security.alert.acknowledge'`, [adminId])).rows[0].n;
  out.push(row('AC2-spike-raises-one-alert', !!raised && raised.count >= 4 && !again && mine?.status === 'open' && /forging payment events/.test(mine?.meaning ?? '') && ack.status === 200 && ackAgain.status === 404 && anonymous.status === 401 && audited === 1,
    `first evaluation raised ${raised ? `${raised.count} events` : 'nothing'}, same window again ${again ? 'raised twice' : 'nothing new'}, listed open ${mine?.status}, acknowledge ${ack.status} then ${ackAgain.status}, anonymous ${anonymous.status}, audited ${audited}`));

  // AC3 below the threshold nothing is raised.
  await db(`delete from "SecurityAlerts" where type='admin.denied'`);
  await db(`delete from "SecurityEvents" where type='admin.denied'`);
  for (let i = 0; i < 3; i++) await call(baseUrl, 'GET', '/admin/operations/state');
  await settle();
  const quiet = await call(baseUrl, 'POST', '/admin/security/evaluate', { token: A });
  out.push(row('AC3-below-threshold-quiet', !(quiet.body?.raised ?? []).some((a) => a.type === 'admin.denied'), `3 refused admin calls (threshold 10) raised ${JSON.stringify((quiet.body?.raised ?? []).filter((a) => a.type === 'admin.denied'))}`));

  // AC4 admin network allowlist: a forged X-Forwarded-For does not open the door; a trusted proxy count does.
  const portA = 3140 + randomInt(0, 20);
  const strict = boot(portA, databaseUrl, { ADMIN_IP_ALLOWLIST: '203.0.113.9,198.51.100.0/24' });
  const portB = portA + 21;
  const viaProxy = boot(portB, databaseUrl, { ADMIN_IP_ALLOWLIST: '203.0.113.9', TRUST_PROXY_HOPS: '1' });
  const portC = portB + 1;
  const local = boot(portC, databaseUrl, { ADMIN_IP_ALLOWLIST: '127.0.0.1,::1,::ffff:127.0.0.1' });
  const portD = portC + 1;
  const broken = boot(portD, databaseUrl, { ADMIN_IP_ALLOWLIST: 'not-an-address' });
  try {
    const up = await Promise.all([waitUp(`http://127.0.0.1:${portA}/api/v1`), waitUp(`http://127.0.0.1:${portB}/api/v1`), waitUp(`http://127.0.0.1:${portC}/api/v1`)]);
    if (!up.every(Boolean)) throw new Error(`instances did not start: ${strict.out().slice(-300)} | ${viaProxy.out().slice(-300)} | ${local.out().slice(-300)}`);
    const urlA = `http://127.0.0.1:${portA}/api/v1`;
    const urlB = `http://127.0.0.1:${portB}/api/v1`;
    const urlC = `http://127.0.0.1:${portC}/api/v1`;
    const blocked = await login(urlA);
    const spoofed = await login(urlA, { 'x-forwarded-for': '203.0.113.9' });
    const memberSide = await call(urlA, 'GET', '/consents/current');
    const behindProxyAllowed = await login(urlB, { 'x-forwarded-for': '203.0.113.9' });
    const behindProxyOther = await login(urlB, { 'x-forwarded-for': '192.0.2.77' });
    const allowedLocal = await login(urlC);
    const exit = await Promise.race([broken.exited, new Promise((r) => setTimeout(() => r('still-running'), 15000))]);
    out.push(row('AC4-admin-network-allowlist',
      blocked.status === 403 && blocked.body?.code === 'ADMIN_NETWORK_DENIED' && spoofed.status === 403 && memberSide.status !== 403
      && behindProxyAllowed.status === 201 && behindProxyOther.status === 403 && allowedLocal.status === 201 && exit !== 'still-running' && exit !== 0,
      `outside list ${blocked.status} ${blocked.body?.code}, forged X-Forwarded-For with no trusted proxy ${spoofed.status}, member API still reaches its own auth check (${memberSide.status}, not 403), one trusted proxy: allowed address ${behindProxyAllowed.status} / other ${behindProxyOther.status}, own address listed ${allowedLocal.status}, malformed list: server ${exit === 'still-running' ? 'started anyway' : `refused to start (exit ${exit})`}`));
  } finally {
    for (const instance of [strict, viaProxy, local, broken]) instance.child.kill();
  }

  // AC6 SEC-17 bulk ID views (limit 2 per hour on this instance) and the audit IP ignoring a forged X-Forwarded-For.
  const portE = 3190 + randomInt(0, 9);
  const limited = boot(portE, databaseUrl, { ADMIN_ID_VIEWS_PER_HOUR: '2' });
  try {
    const urlE = `http://127.0.0.1:${portE}/api/v1`;
    if (!(await waitUp(urlE))) throw new Error(`limited instance did not start: ${limited.out().slice(-300)}`);
    const E = (await login(urlE)).body?.accessToken;
    const memberId = randomUUID();
    await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus","profileReviewStatus") values($1,'Id View Member',$2,'x',$3,'user','pending','submitted')`,
      [memberId, `idview${Date.now()}@example.test`, `7${String(Date.now()).slice(-9)}`]);
    const kyc = await db(`insert into "KycVerifications"("userId",status,"providerSessionId","documentType","idNumberEncrypted","idNumberLast4") values($1,'needsReview',$2,'pan','enc','234F') returning id`, [memberId, `sess-${memberId}`]);
    for (const purpose of ['kycPhoto', 'kycId']) {
      await db(`insert into "KycMedia"(id,"verificationId","userId",purpose,"contentType","sizeBytes","storageKey",checksum,"attachedAt") values($1,$2,$3,$4,'image/jpeg',1000,$5,'ab',now())`,
        [randomUUID(), kyc.rows[0].id, memberId, purpose, `kyc/${memberId}/${purpose}`]);
    }
    // One alert per rule per window: an alert from an earlier run in the last hour would hide this run's.
    await db(`delete from "SecurityAlerts" where type = 'admin.bulk_id_view'`);
    const signalsBefore = await count('admin.bulk_id_view');
    const forged = { 'x-forwarded-for': '203.0.113.66' };
    const view = (query = '') => call(urlE, 'GET', `/admin/profiles/${memberId}/id-document${query}`, { token: E, headers: forged });
    const first = await view();
    const second = await view();
    const refused = await view();
    const shortReason = await view('?reason=no');
    const withReason = await view(`?reason=${encodeURIComponent('Fraud report follow-up')}`);
    const signalsAfter = await count('admin.bulk_id_view');
    const rows = (await db(`select notes, "ipAddress" from "AdminAuditLog" where "adminId"=$1 and action='VIEW_DOCUMENT' and "targetId"=$2 order by "createdAt"`, [adminId, memberId])).rows;
    const raised = await call(urlE, 'POST', '/admin/security/evaluate', { token: E });
    const alerted = (raised.body?.raised ?? []).some((a) => a.type === 'admin.bulk_id_view')
      || (await db(`select 1 from "SecurityAlerts" where type='admin.bulk_id_view' and status='open'`)).rows.length > 0;
    const ips = [...new Set(rows.map((r) => String(r.ipAddress)))];
    out.push(row('AC6-bulk-id-views-need-a-reason',
      first.status === 200 && second.status === 200 && refused.status === 400 && refused.body?.code === 'ID_VIEW_REASON_REQUIRED' && refused.body?.details?.limit === 2
      && shortReason.status === 400 && withReason.status === 200 && rows.length === 3 && rows[2].notes === 'Fraud report follow-up'
      && signalsAfter - signalsBefore === 1 && alerted,
      `views 1-2 ${first.status}/${second.status}, third without reason ${refused.status} ${refused.body?.code} (limit ${refused.body?.details?.limit}), too-short reason ${shortReason.status}, with reason ${withReason.status}; audit rows ${rows.length}, last reason "${rows[2]?.notes}"; bulk-view signals +${signalsAfter - signalsBefore}; alert raised ${alerted}`));
    out.push(row('AC7-audit-ip-ignores-forged-forwarded-for', ips.length === 1 && ips[0] !== '203.0.113.66' && /127\.0\.0\.1|::1/.test(ips[0]),
      `audit IPs with a forged X-Forwarded-For and no trusted proxy: ${JSON.stringify(ips)}`));
    await db(`update "SecurityAlerts" set status='acknowledged' where type='admin.bulk_id_view' and status='open'`);
  } finally {
    limited.child.kill();
  }

  // AC5 real-time socket origin check (production rule, proven on the rule itself, see the unit spec); here the dev server accepts any origin.
  const io = await fetch(`${baseUrl.replace('/api/v1', '')}/api/v1/socket.io/?EIO=4&transport=polling`, { headers: { origin: 'https://evil.example' } });
  out.push(row('AC5-dev-socket-handshake-reachable', io.status === 200, `polling handshake with a foreign origin in development: ${io.status} (production restricts to REALTIME_ALLOWED_ORIGINS)`));

  return out;
}
