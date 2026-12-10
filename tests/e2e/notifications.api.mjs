/**
 * Phase 2 story 1 - notification pipeline over HTTP + real PostgreSQL:
 * wired profile events (submit and admin decisions), the notification list
 * shape, preferences validation and SEC-10 isolation.
 * Executed against the disposable test database via npm --prefix Backend run test:api.
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'Phase 2 story 1 - notification pipeline';
const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend');
const req = createRequire(path.join(BACKEND_DIR, 'package.json'));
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

async function registerMember(baseUrl, database) {
  const s = String(Date.now()).slice(-7) + Math.floor(Math.random() * 90 + 10);
  const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
  const { rows: docs } = await database.query('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
  const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
    fullName: 'Notify Subject', email: `nt${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
    profileCreatedBy: 'myself', gender: 'male', language: 'en',
    consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
  } });
  const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
  const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
  if (!token) throw new Error(`no member token: ${reg.text.slice(0, 200)} ${ver.text.slice(0, 200)}`);
  return { token, userId: reg.body.userId };
}

/** Completes every step and attaches KYC through the DB seam (the flows are covered by stories 1 to 5). */
async function complete(database, userId) {
  let pid = (await database.query('select id from "Profiles" where "userId"=$1', [userId])).rows[0]?.id;
  if (!pid) pid = (await database.query(`insert into "Profiles"(id,"userId","profileUid") values(gen_random_uuid(),$1,$2) returning id`, [userId, `N${String(Date.now()).slice(-10)}`])).rows[0].id;
  await database.query(`insert into "ProfilePersonal"("profileId","dateOfBirth") values($1,'1995-05-05') on conflict ("profileId") do update set "dateOfBirth"='1995-05-05'`, [pid]);
  for (const t of ['ProfileReligious', 'ProfileLocations', 'ProfileProfessional', 'ProfileFamilyBio']) {
    await database.query(`insert into "${t}"("profileId") values($1) on conflict ("profileId") do nothing`, [pid]);
  }
  const k = await database.query(`insert into "KycVerifications"("userId",status,"providerSessionId","documentType","idNumberEncrypted","idNumberLast4") values($1,'needsReview',$2,'pan','enc-not-real','234F') returning id`, [userId, `sess-${userId}`]);
  for (const purpose of ['kycPhoto', 'kycId']) {
    await database.query(`insert into "KycMedia"(id,"verificationId","userId",purpose,"contentType","sizeBytes","storageKey",checksum,"attachedAt") values(gen_random_uuid(),$1,$2,$3,'image/jpeg',1000,$4,'ab',now())`, [k.rows[0].id, userId, purpose, `kyc/${userId}/${purpose}`]);
  }
}

const codes = (list) => (list.body?.items ?? []).map((item) => item.code);

