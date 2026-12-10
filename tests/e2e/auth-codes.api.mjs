/**
 * Phase 3 story 10 - email verification and mobile+OTP login (dev SMS adapter), plus the phase 1 hardening of the
 * registration code (wrong-guess lock and resend limit). Real HTTP + PostgreSQL. The mobile-login switch is turned on
 * for the run and restored afterwards.
 */
import { randomInt } from 'node:crypto';

export const name = 'Phase 3 story 10 - login codes and email verification';
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });
const FLAG = 'auth.mobileOtpLogin.enabled';

async function call(baseUrl, method, p, { token, body } = {}) {
  const r = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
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
  // Test runs all come from localhost: start with a clean per-IP request count so a quick re-run is not rate limited.
  await db(`delete from "LoginCodes" where "requestIp" in ('127.0.0.1', '::1', '::ffff:127.0.0.1')`);
  const flagBefore = (await db(`select value from "AppSettings" where key=$1`, [FLAG])).rows[0]?.value ?? false;

  async function register() {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `6${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: 'Code Person', email: `code${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender: 'male', language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    return { reg, mobileNumber, userId: reg.body?.userId };
  }
  const verify = (m, otpCode, otpToken) => call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber: m.mobileNumber, otpCode, otpToken } });
  const wrong4 = (c) => (c === '1111' ? '2222' : '1111');

  try {
    // AC1 the registration code is emailed, so verifying it marks the email verified; five wrong guesses kill that code.
    const a = await register();
    const guesses = [];
    for (let i = 0; i < 5; i += 1) guesses.push((await verify(a, wrong4(a.reg.body.otpCode), a.reg.body.otpToken)).status);
    const locked = await verify(a, a.reg.body.otpCode, a.reg.body.otpToken);
    const resend = await call(baseUrl, 'POST', '/auth/otp/resend', { body: { countryCode: '+91', mobileNumber: a.mobileNumber } });
    const ok = await verify(a, resend.body?.otpCode, resend.body?.otpToken);
    const flags = (await db(`select "mobileVerified", "emailVerified" from "Users" where id=$1`, [a.userId])).rows[0];
    out.push(row('AC1-registration-code-lock-and-email-verified', guesses.every((g) => g === 400) && locked.status === 429
      && locked.body?.code === 'OTP_TOO_MANY_ATTEMPTS' && ok.status === 201 && flags.mobileVerified && flags.emailVerified,
    `guesses=${guesses} locked=${locked.status}/${locked.body?.code} fresh=${ok.status} flags=${JSON.stringify(flags)}`));

    // AC2 at most five registration codes per member per hour (registration counts as one).
    const b = await register();
    const resends = [];
    for (let i = 0; i < 5; i += 1) {
      resends.push((await call(baseUrl, 'POST', '/auth/otp/resend', { body: { countryCode: '+91', mobileNumber: b.mobileNumber } })).body?.code ?? 'ok');
    }
    out.push(row('AC2-resend-limit', resends.slice(0, 4).every((r) => r === 'ok') && resends[4] === 'OTP_RESEND_LIMIT', `resends=${resends}`));

    // AC3 mobile sign-in is off by default and says so.
    await db(`update "AppSettings" set value='false'::jsonb where key=$1`, [FLAG]);
    const offStatus = await call(baseUrl, 'GET', '/auth/login/otp/status');
    const offReq = await call(baseUrl, 'POST', '/auth/login/otp/request', { body: { countryCode: '+91', mobileNumber: a.mobileNumber } });
    out.push(row('AC3-off-by-default', offStatus.body?.enabled === false && offReq.status === 404 && offReq.body?.code === 'OTP_LOGIN_DISABLED',
      `status=${JSON.stringify(offStatus.body)} request=${offReq.status}/${offReq.body?.code}`));

    // AC4 switched on: a known number gets a code; an unknown number gets the same message and no code; sign-in works once.
    await db(`update "AppSettings" set value='true'::jsonb where key=$1`, [FLAG]);
    const onStatus = await call(baseUrl, 'GET', '/auth/login/otp/status');
    const known = await call(baseUrl, 'POST', '/auth/login/otp/request', { body: { countryCode: '+91', mobileNumber: a.mobileNumber } });
    const unknown = await call(baseUrl, 'POST', '/auth/login/otp/request', { body: { countryCode: '+91', mobileNumber: '5000000001' } });
    const unknownVerify = await call(baseUrl, 'POST', '/auth/login/otp/verify', { body: { countryCode: '+91', mobileNumber: '5000000001', code: '123456' } });
    const badCode = known.body?.code === '000000' ? '111111' : '000000';
    const wrong = await call(baseUrl, 'POST', '/auth/login/otp/verify', { body: { countryCode: '+91', mobileNumber: a.mobileNumber, code: badCode } });
    const right = await call(baseUrl, 'POST', '/auth/login/otp/verify', { body: { countryCode: '+91', mobileNumber: a.mobileNumber, code: known.body?.code } });
    const reuse = await call(baseUrl, 'POST', '/auth/login/otp/verify', { body: { countryCode: '+91', mobileNumber: a.mobileNumber, code: known.body?.code } });
    const stored = (await db(`select count(*)::int n from "LoginCodes" where "codeHash" like $1`, [`%${known.body?.code}%`])).rows[0].n;
    out.push(row('AC4-mobile-sign-in', onStatus.body?.enabled === true && known.status === 200 && /^\d{6}$/.test(known.body?.code ?? '')
      && unknown.status === 200 && unknown.body?.message === known.body?.message && !('code' in (unknown.body ?? {}))
      && unknownVerify.body?.code === 'OTP_LOGIN_INVALID' && wrong.body?.code === 'OTP_LOGIN_INVALID'
      && right.status === 200 && !!right.body?.tokens?.accessToken && reuse.body?.code === 'OTP_LOGIN_INVALID' && stored === 0,
    `on=${JSON.stringify(onStatus.body)} known=${known.status} unknownSame=${unknown.body?.message === known.body?.message} wrong=${wrong.body?.code} right=${right.status} reuse=${reuse.body?.code} plainStored=${stored}`));

    // AC5 five wrong tries kill the code (even the right one fails after); a fourth request in 15 minutes is refused.
    const again = await call(baseUrl, 'POST', '/auth/login/otp/request', { body: { countryCode: '+91', mobileNumber: a.mobileNumber } });
    const bad2 = again.body?.code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1) await call(baseUrl, 'POST', '/auth/login/otp/verify', { body: { countryCode: '+91', mobileNumber: a.mobileNumber, code: bad2 } });
    const dead = await call(baseUrl, 'POST', '/auth/login/otp/verify', { body: { countryCode: '+91', mobileNumber: a.mobileNumber, code: again.body?.code } });
    const third = await call(baseUrl, 'POST', '/auth/login/otp/request', { body: { countryCode: '+91', mobileNumber: a.mobileNumber } });
    const fourth = await call(baseUrl, 'POST', '/auth/login/otp/request', { body: { countryCode: '+91', mobileNumber: a.mobileNumber } });
    out.push(row('AC5-attempt-and-request-limits', dead.body?.code === 'OTP_LOGIN_INVALID' && third.status === 200 && fourth.status === 429
      && fourth.body?.code === 'CODE_REQUEST_LIMIT', `dead=${dead.body?.code} third=${third.status} fourth=${fourth.status}/${fourth.body?.code}`));

    // AC6 email verification for a signed-in member whose email is not verified.
    const token = right.body.tokens.accessToken;
    await db(`update "Users" set "emailVerified"=false where id=$1`, [a.userId]);
    const before = await call(baseUrl, 'GET', '/auth/email/verification', { token });
    const sent = await call(baseUrl, 'POST', '/auth/email/verification', { token });
    const badEmail = await call(baseUrl, 'POST', '/auth/email/verify', { token, body: { code: sent.body?.code === '000000' ? '111111' : '000000' } });
    const goodEmail = await call(baseUrl, 'POST', '/auth/email/verify', { token, body: { code: sent.body?.code } });
    const after = await call(baseUrl, 'GET', '/auth/email/verification', { token });
    const already = await call(baseUrl, 'POST', '/auth/email/verification', { token });
    const anon = await call(baseUrl, 'POST', '/auth/email/verification');
    out.push(row('AC6-email-verification', before.body?.verified === false && sent.status === 200 && /\*/.test(sent.body?.sentTo ?? '')
      && badEmail.body?.code === 'EMAIL_CODE_INVALID' && goodEmail.body?.verified === true && after.body?.verified === true
      && already.body?.code === 'EMAIL_ALREADY_VERIFIED' && anon.status === 401,
    `before=${before.body?.verified} sent=${sent.status}/${sent.body?.sentTo} bad=${badEmail.body?.code} good=${goodEmail.status} after=${after.body?.verified} again=${already.body?.code} anon=${anon.status}`));
  } finally {
    await db(`update "AppSettings" set value=$2::jsonb where key=$1`, [FLAG, JSON.stringify(flagBefore)]);
  }
  return out;
}
