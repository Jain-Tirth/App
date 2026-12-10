/**
 * Phase 4 story 3: the phone app has its own session. clientType "native" on sign-in gives tokens marked native and a
 * separate refresh session; the website and the phone stay signed in side by side, each refresh token only works for its
 * own client, signing out of one leaves the other, and "sign out everywhere" ends both.
 */
import { randomInt } from 'node:crypto';

export const name = 'Phase 4 story 3 - native sessions (client type)';
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence: String(evidence).slice(0, 600) });

async function call(baseUrl, method, p, { token, body } = {}) {
  const r = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* raw */ }
  return { status: r.status, body: json };
}
const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
const tokensOf = (r) => r.body?.tokens ?? r.body;

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const s = String(Date.now()).slice(-7) + randomInt(10, 99);
  const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
  const email = `ns${s}@example.test`;
  const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
  const reg = await call(baseUrl, 'POST', '/auth/register', {
    body: { fullName: 'Native Session', email, password: 'Secret123', countryCode: '+91', mobileNumber, profileCreatedBy: 'myself', gender: 'male', language: 'en', consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })) },
  });
  const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
  const userId = reg.body.userId;
  const login = (clientType) => call(baseUrl, 'POST', '/auth/login', { body: { email, password: 'Secret123', ...(clientType ? { clientType } : {}) } });

  // AC1 website and phone sign in separately; the phone's tokens carry client=native, the website's do not.
  const web = tokensOf(await login());
  const native = tokensOf(await login('native'));
  const webClaims = claims(web.accessToken); const nativeClaims = claims(native.accessToken);
  const bad = await login('desktop');
  out.push(row('AC1-native-login-marked-and-validated', webClaims.client === undefined && nativeClaims.client === 'native' && claims(native.refreshToken).client === 'native' && bad.status === 400,
    `web client ${webClaims.client}, native client ${nativeClaims.client}, unknown client type ${bad.status}`));

  // AC2 both stay signed in: each refresh token works (and rotates) for its own client.
  const webRefresh = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: web.refreshToken } });
  const nativeRefresh = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: native.refreshToken } });
  const web2 = tokensOf(webRefresh); const native2 = tokensOf(nativeRefresh);
  const nativeOld = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: native.refreshToken } });
  out.push(row('AC2-both-refresh-independently-and-rotate',
    [200, 201].includes(webRefresh.status) && [200, 201].includes(nativeRefresh.status) && claims(native2.refreshToken).client === 'native' && claims(web2.refreshToken).client === undefined && nativeOld.status === 401,
    `web ${webRefresh.status}, native ${nativeRefresh.status}, replay of the old native token ${nativeOld.status}`));

  // AC3 the rows are separate: one per client.
  const rows = {
    web: (await db(`select count(*)::int n from "UserSessions" where "userId"=$1`, [userId])).rows[0].n,
    native: (await db(`select count(*)::int n from "NativeSessions" where "userId"=$1`, [userId])).rows[0].n,
  };
  out.push(row('AC3-one-session-row-per-client', rows.web === 1 && rows.native === 1, `UserSessions ${rows.web}, NativeSessions ${rows.native}`));

  // AC4 signing out of the website leaves the phone signed in, and the other way round.
  await call(baseUrl, 'POST', '/auth/logout', { token: web2.accessToken });
  const nativeAfterWebLogout = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: native2.refreshToken } });
  const native3 = tokensOf(nativeAfterWebLogout);
  const webAfter = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: web2.refreshToken } });
  const web3 = tokensOf(await login());
  await call(baseUrl, 'POST', '/auth/logout', { token: native3?.accessToken });
  const nativeAfterOwnLogout = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: native3?.refreshToken } });
  const webStill = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: web3.refreshToken } });
  out.push(row('AC4-logout-leaves-the-other-client-signed-in',
    [200, 201].includes(nativeAfterWebLogout.status) && webAfter.status === 401 && nativeAfterOwnLogout.status === 401 && [200, 201].includes(webStill.status),
    `native after web logout ${nativeAfterWebLogout.status}, web after own logout ${webAfter.status}, native after own logout ${nativeAfterOwnLogout.status}, web after native logout ${webStill.status}`));

  // AC5 "sign out everywhere" ends both clients.
  const w = tokensOf(await login()); const n = tokensOf(await login('native'));
  const all = await call(baseUrl, 'POST', '/account/logout-all', { token: w.accessToken });
  const wr = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: w.refreshToken } });
  const nr = await call(baseUrl, 'POST', '/auth/refresh', { body: { refreshToken: n.refreshToken } });
  const rowsAfter = (await db(`select (select count(*)::int from "NativeSessions" where "userId"=$1) native, (select count(*)::int from "UserSessions" where "userId"=$1) web`, [userId])).rows[0];
  out.push(row('AC5-logout-all-ends-both', [200, 201, 204].includes(all.status) && wr.status === 401 && nr.status === 401 && rowsAfter.native === 0 && rowsAfter.web === 0,
    `logout-all ${all.status}, web refresh ${wr.status}, native refresh ${nr.status}, rows left ${JSON.stringify(rowsAfter)}`));

  void ver;
  return out;
}
