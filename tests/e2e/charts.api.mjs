/**
 * Phase 3 story 2 - computed charts: the admin recompute tool. Real HTTP; it computes only and never changes a profile.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));

export const name = 'Phase 3 story 2 - Computed charts (admin recompute)';
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });
const FLAGS = ['video.calls.enabled', 'events.enabled'];
const NOTE = 'Both families value education and live in Gujarat; similar outlook on career and family.';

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

  async function member(gender, fullName) {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `4${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName, email: `video${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender, language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${reg.status} ${reg.text.slice(0, 200)}`);
    await db(`update "Users" set "accountStatus"='active', "profileReviewStatus"='approved' where id=$1`, [reg.body.userId]);
    let p = await db(`select "profileRef" from "Profiles" where "userId"=$1`, [reg.body.userId]);
    if (!p.rows[0]) p = await db(`insert into "Profiles"("userId","profileUid") values($1,$2) returning "profileRef"`, [reg.body.userId, `E${randomInt(100000000, 999999999)}${randomInt(10, 99)}`]);
    return { token, userId: reg.body.userId, ref: p.rows[0].profileRef };
  }



  const adminId = randomUUID();
  const adminEmail = `admin-chart${Date.now()}@example.test`;
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Chart Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');
  const P = '/admin/horoscope/chart-preview';
  const birth = { date: '1990-01-15', time: '10:30', timezone: 'Asia/Kolkata', latitude: 23.0225, longitude: 72.5714 };
  try {
    const noAuth = await call(baseUrl, 'POST', P, { body: birth });
    const full = await call(baseUrl, 'POST', P, { token: A, body: birth });
    out.push(row('AC1-admin-only-full-chart', noAuth.status === 401 && full.status === 200 && full.body?.confidence === 'high' && full.body?.houses?.length === 12
      && /^computed-/.test(full.body?.engineVersion) && full.body?.nakshatraPada >= 1 && full.body?.ascendant && ['yes', 'no'].includes(full.body?.manglik) && full.body?.manglikReason,
    `noAuth=${noAuth.status} full=${full.status} ${full.body?.rashi}/${full.body?.nakshatra}/${full.body?.nakshatraPada} asc=${full.body?.ascendant} manglik=${full.body?.manglik}`));

    const noTime = await call(baseUrl, 'POST', P, { token: A, body: { ...birth, time: undefined } });
    out.push(row('AC2-no-birth-time-is-honest', noTime.body?.confidence === 'low' && noTime.body?.ascendant === null && noTime.body?.houses?.length === 0 && noTime.body?.manglik === 'unknown',
      `confidence=${noTime.body?.confidence} asc=${noTime.body?.ascendant} manglik=${noTime.body?.manglik}`));

    const wide = await call(baseUrl, 'POST', P, { token: A, body: { ...birth, manglikRules: 'lagnaMoonVenus' } });
    const badZone = await call(baseUrl, 'POST', P, { token: A, body: { ...birth, timezone: 'Mars/Olympus' } });
    const badDate = await call(baseUrl, 'POST', P, { token: A, body: { ...birth, date: '1990-02-31' } });
    const badLat = await call(baseUrl, 'POST', P, { token: A, body: { ...birth, latitude: 123 } });
    out.push(row('AC3-rules-and-validation', wide.status === 200 && /Rule set: lagnaMoonVenus/.test(wide.body?.doshas?.[0]?.note ?? '') && badZone.body?.code === 'CHART_TIMEZONE_INVALID'
      && badDate.body?.code === 'CHART_DATE_INVALID' && badLat.status === 400,
    `wide=${wide.status} zone=${badZone.body?.code} date=${badDate.body?.code} lat=${badLat.status}`));

    const sameRashi = await call(baseUrl, 'POST', P, { token: A, body: { ...birth, timezone: 'UTC' } });
    out.push(row('AC4-timezone-changes-the-chart', sameRashi.status === 200 && full.body?.moonLongitude !== sameRashi.body?.moonLongitude,
      `ist=${full.body?.moonLongitude} utc=${sameRashi.body?.moonLongitude}`));
  } finally {
    await db(`delete from "AdminAuditLog" where "adminId"=$1`, [adminId]);
    await db(`delete from "Users" where id=$1`, [adminId]);
  }
  return out;
}
