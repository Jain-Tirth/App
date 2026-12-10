/**
 * Phase 4 story 3: native app installs. POST /devices registers (or updates) one install for the caller, DELETE /devices/:id
 * revokes it. An install moves to whoever registers it last, a push token is held by one install only, a member keeps at
 * most 10 active installs, and nobody can revoke someone else's.
 */
import { randomInt, randomUUID } from 'node:crypto';

export const name = 'Phase 4 story 3 - native device registration';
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

async function registerMember(baseUrl, database) {
  const s = String(Date.now()).slice(-7) + randomInt(10, 99);
  const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
  const { rows: docs } = await database.query('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
  const reg = await call(baseUrl, 'POST', '/auth/register', {
    body: {
      fullName: 'Device Caller', email: `dv${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender: 'male', language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    },
  });
  const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
  const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
  if (!token) throw new Error('no member token');
  return { token, userId: reg.body.userId };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const A = await registerMember(baseUrl, database);
  const B = await registerMember(baseUrl, database);
  const dev = () => `dev-${randomUUID()}`;
  const rowOf = async (deviceId) => (await db(`select "userId","pushToken","platform","revokedAt" from "NativeDevices" where "deviceId"=$1`, [deviceId])).rows[0];

  // AC1 sign-in is required; the body is validated.
  const anon = await call(baseUrl, 'POST', '/devices', { body: { deviceId: dev(), platform: 'ios' } });
  const badPlatform = await call(baseUrl, 'POST', '/devices', { token: A.token, body: { deviceId: dev(), platform: 'windows' } });
  const shortId = await call(baseUrl, 'POST', '/devices', { token: A.token, body: { deviceId: 'abc', platform: 'ios' } });
  const extra = await call(baseUrl, 'POST', '/devices', { token: A.token, body: { deviceId: dev(), platform: 'ios', userId: B.userId } });
  out.push(row('AC1-auth-and-validation', anon.status === 401 && badPlatform.status === 400 && shortId.status === 400 && extra.status === 400,
    `anonymous ${anon.status}, platform windows ${badPlatform.status}, short id ${shortId.status}, extra field ${extra.status}`));

  // AC2 registering stores the install for the caller; registering again updates it (no duplicate row).
  const d1 = dev();
  const first = await call(baseUrl, 'POST', '/devices', { token: A.token, body: { deviceId: d1, platform: 'android', pushToken: 'fcm-token-aaaaaaaa', appVersion: '1.0.0' } });
  const second = await call(baseUrl, 'POST', '/devices', { token: A.token, body: { deviceId: d1, platform: 'android', pushToken: 'fcm-token-bbbbbbbb', appVersion: '1.0.1' } });
  const count = (await db(`select count(*)::int n from "NativeDevices" where "deviceId"=$1`, [d1])).rows[0].n;
  const r1 = await rowOf(d1);
  out.push(row('AC2-register-then-update', first.status === 201 && second.status === 201 && first.body?.id === second.body?.id && count === 1 && r1.userId === A.userId && r1.pushToken === 'fcm-token-bbbbbbbb',
    `first ${first.status}, second ${second.status}, same id ${first.body?.id === second.body?.id}, rows ${count}, token ${r1?.pushToken}`));

  // AC3 a phone handed to another member moves to them; a push token is held by one install only.
  const moved = await call(baseUrl, 'POST', '/devices', { token: B.token, body: { deviceId: d1, platform: 'android', pushToken: 'fcm-token-bbbbbbbb' } });
  const d2 = dev();
  await call(baseUrl, 'POST', '/devices', { token: B.token, body: { deviceId: d2, platform: 'ios', pushToken: 'fcm-token-bbbbbbbb' } });
  const r1b = await rowOf(d1); const r2 = await rowOf(d2);
  out.push(row('AC3-moves-to-new-owner-and-token-unique', moved.status === 201 && r1b.userId === B.userId && r1b.pushToken === null && r2.pushToken === 'fcm-token-bbbbbbbb',
    `moved ${moved.status}, owner now B ${r1b.userId === B.userId}, old install token ${r1b.pushToken}, new install token ${r2.pushToken}`));

  // AC4 nobody can revoke another member's install; the owner can, and the token is forgotten.
  const stranger = await call(baseUrl, 'DELETE', `/devices/${d2}`, { token: A.token });
  const stillThere = await rowOf(d2);
  const mine = await call(baseUrl, 'DELETE', `/devices/${d2}`, { token: B.token });
  const gone = await rowOf(d2);
  const again = await call(baseUrl, 'DELETE', `/devices/${d2}`, { token: B.token });
  out.push(row('AC4-revoke-own-only', stranger.status === 204 && stillThere.revokedAt === null && mine.status === 204 && gone.revokedAt !== null && gone.pushToken === null && again.status === 204,
    `stranger ${stranger.status} (still active ${stillThere.revokedAt === null}), owner ${mine.status} (revoked ${gone.revokedAt !== null}, token ${gone.pushToken}), again ${again.status}`));

  // AC5 at most 10 active installs per member: the 11th revokes the least recently seen.
  const C = await registerMember(baseUrl, database);
  const ids = Array.from({ length: 11 }, dev);
  for (const id of ids) await call(baseUrl, 'POST', '/devices', { token: C.token, body: { deviceId: id, platform: 'ios' } });
  const active = (await db(`select "deviceId" from "NativeDevices" where "userId"=$1 and "revokedAt" is null`, [C.userId])).rows.map((r) => r.deviceId);
  out.push(row('AC5-at-most-10-active', active.length === 10 && !active.includes(ids[0]) && active.includes(ids[10]), `active ${active.length}, oldest kept ${active.includes(ids[0])}, newest kept ${active.includes(ids[10])}`));

  await db(`delete from "NativeDevices" where "userId" = any($1)`, [[A.userId, B.userId, C.userId]]);
  return out;
}
