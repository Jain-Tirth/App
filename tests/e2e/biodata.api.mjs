/**
 * Phase 2 story 8 - biodata PDF against a real API and PostgreSQL: availability only after approval,
 * stored template choice, Prime-only templates, contact hidden by default, signed expiring share links,
 * audit rows, rate limit and no-store headers.
 */
import { createRequire } from 'node:module';
import { randomInt } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'Phase 2 story 8 - biodata PDF';
const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });

async function call(baseUrl, method, p, { token, body, binary = false } = {}) {
  const r = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null;
  if (!binary || r.headers.get('content-type')?.includes('json')) {
    try { json = JSON.parse(buf.toString('utf8')); } catch { /* not json */ }
  }
  return { status: r.status, headers: r.headers, body: json, buf };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const billingBefore = (await db(`select value from "AppSettings" where key='billing.enabled'`)).rows[0]?.value ?? false;
  const isPdf = (r) => r.status === 200 && r.headers.get('content-type') === 'application/pdf' && r.buf.subarray(0, 5).toString() === '%PDF-';

  async function member(approved) {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: 'Bio Person', email: `bio${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender: 'male', language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${JSON.stringify(reg.body).slice(0, 200)}`);
    const userId = reg.body.userId;
    await db(`update "Users" set "accountStatus"='active', "profileReviewStatus"=$2 where id=$1`, [userId, approved ? 'approved' : 'draft']);
    let p = await db(`select id, "profileRef" from "Profiles" where "userId"=$1`, [userId]);
    if (!p.rows[0]) p = await db(`insert into "Profiles"("userId","profileUid") values($1,$2) returning id, "profileRef"`, [userId, `R${randomInt(100000000, 999999999)}${randomInt(10, 99)}`]);
    const profileId = p.rows[0].id;
    await db(`insert into "ProfilePersonal"("profileId","dateOfBirth","heightCm","maritalStatus","spokenLanguages","eatingHabits") values($1,'1994-05-02',172,'neverMarried',ARRAY['Gujarati','Hindi'],'vegetarian') on conflict ("profileId") do nothing`, [profileId]);
    await db(`insert into "ProfileReligious"("profileId",religion,caste) values($1,'Hindu','Dhobi') on conflict ("profileId") do nothing`, [profileId]);
    await db(`insert into "ProfileLocations"("profileId",country,state,city) values($1,'India','Gujarat','Vadodara') on conflict ("profileId") do nothing`, [profileId]);
    await db(`insert into "ProfileProfessional"("profileId",education,occupation) values($1,'B.E.','Engineer') on conflict ("profileId") do nothing`, [profileId]);
    await db(`insert into "ProfileFamilyBio"("profileId","aboutMyself") values($1,'I enjoy music. મને સંગીત ગમે છે.') on conflict ("profileId") do nothing`, [profileId]);
    return { token, userId, profileRef: p.rows[0].profileRef };
  }
  const adminId = (await import('node:crypto')).randomUUID();
  const adminEmail = `admin-bio${Date.now()}@example.test`;
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Bio Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');

  try {
    await db(`insert into "AppSettings"(key,value) values('billing.enabled','false'::jsonb) on conflict (key) do update set value='false'::jsonb`);
    const draft = await member(false);
    const M = await member(true);

    // AC1 only approved profiles have a biodata.
    const early = await call(baseUrl, 'GET', '/biodata/me/pdf', { token: draft.token, binary: true });
    const earlyShare = await call(baseUrl, 'POST', '/biodata/share', { token: draft.token, body: {} });
    const anon = await call(baseUrl, 'GET', '/biodata/me/pdf', { binary: true });
    out.push(row('AC1-unavailable-before-approval', early.status === 403 && early.body?.code === 'BIODATA_NOT_AVAILABLE' && earlyShare.status === 403 && anon.status === 401, `draft download ${early.status} ${early.body?.code}, share ${earlyShare.status}, anonymous ${anon.status}`));

    // AC2 an approved member gets a PDF; preview and download are the same document; private caching only.
    const preview = await call(baseUrl, 'GET', '/biodata/me/pdf', { token: M.token, binary: true });
    const download = await call(baseUrl, 'GET', '/biodata/me/pdf?download=true', { token: M.token, binary: true });
    out.push(row('AC2-pdf-preview-and-download-same-document',
      isPdf(preview) && isPdf(download) && preview.headers.get('content-disposition').startsWith('inline') && download.headers.get('content-disposition').startsWith('attachment')
      && download.headers.get('content-disposition').includes(`biodata-${M.profileRef}.pdf`) && preview.headers.get('cache-control') === 'private, no-store'
      && Math.abs(preview.buf.length - download.buf.length) < 300,
      `preview ${preview.buf.length} bytes (${preview.headers.get('content-disposition')}), download ${download.buf.length} bytes, cache ${preview.headers.get('cache-control')}`));

    // AC3 choices are stored and validated.
    const defaults = await call(baseUrl, 'GET', '/biodata/preferences', { token: M.token });
    const badTemplate = await call(baseUrl, 'PUT', '/biodata/preferences', { token: M.token, body: { template: 'fancy' } });
    const badQuery = await call(baseUrl, 'GET', '/biodata/me/pdf?language=fr', { token: M.token, binary: true });
    const saved = await call(baseUrl, 'PUT', '/biodata/preferences', { token: M.token, body: { language: 'gu', template: 'minimal' } });
    const reread = await call(baseUrl, 'GET', '/biodata/preferences', { token: M.token });
    const gujarati = await call(baseUrl, 'GET', '/biodata/me/pdf', { token: M.token, binary: true });
    out.push(row('AC3-preferences-stored-and-validated',
      JSON.stringify(defaults.body) === JSON.stringify({ template: 'classic', language: 'en', includeContact: false }) && badTemplate.status === 400 && badQuery.status === 400
      && saved.status === 200 && reread.body.language === 'gu' && reread.body.template === 'minimal' && isPdf(gujarati),
      `defaults ${JSON.stringify(defaults.body)}, bad template ${badTemplate.status}, bad language ${badQuery.status}, put ${saved.status} ${JSON.stringify(saved.body)}, reread ${JSON.stringify(reread.body)}`));

    // AC4 contact stays out unless the member turns it on (the stored default is off; a request can opt in).
    await call(baseUrl, 'PUT', '/biodata/preferences', { token: M.token, body: { language: 'en', template: 'classic' } });
    const without = await call(baseUrl, 'GET', '/biodata/me/pdf', { token: M.token, binary: true });
    const withContact = await call(baseUrl, 'GET', '/biodata/me/pdf?includeContact=true', { token: M.token, binary: true });
    const contactAudit = (await db(`select "includeContact" from "BiodataGenerations" where "userId"=$1 and channel='download' order by "createdAt" desc limit 2`, [M.userId])).rows.map((r) => r.includeContact);
    out.push(row('AC4-contact-off-by-default', isPdf(without) && isPdf(withContact) && withContact.buf.length > without.buf.length && contactAudit[0] === true && contactAudit[1] === false,
      `without ${without.buf.length} bytes, with ${withContact.buf.length} bytes, audited ${JSON.stringify(contactAudit)}`));

    // AC5 non-classic templates are a Prime capability once billing is on; classic is always free.
    await db(`update "AppSettings" set value='true'::jsonb where key='billing.enabled'`);
    const classicFree = await call(baseUrl, 'GET', '/biodata/me/pdf?template=classic', { token: M.token, binary: true });
    const modernBlocked = await call(baseUrl, 'GET', '/biodata/me/pdf?template=modern', { token: M.token, binary: true });
    const savePaid = await call(baseUrl, 'PUT', '/biodata/preferences', { token: M.token, body: { template: 'modern' } });
    await db(`update "AppSettings" set value='false'::jsonb where key='billing.enabled'`);
    const modernLaunch = await call(baseUrl, 'GET', '/biodata/me/pdf?template=modern', { token: M.token, binary: true });
    out.push(row('AC5-templates-gated-by-entitlement', isPdf(classicFree) && modernBlocked.status === 403 && modernBlocked.body?.code === 'ENTITLEMENT_REQUIRED' && savePaid.status === 403 && isPdf(modernLaunch),
      `classic ${classicFree.status}, modern with billing on ${modernBlocked.status} ${modernBlocked.body?.code}, saving it ${savePaid.status}, modern in launch mode ${modernLaunch.status}`));

    // AC6 share links: signed, no login, tamper-proof, and dead once the profile stops being approved.
    const link = await call(baseUrl, 'POST', '/biodata/share', { token: M.token, body: { language: 'hi' } });
    const token = link.body?.token;
    const opened = await call(baseUrl, 'GET', `/biodata/shared/${token}`, { binary: true });
    const [bodyPart, mac] = (token ?? 'x.y').split('.');
    const tampered = await call(baseUrl, 'GET', `/biodata/shared/${bodyPart}.${mac.slice(0, -2)}AA`, { binary: true });
    const guessed = await call(baseUrl, 'GET', '/biodata/shared/not-a-token', { binary: true });
    const days = (new Date(link.body?.expiresAt) - Date.now()) / 86400000;
    await db(`update "Users" set "profileReviewStatus"='submitted' where id=$1`, [M.userId]);
    const afterUnapprove = await call(baseUrl, 'GET', `/biodata/shared/${token}`, { binary: true });
    await db(`update "Users" set "profileReviewStatus"='approved' where id=$1`, [M.userId]);
    out.push(row('AC6-share-link-signed-expiring-revocable-by-state',
      link.status === 201 && isPdf(opened) && opened.headers.get('cache-control') === 'private, no-store' && days > 6.9 && days <= 7.01
      && tampered.status === 404 && tampered.body?.code === 'BIODATA_LINK_INVALID' && guessed.status === 404 && afterUnapprove.status === 404 && afterUnapprove.body?.code === 'BIODATA_LINK_INVALID',
      `create ${link.status}, open ${opened.status}, expires in ${days.toFixed(2)} days, tampered ${tampered.status}, garbage ${guessed.status}, after unapproval ${afterUnapprove.status}`));

    // AC7 every generation is audited with timing; admin sees volume, failure rate and p95.
    const rows = (await db(`select channel, status, "durationMs" from "BiodataGenerations" where "userId"=$1`, [M.userId])).rows;
    const stats = await call(baseUrl, 'GET', '/admin/biodata/stats?days=7', { token: A });
    const statsMember = await call(baseUrl, 'GET', '/admin/biodata/stats', { token: M.token });
    out.push(row('AC7-audited-with-admin-stats', rows.length >= 6 && rows.some((r) => r.channel === 'share') && rows.every((r) => r.status === 'ok') && stats.status === 200 && stats.body.total >= 5 && stats.body.p95Ms >= 0 && stats.body.failureRate === 0 && statsMember.status >= 401,
      `audit rows ${rows.length}, stats ${JSON.stringify(stats.body)}, member on admin stats ${statsMember.status}`));

    // AC8 generation is rate limited per member.
    const L = await member(true);
    for (let i = 0; i < 30; i++) await db(`insert into "BiodataGenerations"("userId",channel,template,language,"includeContact",status,"durationMs") values($1,'download','classic','en',false,'ok',50)`, [L.userId]);
    const limited = await call(baseUrl, 'GET', '/biodata/me/pdf', { token: L.token, binary: true });
    out.push(row('AC8-rate-limited', limited.status === 429 && limited.body?.code === 'RATE_LIMITED' && limited.headers.get('retry-after') === '3600', `status ${limited.status} ${limited.body?.code}, retry-after ${limited.headers.get('retry-after')}`));
  } finally {
    await db(`update "AppSettings" set value=$1::jsonb where key='billing.enabled'`, [JSON.stringify(billingBefore)]);
  }
  return out;
}
