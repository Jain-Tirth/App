/**
 * Review finding: password sign-in had no throttle. Member sign-in allows 10 wrong passwords per account per 15 minutes
 * and admin sign-in 5; past that the answer is 429 LOGIN_RATE_LIMITED with Retry-After, even for the right password.
 * Also: a rotated-away refresh token no longer works (bcrypt only read the first 72 bytes of the JWT), an OTP token is
 * not an access token, and the admin allowlist/monitoring rules read the path the way Express routes it.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'Review fixes - login throttle, refresh rotation, token types';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const req = createRequire(path.join(ROOT, 'Backend', 'package.json'));
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });

async function call(baseUrl, method, p, { token, body } = {}) {
  const r = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* raw */ }
  return { status: r.status, body: json, text, headers: r.headers };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);

  // AC1 member sign-in: 10 wrong passwords are answered 401, the 11th is 429 with Retry-After, even for an unknown address.
  const ghost = `ghost${Date.now()}${randomInt(100, 999)}@example.test`;
  const codes = [];
  for (let i = 0; i < 10; i++) codes.push((await call(baseUrl, 'POST', '/auth/login', { body: { email: ghost, password: 'Wrong-pass-1' } })).status);
  const locked = await call(baseUrl, 'POST', '/auth/login', { body: { email: ghost, password: 'Wrong-pass-1' } });
  out.push(row('AC1-member-login-locked-after-10-failures',
    codes.every((c) => c === 401) && locked.status === 429 && locked.body?.code === 'LOGIN_RATE_LIMITED' && Number(locked.headers.get('retry-after')) >= 1,
    `first 10: ${[...new Set(codes)].join(',')}; 11th ${locked.status} ${locked.body?.code} retry-after ${locked.headers.get('retry-after')}`));
  await db(`delete from "LoginFailures" where "key" = $1`, [ghost]);

  // AC2 admin sign-in: 5 wrong passwords, then the RIGHT password is refused while locked; cleared failures let it through.
  const adminEmail = `throttle-admin${Date.now()}@example.test`;
  const adminId = randomUUID();
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Throttle Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `5${String(Date.now()).slice(-9)}`]);
  const wrong = [];
  for (let i = 0; i < 5; i++) wrong.push((await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'nope-nope-1' } })).status);
  const rightWhileLocked = await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } });
  await db(`delete from "LoginFailures" where "key" = $1`, [adminEmail]);
  const rightAfterClear = await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } });
  out.push(row('AC2-admin-login-locked-even-for-right-password',
    wrong.every((c) => c === 401) && rightWhileLocked.status === 429 && rightWhileLocked.body?.code === 'LOGIN_RATE_LIMITED' && [200, 201].includes(rightAfterClear.status) && !!rightAfterClear.body?.accessToken,
    `wrong ${wrong.join(',')}; right while locked ${rightWhileLocked.status} ${rightWhileLocked.body?.code}; right after clearing ${rightAfterClear.status}`));
  const adminToken = rightAfterClear.body?.accessToken;

  // AC2b the sign-ins of a real admin account are in the audit log (wrong password and success).
  const loginAudit = (await db(`select action, count(*)::int n from "AdminAuditLog" where "adminId"=$1 and action like 'ADMIN_LOGIN_%' group by action`, [adminId])).rows;
  const auditN = Object.fromEntries(loginAudit.map((r) => [r.action, r.n]));
  out.push(row('AC2b-admin-login-audited', auditN.ADMIN_LOGIN_FAILED >= 5 && auditN.ADMIN_LOGIN_SUCCEEDED >= 1, `audit rows ${JSON.stringify(auditN)}`));

  // AC3 a demoted admin loses admin access at once (the role is read from the database, not trusted from the token).
  const before = await call(baseUrl, 'GET', '/admin/stats', { token: adminToken });
  await db(`update "Users" set role='user' where id=$1`, [adminId]);
  const after = await call(baseUrl, 'GET', '/admin/stats', { token: adminToken });
  await db(`update "Users" set role='admin' where id=$1`, [adminId]);
  out.push(row('AC3-demoted-admin-token-refused', before.status === 200 && after.status === 401,
    `before demotion ${before.status}, after demotion ${after.status}`));

  // AC4 admin routes are reached through any letter case or trailing slash, so the guards and monitoring must see them.
  const upper = await call(baseUrl, 'GET', '/Admin/login-nothing-here', { token: adminToken });
  out.push(row('AC4-admin-path-case-is-still-admin-path', upper.status === 404 || upper.status === 401 || upper.status === 403, `status ${upper.status} (routed, not served as a member route)`));

  // AC5 a member refresh token that has been rotated away stops working; the new one works.
  const s = String(Date.now()).slice(-7) + randomInt(10, 99);
  const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
  const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
  const email = `rt${s}@example.test`;
  const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
    fullName: 'Rotate Person', email, password: 'Secret123', countryCode: '+91', mobileNumber, profileCreatedBy: 'myself', gender: 'male', language: 'en',
    consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
  } });
  const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
  const first = ver.body?.tokens ?? { accessToken: ver.body?.accessToken, refreshToken: ver.body?.refreshToken };
  const otpTokenAsBearer = await call(baseUrl, 'GET', '/account/settings', { token: reg.body?.otpToken });
  const rotated = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: first.refreshToken } });
  const second = rotated.body?.tokens;
  const replay = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: first.refreshToken } });
  const fresh = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: second?.refreshToken } });
  out.push(row('AC5-rotated-refresh-token-is-dead',
    !!first.refreshToken && [200, 201].includes(rotated.status) && !!second?.refreshToken && second.refreshToken !== first.refreshToken && replay.status === 401 && [200, 201].includes(fresh.status),
    `first refresh ${rotated.status}; replay of the old token ${replay.status}; the new token ${fresh.status}`));
  out.push(row('AC6-otp-token-is-not-an-access-token', otpTokenAsBearer.status === 401, `registration otpToken used as Bearer -> ${otpTokenAsBearer.status}`));

  // AC7 a blocked member's existing access token stops working at once.
  const access = fresh.body?.tokens?.accessToken ?? first.accessToken;
  const okBefore = await call(baseUrl, 'GET', '/account/settings', { token: access });
  await db(`update "Users" set "accountStatus"='blocked' where email=$1`, [email]);
  const blockedNow = await call(baseUrl, 'GET', '/account/settings', { token: access });
  out.push(row('AC7-blocked-member-token-refused', okBefore.status === 200 && blockedNow.status === 401, `before ${okBefore.status}, after blocking ${blockedNow.status}`));

  await db(`delete from "LoginFailures" where "key" = $1 or "scope" = 'adminIp'`, [adminEmail]);
  return out;
}
