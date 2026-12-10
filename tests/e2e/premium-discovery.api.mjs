/**
 * Phase 2 story 9 - Prime discovery against a real API and PostgreSQL: advanced filters, who viewed me,
 * saved searches. Billing is switched on and off to prove each feature is gated by its entitlement
 * and free while billing is off.
 */
import { createRequire } from 'node:module';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'Phase 2 story 9 - premium discovery';
const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });

async function call(baseUrl, method, p, { token, body } = {}) {
  const r = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* empty or not json */ }
  return { status: r.status, body: json };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const billingBefore = (await db(`select value from "AppSettings" where key='billing.enabled'`)).rows[0]?.value ?? false;
  const setBilling = (on) => db(`insert into "AppSettings"(key,value) values('billing.enabled',$1::jsonb) on conflict (key) do update set value=$1::jsonb`, [JSON.stringify(on)]);
  const primeLimitsBefore = (await db(`select limits from "Plans" where code='prime'`)).rows[0].limits;
  const CITY = `Testville${randomInt(100000, 999999)}`;

  async function member({ gender, city = CITY, heightCm = 170, education = 'B.E.', occupation = 'Engineer', language = 'Gujarati', verified = false, photo = false }) {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: 'Prime Person', email: `prime${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender, language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${JSON.stringify(reg.body).slice(0, 200)}`);
    const userId = reg.body.userId;
    await db(`update "Users" set "accountStatus"='active', "profileReviewStatus"='approved' where id=$1`, [userId]);
    let p = await db(`select id, "profileRef" from "Profiles" where "userId"=$1`, [userId]);
    if (!p.rows[0]) p = await db(`insert into "Profiles"("userId","profileUid") values($1,$2) returning id, "profileRef"`, [userId, `R${randomInt(100000000, 999999999)}${randomInt(10, 99)}`]);
    const profileId = p.rows[0].id;
    await db(`update "Profiles" set "idVerified"=$2 where id=$1`, [profileId, verified]);
    await db(`insert into "ProfilePersonal"("profileId","dateOfBirth","heightCm","maritalStatus","spokenLanguages","eatingHabits") values($1,'1994-05-02',$2,'neverMarried',ARRAY[$3],'vegetarian') on conflict ("profileId") do nothing`, [profileId, heightCm, language]);
    await db(`insert into "ProfileReligious"("profileId",religion,caste) values($1,'Hindu','Dhobi') on conflict ("profileId") do nothing`, [profileId]);
    await db(`insert into "ProfileLocations"("profileId",country,state,city) values($1,'India','Gujarat',$2) on conflict ("profileId") do nothing`, [profileId, city]);
    await db(`insert into "ProfileProfessional"("profileId",education,occupation) values($1,$2,$3) on conflict ("profileId") do nothing`, [profileId, education, occupation]);
    if (photo) {
      await db(`insert into "ProfilePhotos"("userId","fileUrl","isPrimary","validationStatus","photoKind") values($1,'k/'||gen_random_uuid()::text,true,'approved','individual')`, [userId]);
    }
    return { token, userId, profileRef: p.rows[0].profileRef };
  }

  try {
    await setBilling(false);
    const ME = await member({ gender: 'female' });
    const A = await member({ gender: 'male', heightCm: 175, education: 'B.E. Mechanical', occupation: 'Engineer', language: 'Gujarati' });
    const B = await member({ gender: 'male', heightCm: 162, education: 'MBA', occupation: 'Accountant', language: 'Hindi', verified: true, photo: true });
    const refs = (r) => (r.body?.items ?? []).map((i) => i.profileRef);
    const mine = (r) => refs(r).filter((x) => [A.profileRef, B.profileRef].includes(x)).sort();
    const both = [A.profileRef, B.profileRef].sort();

    // AC1 the free search is unchanged: it does not accept Prime filters at all.
    const basicOk = await call(baseUrl, 'GET', `/discovery/search?city=${CITY}`, { token: ME.token });
    const basicRejects = await call(baseUrl, 'GET', '/discovery/search?ageMin=25', { token: ME.token });
    out.push(row('AC1-basic-search-unchanged', basicOk.status === 200 && mine(basicOk).length === 2 && basicRejects.status === 400, `basic city filter ${basicOk.status} found ${mine(basicOk).length}, ageMin on the free route ${basicRejects.status}`));

    // AC2 advanced filters narrow correctly (billing off: everything is free).
    const q = (extra) => call(baseUrl, 'GET', `/discovery/advanced-search?city=${CITY}&${extra}`, { token: ME.token });
    const tall = await q('heightMinCm=170');
    const short = await q('heightMaxCm=165');
    const mba = await q('education=mba');
    const verified = await q('verifiedOnly=true');
    const photo = await q('withPhoto=true');
    const hindi = await q('language=hindi');
    const profession = await q('profession=engin');
    const age = await q('ageMin=25&ageMax=40');
    const tooYoung = await q('ageMax=20');
    const wildcard = await q('education=%25');
    const backwards = await q('ageMin=40&ageMax=30');
    const narrow = JSON.stringify([
      mine(tall), mine(short), mine(mba), mine(verified), mine(photo), mine(hindi), mine(profession), mine(age), mine(tooYoung), wildcard.status, mine(wildcard), backwards.status,
    ]);
    const exp = JSON.stringify([[A.profileRef], [B.profileRef], [B.profileRef], [B.profileRef], [B.profileRef], [B.profileRef], [A.profileRef], both, [], 200, [], 400]);
    out.push(row('AC2-advanced-filters-narrow-correctly', narrow === exp, narrow === exp ? 'height, education, verified, photo, language, profession, age range, percent sign, backwards range all behave' : `got ${narrow}`));

    // AC3 with billing on, a free member keeps the basic filters but not the Prime ones.
    await setBilling(true);
    const gatedFilter = await q('ageMin=25');
    const gatedBasic = await call(baseUrl, 'GET', `/discovery/advanced-search?city=${CITY}`, { token: ME.token });
    out.push(row('AC3-prime-filters-gated', gatedFilter.status === 403 && gatedFilter.body?.code === 'ENTITLEMENT_REQUIRED' && gatedBasic.status === 200 && mine(gatedBasic).length === 2, `prime filter ${gatedFilter.status} ${gatedFilter.body?.code}, basic filter on the same route ${gatedBasic.status}`));

    // AC4 who viewed me: free members get a count, Prime members get the people, newest first.
    await setBilling(false);
    await call(baseUrl, 'GET', `/profiles/${ME.profileRef}`, { token: A.token });
    await new Promise((r) => setTimeout(r, 30));
    await db(`update "ProfileViews" set "viewedAt" = now() - interval '2 hours' where "viewerId"=$1 and "viewedId"=$2`, [A.userId, ME.userId]);
    await call(baseUrl, 'GET', `/profiles/${ME.profileRef}`, { token: B.token });
    await setBilling(true);
    const teaser = await call(baseUrl, 'GET', '/discovery/viewers', { token: ME.token });
    await setBilling(false);
    const full = await call(baseUrl, 'GET', '/discovery/viewers', { token: ME.token });
    const order = (full.body?.items ?? []).map((i) => i.profileRef);
    const leaks = JSON.stringify(full.body).match(/"(userId|id|email|mobile|passwordHash)"/g);
    out.push(row('AC4-who-viewed-me', teaser.status === 200 && teaser.body?.locked === true && teaser.body?.count === 2 && !('items' in teaser.body)
      && full.body?.locked === false && order[0] === B.profileRef && order[1] === A.profileRef && !leaks && typeof full.body.items[0].viewedAt === 'string',
      `billing on, free member: ${JSON.stringify(teaser.body)}; billing off: order newest first ${order.length} viewers, leaked keys ${JSON.stringify(leaks)}`));

    // AC5 viewers are filtered like every other list: a blocked viewer disappears, and the history window applies.
    await db(`insert into "MemberBlocks"("blockerId","blockedId") values($1,$2)`, [ME.userId, B.userId]);
    const C = await member({ gender: 'male' });
    await db(`insert into "ProfileViews"("viewerId","viewedId","viewedAt","viewedOn") values($1,$2, now() - interval '40 days', (now() - interval '40 days')::date)`, [C.userId, ME.userId]);
    // Launch mode gives everyone the most generous ACTIVE plan's window (Prime, 30 days; Elite is inactive);
    // with billing on, a Prime member gets Prime's own window. Either way a 40-day-old view is outside it.
    await db(`update "Plans" set limits = limits || '{"whoViewed.historyDays": 30}'::jsonb where code='prime'`);
    const launch = await call(baseUrl, 'GET', '/discovery/viewers', { token: ME.token });
    await setBilling(true);
    await db(`insert into "Memberships"("userId","planId","source","status","startsAt","endsAt") select $1, id, 'adminGrant', 'active', now() - interval '1 day', now() + interval '30 days' from "Plans" where code='prime'`, [ME.userId]);
    const prime = await call(baseUrl, 'GET', '/discovery/viewers', { token: ME.token });
    await db(`delete from "Memberships" where "userId"=$1`, [ME.userId]);
    await setBilling(false);
    const seenLaunch = (launch.body?.items ?? []).map((i) => i.profileRef);
    const seenPrime = (prime.body?.items ?? []).map((i) => i.profileRef);
    out.push(row('AC5-viewers-respect-blocks-and-window',
      seenLaunch.includes(A.profileRef) && !seenLaunch.includes(B.profileRef) && !seenLaunch.includes(C.profileRef) && launch.body?.days === 30
      && prime.body?.locked === false && prime.body?.days === 30 && seenPrime.includes(A.profileRef) && !seenPrime.includes(B.profileRef) && !seenPrime.includes(C.profileRef),
      `blocked B hidden in both; launch mode window ${launch.body?.days} days hides the 40-day-old view by C (${!seenLaunch.includes(C.profileRef)}); Prime window ${prime.body?.days} days hides it (${!seenPrime.includes(C.profileRef)})`));
    await db(`delete from "MemberBlocks" where "blockerId"=$1`, [ME.userId]);

    // AC6 saved searches: validated, capped, de-duplicated, private, and gated.
    const S = await member({ gender: 'female', city: `${CITY}-s` });
    const save = (n, f, t = S.token) => call(baseUrl, 'POST', '/discovery/saved-searches', { token: t, body: { name: n, filters: f } });
    const first = await save('Vadodara engineers', { city: CITY, profession: 'engineer', ageMin: 25 });
    const dup = await save('VADODARA ENGINEERS', { city: CITY });
    const empty = await save('Nothing', {});
    const unknown = await save('Odd', { city: CITY, ssn: '1' });
    const backwardsSave = await save('Backwards', { ageMin: 40, ageMax: 30 });
    for (let i = 0; i < 9; i++) await save(`Extra ${i}`, { city: `${CITY}-x${i}` });
    const capped = await save('Eleventh', { city: 'Anywhere' });
    const others = await call(baseUrl, 'GET', '/discovery/saved-searches', { token: ME.token });
    out.push(row('AC6-saved-search-rules', first.status === 201 && dup.status === 409 && dup.body?.code === 'SAVED_SEARCH_EXISTS' && empty.status === 400 && empty.body?.code === 'SAVED_SEARCH_EMPTY' && unknown.status === 400 && backwardsSave.status === 400
      && capped.status === 409 && capped.body?.code === 'SAVED_SEARCH_LIMIT' && (others.body?.items ?? []).length === 0,
      `save ${first.status}, duplicate ${dup.status} ${dup.body?.code}, empty ${empty.status} ${empty.body?.code}, unknown field ${unknown.status}, backwards range ${backwardsSave.status}, eleventh ${capped.status} ${capped.body?.code}, another member sees ${(others.body?.items ?? []).length}`));

    // AC7 running a saved search, "new since last time", and ownership.
    const T = await member({ gender: 'female', city: `${CITY}-t` });
    const mk = await call(baseUrl, 'POST', '/discovery/saved-searches', { token: T.token, body: { name: 'New in town', filters: { city: `${CITY}-newcomers` } } });
    const id = mk.body?.id;
    const before = await call(baseUrl, 'GET', '/discovery/saved-searches', { token: T.token });
    const newcomer = await member({ gender: 'male', city: `${CITY}-newcomers` });
    const listed = await call(baseUrl, 'GET', '/discovery/saved-searches', { token: T.token });
    const onlyNew = await call(baseUrl, 'GET', `/discovery/saved-searches/${id}/results?onlyNew=true`, { token: T.token });
    const onlyNewAgain = await call(baseUrl, 'GET', `/discovery/saved-searches/${id}/results?onlyNew=true`, { token: T.token });
    const allOfThem = await call(baseUrl, 'GET', `/discovery/saved-searches/${id}/results`, { token: T.token });
    const strangerRun = await call(baseUrl, 'GET', `/discovery/saved-searches/${id}/results`, { token: ME.token });
    const strangerDelete = await call(baseUrl, 'DELETE', `/discovery/saved-searches/${id}`, { token: ME.token });
    const del = await call(baseUrl, 'DELETE', `/discovery/saved-searches/${id}`, { token: T.token });
    const gone = await call(baseUrl, 'GET', `/discovery/saved-searches/${id}/results`, { token: T.token });
    out.push(row('AC7-run-new-count-and-ownership',
      mk.status === 201 && before.body.items[0].newCount === 0 && listed.body.items[0].newCount === 1
      && refs(onlyNew).join() === newcomer.profileRef && refs(onlyNewAgain).length === 0 && refs(allOfThem).join() === newcomer.profileRef
      && strangerRun.status === 404 && strangerDelete.status === 404 && del.status === 204 && gone.status === 404,
      `new count ${before.body?.items?.[0]?.newCount} -> ${listed.body?.items?.[0]?.newCount}, onlyNew ${refs(onlyNew).length}, again ${refs(onlyNewAgain).length}, all ${refs(allOfThem).length}, other member ${strangerRun.status}/${strangerDelete.status}, delete ${del.status}, after delete ${gone.status}`));

    // AC8 with billing on, a free member cannot save, list or run searches.
    await setBilling(true);
    const gatedSave = await save('Gated', { city: CITY }, ME.token);
    const gatedList = await call(baseUrl, 'GET', '/discovery/saved-searches', { token: ME.token });
    const anon = await call(baseUrl, 'GET', '/discovery/viewers');
    out.push(row('AC8-saved-searches-gated-and-private', gatedSave.status === 403 && gatedSave.body?.code === 'ENTITLEMENT_REQUIRED' && gatedList.status === 403 && anon.status === 401, `save ${gatedSave.status} ${gatedSave.body?.code}, list ${gatedList.status}, anonymous viewers ${anon.status}`));
  } finally {
    await db(`update "Plans" set limits=$1::jsonb where code='prime'`, [JSON.stringify(primeLimitsBefore)]);
    await db(`update "AppSettings" set value=$1::jsonb where key='billing.enabled'`, [JSON.stringify(billingBefore)]);
  }
  void randomUUID; void req;
  return out;
}
