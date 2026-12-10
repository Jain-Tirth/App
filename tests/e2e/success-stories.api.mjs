/**
 * Phase 3 story 4 - success stories: submit, partner consent, admin review, public list, withdraw. Real HTTP + PostgreSQL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));

export const name = 'Phase 3 story 4 - success stories';
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });
const STORY = 'We met here last spring, talked for months, and our families agreed at the first meeting.';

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

  async function member(gender) {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `7${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: 'Story Person', email: `story${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender, language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${reg.status} ${reg.text.slice(0, 200)}`);
    await db(`update "Users" set "accountStatus"='active' where id=$1`, [reg.body.userId]);
    let p = await db(`select "profileRef" from "Profiles" where "userId"=$1`, [reg.body.userId]);
    if (!p.rows[0]) p = await db(`insert into "Profiles"("userId","profileUid") values($1,$2) returning "profileRef"`, [reg.body.userId, `S${randomInt(100000000, 999999999)}${randomInt(10, 99)}`]);
    const ref = p.rows[0].profileRef;
    return { token, userId: reg.body.userId, ref };
  }
  const match = (a, b) => db(`insert into "Interests"("senderId","receiverId",status) values($1,$2,'accepted')`, [a.userId, b.userId]);

  const adminId = randomUUID();
  const adminEmail = `admin-story${Date.now()}@example.test`;
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Story Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');

  try {
    const bride = await member('female');
    const groom = await member('male');
    const stranger = await member('male');
    const body = { partnerProfileRef: groom.ref, displayNames: 'Riya & Amit', story: STORY, weddingMonth: '2026-11', city: 'Surat' };

    // AC1 only people who matched here can submit; contact details are refused; the partner must exist.
    const notMatched = await call(baseUrl, 'POST', '/success-stories', { token: bride.token, body });
    await match(bride, groom);
    const phone = await call(baseUrl, 'POST', '/success-stories', { token: bride.token, body: { ...body, story: `${STORY} Call 9876543210` } });
    const ghost = await call(baseUrl, 'POST', '/success-stories', { token: bride.token, body: { ...body, partnerProfileRef: '0'.repeat(32) } });
    const self = await call(baseUrl, 'POST', '/success-stories', { token: bride.token, body: { ...body, partnerProfileRef: bride.ref } });
    out.push(row('AC1-submit-guards', notMatched.body?.code === 'STORY_NOT_A_MATCH' && phone.body?.code === 'STORY_CONTACT_DETAILS'
      && ghost.body?.code === 'STORY_PARTNER_NOT_FOUND' && self.body?.code === 'STORY_PARTNER_NOT_FOUND',
    `notMatched=${notMatched.body?.code} phone=${phone.body?.code} ghost=${ghost.body?.code} self=${self.body?.code}`));

    // AC2 submit waits for the partner; one live story per couple, from either side.
    const made = await call(baseUrl, 'POST', '/success-stories', { token: bride.token, body });
    const dup = await call(baseUrl, 'POST', '/success-stories', { token: groom.token, body: { ...body, partnerProfileRef: bride.ref } });
    const partnerView = await call(baseUrl, 'GET', '/success-stories/mine', { token: groom.token });
    const seen = partnerView.body?.items?.find((s) => s.id === made.body?.id);
    out.push(row('AC2-submit-and-one-per-couple', made.status === 201 && made.body.status === 'awaitingPartner' && dup.status === 409
      && dup.body?.code === 'STORY_EXISTS' && seen?.isSubmitter === false && seen?.partnerConsented === false,
    `made=${made.status}/${made.body?.status} dup=${dup.body?.code} partnerSees=${!!seen}`));
    const id = made.body.id;

    // AC3 only the partner consents; the submitter and strangers cannot; nothing is public yet.
    const bySubmitter = await call(baseUrl, 'POST', `/success-stories/${id}/consent`, { token: bride.token });
    const byStranger = await call(baseUrl, 'POST', `/success-stories/${id}/consent`, { token: stranger.token });
    const consent = await call(baseUrl, 'POST', `/success-stories/${id}/consent`, { token: groom.token });
    const again = await call(baseUrl, 'POST', `/success-stories/${id}/decline`, { token: groom.token });
    const publicBefore = await call(baseUrl, 'GET', '/public/success-stories');
    out.push(row('AC3-partner-consent', bySubmitter.status === 409 && byStranger.status === 404 && consent.body?.status === 'pendingReview'
      && again.body?.code === 'STORY_STATE_CHANGED' && !publicBefore.body.items.some((s) => s.id === id),
    `submitter=${bySubmitter.status} stranger=${byStranger.status} consent=${consent.body?.status} again=${again.body?.code}`));

    // AC4 admin review: members cannot; the queue shows it; approve publishes (audited) with first names only.
    const asMember = await call(baseUrl, 'GET', '/admin/success-stories', { token: bride.token });
    const queue = await call(baseUrl, 'GET', '/admin/success-stories?status=pendingReview', { token: A });
    const queued = queue.body?.items?.find((s) => s.id === id);
    const approve = await call(baseUrl, 'POST', `/admin/success-stories/${id}/approve`, { token: A });
    const twice = await call(baseUrl, 'POST', `/admin/success-stories/${id}/approve`, { token: A });
    const pub = await call(baseUrl, 'GET', '/public/success-stories');
    const shown = pub.body?.items?.find((s) => s.id === id);
    const audit = (await db(`select count(*)::int n from "AdminAuditLog" where "adminId"=$1 and action='SUCCESS_STORY_PUBLISHED'`, [adminId])).rows[0].n;
    out.push(row('AC4-admin-approve-and-public', (asMember.status === 401 || asMember.status === 403)
      && queue.status === 200 && queued?.partnerProfileRef === groom.ref && approve.body?.status === 'published' && twice.status === 409
        && shown?.displayNames === 'Riya & Amit' && !('submittedBy' in shown) && !('partnerId' in shown) && audit === 1,
    `member=${asMember.status} queued=${!!queued} approve=${approve.body?.status} twice=${twice.status} public=${JSON.stringify(shown && Object.keys(shown))} audit=${audit}`));

    // AC5 either partner withdraws; it leaves the public list at once.
    const withdraw = await call(baseUrl, 'POST', `/success-stories/${id}/withdraw`, { token: groom.token });
    const pubAfter = await call(baseUrl, 'GET', '/public/success-stories');
    out.push(row('AC5-withdraw-takes-down', withdraw.body?.status === 'withdrawn' && !pubAfter.body.items.some((s) => s.id === id),
      `withdraw=${withdraw.body?.status}`));

    // AC6 decline and reject paths; after a withdrawal the couple may submit again.
    const second = await call(baseUrl, 'POST', '/success-stories', { token: groom.token, body: { ...body, partnerProfileRef: bride.ref } });
    const decline = await call(baseUrl, 'POST', `/success-stories/${second.body?.id}/decline`, { token: bride.token });
    const third = await call(baseUrl, 'POST', '/success-stories', { token: bride.token, body });
    await call(baseUrl, 'POST', `/success-stories/${third.body?.id}/consent`, { token: groom.token });
    const shortReason = await call(baseUrl, 'POST', `/admin/success-stories/${third.body?.id}/reject`, { token: A, body: { reason: 'no' } });
    const reject = await call(baseUrl, 'POST', `/admin/success-stories/${third.body?.id}/reject`, { token: A, body: { reason: 'Please remove the surname.' } });
    const mine = await call(baseUrl, 'GET', '/success-stories/mine', { token: bride.token });
    const rejected = mine.body?.items?.find((s) => s.id === third.body?.id);
    out.push(row('AC6-decline-and-reject', second.status === 201 && decline.body?.status === 'declined' && third.status === 201
      && shortReason.status === 400 && reject.body?.status === 'rejected' && rejected?.rejectReason === 'Please remove the surname.',
    `second=${second.status} decline=${decline.body?.status} third=${third.status} short=${shortReason.status} reject=${reject.body?.status}`));

    // AC7 a member who asks to delete their account disappears from the public list.
    const fourth = await call(baseUrl, 'POST', '/success-stories', { token: bride.token, body });
    await call(baseUrl, 'POST', `/success-stories/${fourth.body?.id}/consent`, { token: groom.token });
    await call(baseUrl, 'POST', `/admin/success-stories/${fourth.body?.id}/approve`, { token: A });
    const visible = (await call(baseUrl, 'GET', '/public/success-stories')).body.items.some((s) => s.id === fourth.body?.id);
    await db(`update "Users" set "deletionRequestedAt"=now(), "deletionScheduledPurgeAt"=now() + interval '30 days' where id=$1`, [groom.userId]);
    const hidden = !(await call(baseUrl, 'GET', '/public/success-stories')).body.items.some((s) => s.id === fourth.body?.id);
    out.push(row('AC7-hidden-on-deletion-request', visible && hidden, `visible=${visible} hiddenAfter=${hidden}`));
  } finally {
    await db(`delete from "AdminAuditLog" where "adminId"=$1`, [adminId]);
    await db(`update "SuccessStories" set "reviewedBy"=null where "reviewedBy"=$1`, [adminId]);
    await db(`delete from "Users" where id=$1`, [adminId]);
  }
  return out;
}
