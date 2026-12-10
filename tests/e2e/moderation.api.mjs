/**
 * Phase 2 SEC-35 - repeated reports hide a profile pending review; the admin report queue decides.
 * Real HTTP + PostgreSQL. Threshold on the test server: 3 distinct reporters within 30 days (the default).
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomInt, randomUUID } from 'node:crypto';

export const name = 'Phase 2 SEC-35 - report moderation and auto-hide';
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });
const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));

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
      fullName: `${label} Person`, email: `mod${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender, language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${reg.text.slice(0, 200)}`);
    const userId = reg.body.userId;
    await db(`update "Users" set "profileReviewStatus"='approved',"accountStatus"='active' where id=$1`, [userId]);
    let p = await db(`select id, "profileRef" from "Profiles" where "userId"=$1`, [userId]);
    if (!p.rows[0]) p = await db(`insert into "Profiles"("userId","profileUid") values($1,$2) returning id, "profileRef"`, [userId, `M${randomInt(100000000, 999999999)}${randomInt(10, 99)}`]);
    const pid = p.rows[0].id;
    await db(`insert into "ProfilePersonal"("profileId","dateOfBirth","heightCm") values($1,'1994-04-04',165) on conflict ("profileId") do update set "dateOfBirth"='1994-04-04'`, [pid]);
    for (const t of ['ProfileReligious', 'ProfileLocations', 'ProfileProfessional', 'ProfileFamilyBio']) {
      await db(`insert into "${t}"("profileId") values($1) on conflict ("profileId") do nothing`, [pid]);
    }
    return { token, userId, profileRef: p.rows[0].profileRef };
  }

  // An admin for the queue.
  const adminEmail = `admin-mod${Date.now()}@example.test`;
  const adminId = randomUUID();
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Mod Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `5${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');

  const T = await member('female', 'Target');
  const viewer = await member('male', 'Viewer');
  const reporters = [];
  for (let i = 0; i < 4; i++) reporters.push(await member('male', `Reporter${i}`));

  // The reported message must not ask for money: SEC-35 blocks those before they are stored (content-flags.api.mjs).
  async function reportFrom(r, reasonCode = 'spam') {
    await db(`insert into "Interests"("senderId","receiverId",status,"respondedAt") values($1,$2,'accepted',now()) on conflict do nothing`, [r.userId, T.userId]);
    const open = await call(baseUrl, 'POST', '/chat/conversations', { token: r.token, body: { profileRef: T.profileRef } });
    const cid = open.body?.id;
    await call(baseUrl, 'POST', `/chat/conversations/${cid}/messages`, { token: T.token, body: { clientMessageId: randomUUID(), content: `Why are you ignoring me ${r.userId.slice(0, 4)}` } });
    const rep = await call(baseUrl, 'POST', `/chat/conversations/${cid}/report`, { token: r.token, body: { reasonCode, details: 'Asked for money' } });
    return { cid, status: rep.status, reportId: rep.body?.reportId, text: rep.text.slice(0, 160) };
  }
  const visible = async () => (await call(baseUrl, 'GET', `/profiles/${T.profileRef}`, { token: viewer.token })).status;
  const hiddenAt = async () => (await db(`select "hiddenForReportsAt" from "Users" where id=$1`, [T.userId])).rows[0].hiddenForReportsAt;

  // The admin queue shows the 100 oldest open reports; earlier runs leave theirs behind, so start from a clean queue.
  await db(`update "Reports" set status = 'dismissed' where status = 'open' and "targetUserId" <> $1`, [T.userId]);

  // AC1 below the threshold nothing happens; one member reporting twice counts once.
  const r0 = await reportFrom(reporters[0]);
  const r0again = await call(baseUrl, 'POST', `/chat/conversations/${r0.cid}/report`, { token: reporters[0].token, body: { reasonCode: 'scam' } });
  const r1 = await reportFrom(reporters[1]);
  const visibleAtTwo = await visible();
  out.push(row('AC1-below-threshold-and-duplicates-count-once',
    r0.status === 200 && r1.status === 200 && visibleAtTwo === 200 && (await hiddenAt()) === null,
    `reports ${r0.status}/${r1.status}, same reporter again ${r0again.status}; distinct reporters 2 of 3; profile still visible ${visibleAtTwo}`));

  // AC2 the third distinct reporter hides the profile from other members, recorded as a system action.
  const r2 = await reportFrom(reporters[2]);
  const afterThird = await visible();
  const search = await call(baseUrl, 'GET', '/discovery/search?limit=50', { token: viewer.token });
  const inSearch = (search.body?.items ?? []).some((c) => c.profileRef === T.profileRef);
  const auto = (await db(`select "actorId", "reportId", note from "ModerationActions" where "targetUserId"=$1 and action='autoHide'`, [T.userId])).rows;
  const own = await call(baseUrl, 'GET', '/profiles/me', { token: T.token });
  out.push(row('AC2-third-reporter-hides-profile',
    r2.status === 200 && (await hiddenAt()) !== null && afterThird === 404 && !inSearch && auto.length === 1 && auto[0].actorId === null && auto[0].reportId === r2.reportId && own.status === 200,
    `third report ${r2.status}; detail for another member ${afterThird}; in search ${inSearch}; autoHide rows ${auto.length} by ${auto[0]?.actorId ?? 'system'} on report ${auto[0]?.reportId === r2.reportId ? 'third' : auto[0]?.reportId}; own profile still ${own.status}`));

  // AC3 the queue shows the reports, the hide and the evidence.
  const queue = await call(baseUrl, 'GET', '/admin/reports?status=open', { token: A });
  const mine = (queue.body?.items ?? []).filter((r) => r.targetUserId === T.userId);
  const detail = await call(baseUrl, 'GET', `/admin/reports/${r2.reportId}`, { token: A });
  const evidenceText = JSON.stringify(detail.body?.evidence ?? {});
  out.push(row('AC3-admin-queue-and-evidence',
    queue.status === 200 && mine.length >= 3 && mine.every((r) => r.hiddenForReportsAt !== null && r.standingReporters === 3) && queue.body?.threshold === 3
    && detail.status === 200 && evidenceText.includes('Why are you ignoring me') && detail.body?.history?.some((h) => h.action === 'autoHide'),
    `queue ${queue.status} rows for target ${mine.length}, standing ${mine.map((r) => r.standingReporters).join(',')}, threshold ${queue.body?.threshold}; detail ${detail.status} evidence has message ${evidenceText.includes('Why are you ignoring me')}, history ${detail.body?.history?.map((h) => h.action).join(',')}`));

  // AC4 dismissing reports brings the count under the threshold and shows the member again, audited.
  const dismissReports = (await db(`select id from "Reports" where "targetUserId"=$1 and "reporterId"=$2 and status='open'`, [T.userId, reporters[0].userId])).rows;
  const dismissed = [];
  for (const d of dismissReports) dismissed.push(await call(baseUrl, 'POST', `/admin/reports/${d.id}/resolve`, { token: A, body: { outcome: 'dismissed', note: 'Ordinary disagreement, no scam' } }));
  const afterDismiss = await visible();
  const dismissAudit = (await db(`select count(*)::int n from "AdminAuditLog" where "adminId"=$1 and action='report.dismiss'`, [adminId])).rows[0].n;
  const unhideRow = (await db(`select "actorId" from "ModerationActions" where "targetUserId"=$1 and action='unhide'`, [T.userId])).rows;
  out.push(row('AC4-dismiss-below-threshold-shows-again',
    dismissed.length >= 1 && dismissed.every((d) => d.status === 200) && dismissed.some((d) => d.body?.unhidden === true) && afterDismiss === 200 && (await hiddenAt()) === null
    && dismissAudit === dismissed.length && unhideRow.length === 1,
    `dismissed ${dismissed.map((d) => `${d.status}:${d.body?.unhidden}`).join(',')}; visible again ${afterDismiss}; audit rows ${dismissAudit}; unhide steps ${unhideRow.length}`));

  // AC5 a decided report cannot be decided twice; bad input is refused.
  const twice = await call(baseUrl, 'POST', `/admin/reports/${dismissReports[0].id}/resolve`, { token: A, body: { outcome: 'upheld', note: 'Changed my mind' } });
  const noNote = await call(baseUrl, 'POST', `/admin/reports/${r2.reportId}/resolve`, { token: A, body: { outcome: 'upheld', note: '' } });
  const unknown = await call(baseUrl, 'GET', `/admin/reports/${randomUUID()}`, { token: A });
  out.push(row('AC5-decided-once-and-validated',
    twice.status === 409 && twice.body?.code === 'REPORT_ALREADY_RESOLVED' && noNote.status === 400 && unknown.status === 404 && unknown.body?.code === 'REPORT_NOT_FOUND',
    `second decision ${twice.status} ${twice.body?.code}; empty note ${noNote.status}; unknown ${unknown.status} ${unknown.body?.code}`));

  // AC6 a new reporter hides again; upholding keeps the hide; a moderator can still show the member, once.
  const r3 = await reportFrom(reporters[3]);
  const hiddenAgain = (await hiddenAt()) !== null;
  const upheld = await call(baseUrl, 'POST', `/admin/reports/${r3.reportId}/resolve`, { token: A, body: { outcome: 'upheld', note: 'Confirmed money request' } });
  const stillHidden = (await hiddenAt()) !== null;
  const unhide = await call(baseUrl, 'POST', `/admin/members/${T.userId}/unhide`, { token: A, body: { note: 'Reviewed: coordinated reports by one family' } });
  const unhideAgain = await call(baseUrl, 'POST', `/admin/members/${T.userId}/unhide`, { token: A, body: { note: 'Second try at unhiding' } });
  const unhideAudit = (await db(`select notes from "AdminAuditLog" where "adminId"=$1 and action='member.unhide'`, [adminId])).rows;
  out.push(row('AC6-rehide-uphold-and-manual-unhide',
    r3.status === 200 && hiddenAgain && upheld.status === 200 && upheld.body?.unhidden === false && stillHidden
    && unhide.status === 200 && (await visible()) === 200 && unhideAgain.status === 409 && unhideAgain.body?.code === 'NOT_HIDDEN' && unhideAudit.length === 1 && unhideAudit[0].notes.includes('coordinated'),
    `4th reporter hid again ${hiddenAgain}; uphold ${upheld.status} kept hidden ${stillHidden}; unhide ${unhide.status}, again ${unhideAgain.status} ${unhideAgain.body?.code}; audit ${unhideAudit.length}`));

  // AC7 members cannot reach the queue.
  const asMember = await call(baseUrl, 'GET', '/admin/reports', { token: viewer.token });
  const anonymous = await call(baseUrl, 'GET', '/admin/reports');
  out.push(row('AC7-admin-only', [401, 403].includes(asMember.status) && anonymous.status === 401, `member ${asMember.status}, anonymous ${anonymous.status}`));

  return out;
}