export async function run({ baseUrl, database }) {
  const out = [];
  const bcrypt = req('bcrypt');

  const adminEmail = `admin-n${Date.now()}@example.test`;
  await database.query(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'E2E Admin',$2,$3,$4,'admin','active')`,
    [randomUUID(), adminEmail, await bcrypt.hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const T = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!T) throw new Error('no admin token');

  // AC1: submit and each admin decision notify the member exactly once, with code and url.
  const decided = {};
  for (const [kind, body, code] of [
    ['approve', { reasonCode: 'other', notes: 'ok' }, 'profile.approved'],
    ['reject', { reasonCode: 'terms-violation', notes: 'bad' }, 'profile.rejected'],
    ['request-changes', { reasonCode: 'unreadable-document', notes: 'rescan', sections: ['step-2'] }, 'profile.needs_changes'],
  ]) {
    const m = await registerMember(baseUrl, database);
    await complete(database, m.userId);
    const submit = await call(baseUrl, 'POST', '/profiles/submit', { token: m.token });
    const decision = await call(baseUrl, 'PATCH', `/admin/profiles/${m.userId}/${kind}`, { token: T, body });
    const list = await call(baseUrl, 'GET', '/notifications', { token: m.token });
    const got = codes(list);
    const item = (list.body?.items ?? []).find((i) => i.code === code);
    const outbox = (await database.query(
      `select d.channel, d.status from "NotificationDeliveries" d join "Notifications" n on n.id = d."notificationId" where n."userId" = $1 order by n."createdAt"`,
      [m.userId])).rows;
    out.push(row(`AC1-${kind}`,
      submit.status === 200 && decision.status === 200
        && got.filter((c) => c === 'profile.submitted').length === 1 && got.filter((c) => c === code).length === 1
        && item?.url === '/app' && item?.data?.url === '/app' && 'type' in item
        // Story 3: critical profile events also queue SMS (no push subscription; SMS_PROVIDER=dev on the test API).
        && outbox.length === 4 && outbox.every((d) => d.status === 'queued')
        && outbox.filter((d) => d.channel === 'email').length === 2 && outbox.filter((d) => d.channel === 'sms').length === 2,
      `submit ${submit.status}, ${kind} ${decision.status}; codes ${JSON.stringify(got)}; item ${JSON.stringify(item)?.slice(0, 300)}; outbox ${JSON.stringify(outbox)}`));
    decided[kind] = { ...m, list };
  }

  // AC9 / SEC-10: another member's notification is indistinguishable from an unknown id.
  const owner = decided.approve;
  const intruder = await registerMember(baseUrl, database);
  const foreignId = owner.list.body.items[0].id;
  const foreign = await call(baseUrl, 'POST', `/notifications/${foreignId}/read`, { token: intruder.token });
  const unknown = await call(baseUrl, 'POST', `/notifications/${randomUUID()}/read`, { token: intruder.token });
  const strip = (b) => JSON.stringify({ ...b, requestId: undefined });
  const stillUnread = (await database.query('select "isRead" from "Notifications" where id=$1', [foreignId])).rows[0].isRead === false;
  out.push(row('AC9-foreign-read-404', foreign.status === 404 && foreign.body?.code === 'NOTIFICATION_NOT_FOUND'
    && unknown.status === 404 && strip(foreign.body) === strip(unknown.body) && stillUnread,
    `foreign ${foreign.status} ${foreign.text.slice(0, 160)}; unknown ${unknown.status} ${unknown.text.slice(0, 160)}; owner row unread ${stillUnread}`));
  const own = await call(baseUrl, 'POST', `/notifications/${foreignId}/read`, { token: owner.token });
  out.push(row('AC9-own-read-200', own.status === 200, `owner marks read -> ${own.status}`));
  const intruderList = await call(baseUrl, 'GET', '/notifications', { token: intruder.token });
  out.push(row('AC9-list-isolated', intruderList.status === 200 && !(intruderList.body?.items ?? []).some((i) => i.id === foreignId),
    `intruder list -> ${intruderList.status} ${codes(intruderList)}`));

  // Preferences: defaults, validation, mandatory events, isolation.
  const P = '/notifications/preferences';
  const anon = await call(baseUrl, 'GET', P);
  const prefs = await call(baseUrl, 'GET', P, { token: intruder.token });
  const entry = (b, code, channel) => b?.preferences?.find((p) => p.code === code && p.channel === channel);
  out.push(row('AC4-get-defaults', anon.status === 401 && prefs.status === 200
    && entry(prefs.body, 'interest.received', 'email')?.enabled === true
    && entry(prefs.body, 'account.deletion_scheduled', 'email')?.mandatory === true
    && prefs.body?.quietHours?.start === '22:00' && prefs.body?.quietHours?.end === '08:00' && prefs.body?.quietHours?.timeZone === 'Asia/Kolkata',
    `anon ${anon.status}; GET ${prefs.status} quietHours ${JSON.stringify(prefs.body?.quietHours)}`));

  const badCode = await call(baseUrl, 'PUT', P, { token: intruder.token, body: { preferences: [{ code: 'interest.bogus', channel: 'email', enabled: false }] } });
  const badChannel = await call(baseUrl, 'PUT', P, { token: intruder.token, body: { preferences: [{ code: 'interest.received', channel: 'pigeon', enabled: false }] } });
  const noSuchChannel = await call(baseUrl, 'PUT', P, { token: intruder.token, body: { preferences: [{ code: 'interest.declined', channel: 'email', enabled: false }] } });
  const badZone = await call(baseUrl, 'PUT', P, { token: intruder.token, body: { quietHours: { start: '22:00', end: '08:00', timeZone: 'Mars/Olympus' } } });
  const forged = await call(baseUrl, 'PUT', P, { token: intruder.token, body: { userId: owner.userId, preferences: [] } });
  const validation = [badCode, badChannel, noSuchChannel, badZone, forged];
  out.push(row('AC4-put-validation', validation.every((r) => r.status === 400 && r.body?.code === 'VALIDATION_ERROR'),
    `code/channel/code-channel/zone/userId -> ${validation.map((r) => `${r.status} ${r.body?.code}`).join(', ')}`));

  const mandatory = await call(baseUrl, 'PUT', P, { token: intruder.token, body: { preferences: [{ code: 'account.deletion_scheduled', channel: 'email', enabled: false }] } });
  out.push(row('AC4-put-mandatory', mandatory.status === 400 && mandatory.body?.code === 'NOTIFICATION_MANDATORY'
    && JSON.stringify(mandatory.body?.details?.codes) === '["account.deletion_scheduled"]',
    `disable mandatory -> ${mandatory.status} ${mandatory.text.slice(0, 200)}`));

  const ok = await call(baseUrl, 'PUT', P, { token: intruder.token, body: {
    preferences: [{ code: 'interest.received', channel: 'email', enabled: false }],
    quietHours: { start: '23:00', end: '07:00', timeZone: 'Asia/Dubai' },
  } });
  const ownerPrefs = await call(baseUrl, 'GET', P, { token: owner.token });
  const stored = (await database.query('select "userId", code, channel, enabled from "NotificationPreferences" where "userId" = any($1)', [[intruder.userId, owner.userId]])).rows;
  out.push(row('AC9-preferences-own-rows', ok.status === 200 && entry(ok.body, 'interest.received', 'email')?.enabled === false
    && ok.body?.quietHours?.timeZone === 'Asia/Dubai'
    && entry(ownerPrefs.body, 'interest.received', 'email')?.enabled === true && ownerPrefs.body?.quietHours?.timeZone === 'Asia/Kolkata'
    && stored.length === 1 && stored[0].userId === intruder.userId,
    `PUT ${ok.status}; owner email ${entry(ownerPrefs.body, 'interest.received', 'email')?.enabled}; rows ${JSON.stringify(stored)}`));

  // The account settings toggles still work, now through the in-app channel.
  const settings = await call(baseUrl, 'PATCH', '/account/settings', { token: owner.token, body: { notifications: { newMessage: false } } });
  const after = await call(baseUrl, 'GET', P, { token: owner.token });
  out.push(row('AC4-settings-toggle', settings.status === 200 && settings.body?.notifications?.newMessage === false
    && settings.body?.notifications?.interestReceived === true && entry(after.body, 'message.new', 'in_app')?.enabled === false,
    `PATCH settings ${settings.status} ${JSON.stringify(settings.body?.notifications)}; message.new in_app ${entry(after.body, 'message.new', 'in_app')?.enabled}`));

  return out;
}
