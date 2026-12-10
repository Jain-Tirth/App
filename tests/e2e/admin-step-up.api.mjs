/**
 * Phase 2 SEC-17 - admin sign-in from a new device needs an emailed code (behind "admin.newDeviceStepUp.enabled").
 * Real HTTP + PostgreSQL with the dev mail sender (the code is returned outside production). The switch is restored.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));
export const name = 'Phase 2 SEC-17 - Admin new-device step-up';
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });
const FLAG = 'admin.newDeviceStepUp.enabled';

async function call(baseUrl, method, p, { token, body, headers } = {}) {
  const r = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(headers ?? {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* raw */ }
  return { status: r.status, body: json, text };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const before = (await db(`select value from "AppSettings" where key=$1`, [FLAG])).rows[0]?.value ?? false;
  const adminId = randomUUID();
  const email = `admin-stepup${Date.now()}@example.test`;
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Step Admin',$2,$3,$4,'admin','active')`,
    [adminId, email, await req('bcrypt').hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const device = () => randomBytes(18).toString('base64url');
  const login = (deviceId, password = 'AdminPass123!', headers) => call(baseUrl, 'POST', '/admin/login', { body: { email, password, ...(deviceId ? { deviceId } : {}) }, headers });
  const verify = (challengeId, code, deviceId) => call(baseUrl, 'POST', '/admin/login/verify', { body: { challengeId, code, deviceId } });
  const laptop = device();
  try {
    // AC1 switch off: login works as before, and the device is remembered (only as a hash).
    await db(`update "AppSettings" set value='false'::jsonb where key=$1`, [FLAG]);
    const off = await login(laptop);
    const legacy = await login(undefined);
    const devices = (await db(`select "deviceHash" from "AdminTrustedDevices" where "adminId"=$1`, [adminId])).rows;
    out.push(row('AC1-off-unchanged-device-remembered', !!off.body?.accessToken && !!legacy.body?.accessToken && devices.length === 1 && devices[0].deviceHash !== laptop && /^[0-9a-f]{64}$/.test(devices[0].deviceHash),
      `off=${!!off.body?.accessToken} noDevice=${!!legacy.body?.accessToken} devices=${devices.length}`));

    // AC2 switch on: the known device signs straight in; a new device gets no token, only a challenge; a wrong password never does.
    await db(`update "AppSettings" set value='true'::jsonb where key=$1`, [FLAG]);
    const known = await login(laptop);
    const phone = device();
    const fresh = await login(phone);
    const wrongPw = await login(device(), 'WrongPass123!');
    const missing = await login(undefined);
    out.push(row('AC2-new-device-challenged', !!known.body?.accessToken && fresh.body?.stepUpRequired === true && !fresh.body?.accessToken && fresh.body?.reason === 'newDevice'
      && /^a\*+@example\.test$/.test(fresh.body?.sentTo ?? '') && /^\d{6}$/.test(fresh.body?.devCode ?? '') && wrongPw.status === 401 && missing.body?.code === 'ADMIN_DEVICE_REQUIRED',
    `known=${!!known.body?.accessToken} fresh=${fresh.body?.stepUpRequired}/${fresh.body?.sentTo} wrongPw=${wrongPw.status} missing=${missing.body?.code}`));

    // AC3 the code works once, only with the same device; then that device is trusted.
    const otherDevice = await verify(fresh.body.challengeId, fresh.body.devCode, device());
    const wrong = await verify(fresh.body.challengeId, fresh.body.devCode === '000000' ? '111111' : '000000', phone);
    const ok = await verify(fresh.body.challengeId, fresh.body.devCode, phone);
    const reuse = await verify(fresh.body.challengeId, fresh.body.devCode, phone);
    const trusted = await login(phone);
    const me = await call(baseUrl, 'GET', '/admin/stats', { token: ok.body?.accessToken });
    out.push(row('AC3-code-once-then-trusted', otherDevice.body?.code === 'ADMIN_STEP_UP_INVALID' && wrong.body?.code === 'ADMIN_STEP_UP_INVALID' && !!ok.body?.accessToken
      && reuse.body?.code === 'ADMIN_STEP_UP_INVALID' && !!trusted.body?.accessToken && me.status === 200,
    `otherDevice=${otherDevice.body?.code} wrong=${wrong.body?.code} ok=${!!ok.body?.accessToken} reuse=${reuse.body?.code} trusted=${!!trusted.body?.accessToken} stats=${me.status}`));

    // AC4 five wrong codes lock the challenge; an expired code is refused.
    const tablet = device();
    const c2 = await login(tablet);
    const codes = [];
    for (let i = 0; i < 5; i += 1) codes.push((await verify(c2.body.challengeId, '99999' + i, tablet)).body?.code);
    const afterLock = await verify(c2.body.challengeId, c2.body.devCode, tablet);
    const c3 = await login(tablet);
    await db(`update "AdminLoginChallenges" set "expiresAt" = now() - interval '1 minute' where id=$1`, [c3.body.challengeId]);
    const expired = await verify(c3.body.challengeId, c3.body.devCode, tablet);
    out.push(row('AC4-lock-and-expiry', codes.slice(0, 4).every((c) => c === 'ADMIN_STEP_UP_INVALID') && codes[4] === 'ADMIN_STEP_UP_LOCKED' && afterLock.body?.code === 'ADMIN_STEP_UP_INVALID'
      && expired.status === 410 && expired.body?.code === 'ADMIN_STEP_UP_EXPIRED',
    `codes=${codes} afterLock=${afterLock.body?.code} expired=${expired.status}`));

    // AC5 every step is audited; a country header is ignored unless a trusted proxy is configured.
    const audit = (await db(`select action from "AdminAuditLog" where "adminId"=$1`, [adminId])).rows.map((r) => r.action);
    const spoof = await login(laptop, 'AdminPass123!', { 'cf-ipcountry': 'RU' });
    out.push(row('AC5-audit-and-no-spoofed-country', audit.filter((a) => a === 'ADMIN_STEP_UP_REQUIRED').length === 3 && audit.includes('ADMIN_DEVICE_TRUSTED') && audit.includes('ADMIN_STEP_UP_LOCKED')
      && !!spoof.body?.accessToken,
    `audit=${[...new Set(audit)]} spoofedCountry=${spoof.body?.accessToken ? 'ignored (signed in)' : spoof.body?.reason}`));
  } finally {
    await db(`update "AppSettings" set value=$2::jsonb where key=$1`, [FLAG, JSON.stringify(before)]);
    await db(`delete from "AdminAuditLog" where "adminId"=$1`, [adminId]);
    await db(`delete from "Users" where id=$1`, [adminId]);
  }
  return out;
}
