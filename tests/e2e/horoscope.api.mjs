/**
 * Phase 3 story 1 - horoscope capture and viewing. Real HTTP + PostgreSQL.
 * Billing is switched on for the locked/open checks and restored afterwards.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));

export const name = 'Phase 3 story 1 - horoscope capture';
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
  return { status: r.status, body: json, text };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);

  async function member(gender, label) {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: `${label} Person`, email: `horo${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender, language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${reg.text.slice(0, 200)}`);
    const userId = reg.body.userId;
    await db(`update "Users" set "profileReviewStatus"='approved',"accountStatus"='active' where id=$1`, [userId]);
    let p = await db(`select id, "profileRef" from "Profiles" where "userId"=$1`, [userId]);
    if (!p.rows[0]) p = await db(`insert into "Profiles"("userId","profileUid") values($1,$2) returning id, "profileRef"`, [userId, `H${randomInt(100000000, 999999999)}${randomInt(10, 99)}`]);
    const pid = p.rows[0].id;
    await db(`insert into "ProfilePersonal"("profileId","dateOfBirth","heightCm") values($1,'1995-05-05',165) on conflict ("profileId") do update set "dateOfBirth"='1995-05-05'`, [pid]);
    for (const t of ['ProfileReligious', 'ProfileLocations', 'ProfileProfessional', 'ProfileFamilyBio']) {
      await db(`insert into "${t}"("profileId") values($1) on conflict ("profileId") do nothing`, [pid]);
    }
    return { token, userId, profileRef: p.rows[0].profileRef, profileId: pid };
  }

  const flagBefore = (await db(`select value from "AppSettings" where key='horoscope.gunaMilan.enabled'`)).rows[0]?.value ?? false;
  const setFlag = (on) => db(`insert into "AppSettings"(key,value) values('horoscope.gunaMilan.enabled',$1::jsonb) on conflict (key) do update set value=$1::jsonb`, [JSON.stringify(on)]);
  const billingBefore = (await db(`select value from "AppSettings" where key='billing.enabled'`)).rows[0]?.value ?? false;
  const setBilling = (on) => db(`insert into "AppSettings"(key,value) values('billing.enabled',$1::jsonb) on conflict (key) do update set value=$1::jsonb`, [JSON.stringify(on)]);

  const F = await member('female', 'Horo Bride');
  const M = await member('male', 'Horo Groom');
  const full = { birthCountry: 'India', birthState: 'Gujarat', birthCity: 'Ahmedabad', birthTime: '06:45', birthTimeAccuracy: 'exact',
    rashi: 'vrishabha', nakshatra: 'krittika', chartStyle: 'southIndian', matchMust: true, visibility: 'premium' };

  try {
    // AC1 empty section first, birth date from the verified date of birth.
    const empty = await call(baseUrl, 'GET', '/profiles/me/horoscope', { token: F.token });
    out.push(row('AC1-empty-section-with-verified-birth-date', empty.status === 200 && empty.body.birthDate === '1995-05-05' && empty.body.rashi === null
      && empty.body.chartStyle === 'northIndian' && empty.body.visibility === 'premium' && empty.body.matchMust === false && empty.body.janampatri === null,
    `${empty.status} ${empty.text.slice(0, 240)}`));

    // AC2 save and read back; source becomes manual; the stored row holds codes.
    const saved = await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: full });
    const stored = (await db(`select rashi, nakshatra, source, to_char("birthTime",'HH24:MI') t from "ProfileHoroscope" where "profileId"=$1`, [F.profileId])).rows[0];
    out.push(row('AC2-save-and-read-back', saved.status === 200 && saved.body.rashi === 'vrishabha' && saved.body.nakshatra === 'krittika'
      && saved.body.birthTime === '06:45' && saved.body.birthCity === 'Ahmedabad' && saved.body.source === 'manual' && saved.body.chartStyle === 'southIndian'
      && stored?.rashi === 'vrishabha' && stored?.source === 'manual' && stored?.t === '06:45',
    `${saved.status} source=${saved.body?.source} stored=${JSON.stringify(stored)}`));

    // AC3 validation: star outside the sign, unknown time with a time, time without accuracy-known, bad time, unknown code, contact details, birthDate not accepted.
    const cases = [
      ['star-not-in-sign', { ...full, rashi: 'mithuna', nakshatra: 'krittika' }, 'HOROSCOPE_STAR_SIGN_MISMATCH'],
      ['unknown-time-with-time', { ...full, birthTimeAccuracy: 'unknown' }, 'HOROSCOPE_TIME_UNKNOWN'],
      ['approximate-without-time', { ...full, birthTime: undefined, birthTimeAccuracy: 'approximate' }, 'HOROSCOPE_TIME_REQUIRED'],
      ['bad-time-format', { ...full, birthTime: '25:10' }, 'VALIDATION_ERROR'],
      ['unknown-rashi-code', { ...full, rashi: 'aries' }, 'VALIDATION_ERROR'],
      ['phone-in-city', { ...full, birthCity: 'Call 9876543210' }, 'HOROSCOPE_CONTACT_DETAILS'],
      ['birthDate-not-accepted', { ...full, birthDate: '2001-01-01' }, 'VALIDATION_ERROR'],
    ];
    const results = [];
    for (const [label, body, code] of cases) {
      const r = await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body });
      results.push([label, r.status === 400 && r.body?.code === code, `${r.status} ${r.body?.code}`]);
    }
    const after = (await db(`select rashi, nakshatra, "birthCity" from "ProfileHoroscope" where "profileId"=$1`, [F.profileId])).rows[0];
    out.push(row('AC3-validation-refuses-and-keeps-saved-values', results.every(([, ok]) => ok) && after?.rashi === 'vrishabha' && after?.birthCity === 'Ahmedabad',
      results.map(([l, , e]) => `${l}: ${e}`).join('; ')));

    // AC4 unknown time clears the time; clearing rashi and nakshatra clears the source.
    const unknown = await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: { ...full, birthTime: undefined, birthTimeAccuracy: 'unknown' } });
    const cleared = await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: M.token, body: { birthCountry: 'India' } });
    out.push(row('AC4-unknown-time-and-cleared-codes', unknown.status === 200 && unknown.body.birthTime === null && unknown.body.birthTimeAccuracy === 'unknown'
      && cleared.status === 200 && cleared.body.source === null && cleared.body.rashi === null,
    `unknown=${unknown.status} time=${unknown.body?.birthTime} acc=${unknown.body?.birthTimeAccuracy}; cleared source=${cleared.body?.source}`));
    await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: full });

    // AC5 billing off (launch mode): every capability is open, so the viewer sees the details.
    await setBilling(false);
    const openView = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope`, { token: M.token });
    out.push(row('AC5-launch-mode-viewer-sees-details', openView.status === 200 && openView.body.available === true && openView.body.locked === false
      && openView.body.rashi === 'vrishabha' && openView.body.birthTime === '06:45' && !('visibility' in openView.body) && !('source' in openView.body),
    `${openView.status} ${openView.text.slice(0, 200)}`));

    // AC6 billing on: a free viewer gets only "available" + matchMust until the owner makes it public.
    await setBilling(true);
    const locked = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope`, { token: M.token });
    await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: { ...full, visibility: 'public' } });
    const pub = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope`, { token: M.token });
    out.push(row('AC6-premium-by-default-public-on-consent', locked.status === 200 && JSON.stringify(locked.body) === JSON.stringify({ available: true, locked: true, matchMust: true })
      && pub.status === 200 && pub.body.locked === false && pub.body.nakshatra === 'krittika',
    `locked=${locked.text}; public locked=${pub.body?.locked}`));

    // AC7 a member with nothing entered shows "not available"; a blocked or unknown profile is 404.
    const none = await call(baseUrl, 'GET', `/profiles/${M.profileRef}/horoscope`, { token: F.token });
    await db(`insert into "MemberBlocks"("blockerId","blockedId") values($1,$2) on conflict do nothing`, [M.userId, F.userId]);
    const blocked = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope`, { token: M.token });
    await db(`delete from "MemberBlocks" where "blockerId"=$1 and "blockedId"=$2`, [M.userId, F.userId]);
    out.push(row('AC7-nothing-entered-and-hidden-profiles', none.status === 200 && none.body.available === false && blocked.status === 404,
      `none=${none.status} ${none.text}; blocked=${blocked.status} ${blocked.body?.code}`));

    // AC8 without a token: 401.
    const anon = await call(baseUrl, 'GET', '/profiles/me/horoscope');
    out.push(row('AC8-requires-sign-in', anon.status === 401, `${anon.status}`));
    // AC8b birth place for computed charts: coordinates and time zone are stored for the owner, validated, and never shown to another member.
    const place = { ...full, visibility: 'public', birthLatitude: 23.0225, birthLongitude: 72.5714, birthTimezone: 'Asia/Kolkata' };
    const placeSaved = await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: place });
    const placeStored = (await db(`select "birthLatitude"::float8 lat, "birthLongitude"::float8 lon, "birthTimezone" tz from "ProfileHoroscope" where "profileId"=$1`, [F.profileId])).rows[0];
    const placeView = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope`, { token: M.token });
    const placeCases = [
      ['latitude-without-longitude', { ...full, birthLatitude: 23.0225 }, 'HOROSCOPE_PLACE_INCOMPLETE'],
      ['longitude-without-latitude', { ...full, birthLongitude: 72.5714 }, 'HOROSCOPE_PLACE_INCOMPLETE'],
      ['latitude-out-of-range', { ...full, birthLatitude: 91, birthLongitude: 72 }, 'VALIDATION_ERROR'],
      ['longitude-out-of-range', { ...full, birthLatitude: 23, birthLongitude: 181 }, 'VALIDATION_ERROR'],
      ['latitude-not-a-number', { ...full, birthLatitude: 'north', birthLongitude: 72 }, 'VALIDATION_ERROR'],
      ['unknown-timezone', { ...full, birthTimezone: 'Mars/Olympus' }, 'HOROSCOPE_TIMEZONE_INVALID'],
    ];
    const placeResults = [];
    for (const [label, body, code] of placeCases) {
      const r = await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body });
      placeResults.push([label, r.status === 400 && r.body?.code === code, `${r.status} ${r.body?.code}`]);
    }
    const placeKept = (await db(`select "birthLatitude"::float8 lat, "birthTimezone" tz from "ProfileHoroscope" where "profileId"=$1`, [F.profileId])).rows[0];
    const stayPublic = { ...full, visibility: 'public' }; // AC6 left this profile public; later checks rely on it
    const placeCleared = await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: stayPublic });
    out.push(row('AC8b-birth-place-private-and-validated',
      placeSaved.status === 200 && placeSaved.body.birthLatitude === 23.0225 && placeSaved.body.birthLongitude === 72.5714 && placeSaved.body.birthTimezone === 'Asia/Kolkata'
      && placeStored?.lat === 23.0225 && placeStored?.lon === 72.5714 && placeStored?.tz === 'Asia/Kolkata'
      && placeView.status === 200 && placeView.body.locked === false && !/birthLatitude|birthLongitude|birthTimezone/.test(placeView.text)
      && placeResults.every(([, ok]) => ok) && placeKept?.lat === 23.0225 && placeKept?.tz === 'Asia/Kolkata'
      && placeCleared.status === 200 && placeCleared.body.birthLatitude === null && placeCleared.body.birthTimezone === null,
    `saved ${placeSaved.status}; stored ${JSON.stringify(placeStored)}; other member sees coordinates ${/birthLatitude|birthLongitude|birthTimezone/.test(placeView.text)}; ${placeResults.map(([l, , e]) => `${l}: ${e}`).join('; ')}; kept after refusals ${JSON.stringify(placeKept)}; cleared ${placeCleared.body?.birthLatitude}`));
    await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: stayPublic });

    // AC9 janampatri upload ticket: PDF/JPEG/PNG up to 10 MB, a signed PUT under horoscope/{userId}/, tracked as pending.
    const ticket = await call(baseUrl, 'POST', '/profiles/me/horoscope/janampatri/uploads', { token: F.token, body: { contentType: 'application/pdf', sizeBytes: 2048 } });
    const pending = (await db(`select "janampatriPendingKey" k, "janampatriPendingSizeBytes" n from "ProfileHoroscope" where "profileId"=$1`, [F.profileId])).rows[0];
    const webp = await call(baseUrl, 'POST', '/profiles/me/horoscope/janampatri/uploads', { token: F.token, body: { contentType: 'image/webp', sizeBytes: 2048 } });
    const big = await call(baseUrl, 'POST', '/profiles/me/horoscope/janampatri/uploads', { token: F.token, body: { contentType: 'image/png', sizeBytes: 10 * 1024 * 1024 + 1 } });
    const notArrived = await call(baseUrl, 'POST', '/profiles/me/horoscope/janampatri/complete', { token: F.token, body: { checksum: 'a'.repeat(64) } });
    const badSum = await call(baseUrl, 'POST', '/profiles/me/horoscope/janampatri/complete', { token: F.token, body: { checksum: 'xyz' } });
    out.push(row('AC9-janampatri-upload-ticket-and-checks', ticket.status === 201 && ticket.body.method === 'PUT' && ticket.body.headers?.['Content-Type'] === 'application/pdf'
      && typeof ticket.body.uploadUrl === 'string' && new RegExp(`^horoscope/${F.userId}/[0-9a-f-]{36}$`).test(pending?.k ?? '') && pending?.n === 2048
      && webp.body?.code === 'FILE_TYPE_NOT_ALLOWED' && big.body?.code === 'FILE_TOO_LARGE'
      && notArrived.status === 400 && notArrived.body?.code === 'UPLOAD_NOT_FOUND' && badSum.status === 400,
    `ticket=${ticket.status} key=${pending?.k}; webp=${webp.body?.code} big=${big.body?.code} notArrived=${notArrived.body?.code} badSum=${badSum.status}`));

    // AC10 reading the janampatri. Bytes cannot reach the in-memory test store over HTTP, so the stored file is put on the row directly
    // (the upload itself is covered end to end in janampatri.itest.ts). Owner always; viewer when public, when entitled, never when locked.
    const noneYet = await call(baseUrl, 'GET', '/profiles/me/horoscope/janampatri', { token: F.token });
    const key = `horoscope/${F.userId}/${randomUUID()}`;
    await db(`update "ProfileHoroscope" set "janampatriKey"=$2, "janampatriContentType"='application/pdf', "janampatriUploadedAt"=now(), source='uploaded' where "profileId"=$1`, [F.profileId, key]);
    const own = await call(baseUrl, 'GET', '/profiles/me/horoscope/janampatri', { token: F.token });
    await setBilling(true);
    const publicRead = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope/janampatri`, { token: M.token });
    await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: full });
    const lockedRead = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope/janampatri`, { token: M.token });
    await setBilling(false);
    const launchRead = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope/janampatri`, { token: M.token });
    const viewed = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope`, { token: M.token });
    const ownAfterSave = await call(baseUrl, 'GET', '/profiles/me/horoscope', { token: F.token });
    const noFile = await call(baseUrl, 'GET', `/profiles/${M.profileRef}/horoscope/janampatri`, { token: F.token });
    out.push(row('AC10-janampatri-read-rules', noneYet.status === 404 && noneYet.body?.code === 'JANAMPATRI_NOT_FOUND'
      && own.status === 200 && own.body.contentType === 'application/pdf' && typeof own.body.url === 'string' && !own.text.includes(key)
      && publicRead.status === 200 && lockedRead.status === 403 && lockedRead.body?.code === 'ENTITLEMENT_REQUIRED' && launchRead.status === 200
      && viewed.body?.janampatriAvailable === true && ownAfterSave.body?.source === 'uploaded' && ownAfterSave.body?.janampatri?.contentType === 'application/pdf'
      && noFile.status === 404,
    `none=${noneYet.status} own=${own.status} public=${publicRead.status} locked=${lockedRead.status}/${lockedRead.body?.code} launch=${launchRead.status} avail=${viewed.body?.janampatriAvailable} source=${ownAfterSave.body?.source} noFile=${noFile.status}`));

    // AC11 admins open it and the opening is audited; a member token on the admin route is refused.
    const adminId = randomUUID();
    const adminEmail = `admin-horo${Date.now()}@example.test`;
    await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Horo Admin',$2,$3,$4,'admin','active')`,
      [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
    const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
    const adminRead = await call(baseUrl, 'GET', `/admin/profiles/${F.userId}/janampatri`, { token: A });
    const audit = (await db(`select count(*)::int n from "AdminAuditLog" where "adminId"=$1 and action='VIEW_JANAMPATRI' and "targetId"=$2`, [adminId, F.userId])).rows[0].n;
    const asMember = await call(baseUrl, 'GET', `/admin/profiles/${F.userId}/janampatri`, { token: M.token });
    const adminNone = await call(baseUrl, 'GET', `/admin/profiles/${M.userId}/janampatri`, { token: A });
    out.push(row('AC11-admin-read-is-audited', adminRead.status === 200 && adminRead.body.contentType === 'application/pdf' && audit === 1
      && asMember.status === 403 && adminNone.status === 404,
    `admin=${adminRead.status} audit=${audit} member=${asMember.status} none=${adminNone.status}`));

    // AC12 the member removes it: the row is cleared, the source falls back to manual, and the file is gone for viewers too.
    const del = await call(baseUrl, 'DELETE', '/profiles/me/horoscope/janampatri', { token: F.token });
    const afterDel = (await db(`select "janampatriKey" k, "janampatriPendingKey" pk, source from "ProfileHoroscope" where "profileId"=$1`, [F.profileId])).rows[0];
    const goneForViewer = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope/janampatri`, { token: M.token });
    const delAgain = await call(baseUrl, 'DELETE', '/profiles/me/horoscope/janampatri', { token: F.token });
    out.push(row('AC12-member-removes-janampatri', del.status === 204 && afterDel.k === null && afterDel.pk === null && afterDel.source === 'manual'
      && goneForViewer.status === 404 && delAgain.status === 204,
    `del=${del.status} row=${JSON.stringify(afterDel)} viewer=${goneForViewer.status} again=${delAgain.status}`));
    await db(`delete from "AdminAuditLog" where "adminId"=$1`, [adminId]);
    await db(`delete from "Users" where id=$1`, [adminId]);
    // AC13 pada: 1-4, needs a star, and that quarter must lie in the chosen sign (Krittika pada 1 is Mesha, 2-4 Vrishabha).
    const padaOk = await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: { ...full, nakshatraPada: 3 } });
    const padaWrongSign = await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: { ...full, nakshatraPada: 1 } });
    const padaNoStar = await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: { birthCountry: 'India', nakshatraPada: 2 } });
    const padaRange = await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: F.token, body: { ...full, nakshatraPada: 5 } });
    out.push(row('AC13-pada-rules', padaOk.status === 200 && padaOk.body.nakshatraPada === 3 && padaWrongSign.body?.code === 'HOROSCOPE_STAR_SIGN_MISMATCH'
      && padaNoStar.body?.code === 'HOROSCOPE_PADA_NEEDS_STAR' && padaRange.status === 400,
    `ok=${padaOk.status}/${padaOk.body?.nakshatraPada} wrongSign=${padaWrongSign.body?.code} noStar=${padaNoStar.body?.code} range=${padaRange.status}`));

    // AC14 Guna Milan: off by default; when on, missing data is named, the score is the same for both members and is cached,
    // and it is locked like the details. Hand-worked: Krittika/Vrishabha bride, Pushya/Karka groom = 24 (Good).
    // The cache key is the two charts, so a row from an earlier run would be reused with an old time: start clean.
    await db(`delete from "GunaMilanCache"`);
    await setBilling(false);
    const off = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope/match`, { token: M.token });
    await setFlag(true);
    await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: M.token, body: {} });
    const mineMissing = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope/match`, { token: M.token });
    const theirsMissing = await call(baseUrl, 'GET', `/profiles/${M.profileRef}/horoscope/match`, { token: F.token });
    await call(baseUrl, 'PUT', '/profiles/me/horoscope', { token: M.token, body: { nakshatra: 'pushya', rashi: 'karka', birthTime: '10:00', birthTimeAccuracy: 'exact' } });
    const fromGroom = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope/match`, { token: M.token });
    const fromBride = await call(baseUrl, 'GET', `/profiles/${M.profileRef}/horoscope/match`, { token: F.token });
    const k = Object.fromEntries((fromGroom.body?.result?.kootas ?? []).map((x) => [x.code, x.points]));
    const cacheRows = (await db(`select count(*)::int n from "GunaMilanCache" where result->>'total' = '24' and "computedAt" > now() - interval '1 minute'`)).rows[0].n;
    await setBilling(true);
    const lockedMatch = await call(baseUrl, 'GET', `/profiles/${F.profileRef}/horoscope/match`, { token: M.token });
    await setBilling(false);
    out.push(row('AC14-guna-milan', JSON.stringify(off.body) === '{"enabled":false}'
      && mineMissing.body?.missing === 'yours' && theirsMissing.body?.missing === 'theirs'
      && fromGroom.status === 200 && fromGroom.body.result.total === 24 && fromGroom.body.result.band.code === 'good' && fromGroom.body.result.max === 36
      && JSON.stringify(k) === JSON.stringify({ varna: 1, vashya: 1, tara: 1.5, yoni: 4, grahaMaitri: 0.5, gana: 1, bhakoot: 7, nadi: 8 })
      && fromBride.body?.result?.total === 24 && typeof fromGroom.body.disclaimer === 'string' && fromGroom.body.disclaimer.includes('traditional aid')
      && cacheRows >= 1 && JSON.stringify(lockedMatch.body) === '{"enabled":true,"available":true,"locked":true}',
    `off=${off.text} mine=${mineMissing.body?.missing} theirs=${theirsMissing.body?.missing} total=${fromGroom.body?.result?.total}/${fromBride.body?.result?.total} kootas=${JSON.stringify(k)} cache=${cacheRows} locked=${lockedMatch.text}`));
  } finally {
    await setFlag(flagBefore === true);
    await db(`update "AppSettings" set value=$1::jsonb where key='billing.enabled'`, [JSON.stringify(billingBefore)]);
  }
  return out;
}
