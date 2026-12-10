/**
 * Phase 3 story 8 - Elite / assisted: RM workspace, curated introductions with two-sided consent, meetings with private
 * notes, priority support. Real HTTP + PostgreSQL. The member switch ("elite.enabled") is restored afterwards.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));

export const name = 'Phase 3 story 8 - Elite assisted service';
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });
const FLAG = 'elite.enabled';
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
  const flagBefore = (await db(`select value from "AppSettings" where key=$1`, [FLAG])).rows[0]?.value ?? false;

  async function member(gender, fullName) {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `4${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName, email: `elite${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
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
  const adminEmail = `admin-elite${Date.now()}@example.test`;
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Priya Manager',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');

  try {
    await db(`update "AppSettings" set value='false'::jsonb where key=$1`, [FLAG]);
    const client = await member('female', 'Anjali Shah');
    const groom = await member('male', 'Rahul Mehta');
    const groom2 = await member('male', 'Vikram Patel');
    const bride2 = await member('female', 'Neha Desai');

    // AC1 members see nothing while the switch is off; the RM workspace still works.
    const off = await call(baseUrl, 'GET', '/elite/me', { token: client.token });
    const ghost = await call(baseUrl, 'POST', '/admin/elite/clients', { token: A, body: { profileRef: '0'.repeat(32) } });
    const enrol = await call(baseUrl, 'POST', '/admin/elite/clients', { token: A, body: { profileRef: client.ref } });
    const asMember = await call(baseUrl, 'POST', '/admin/elite/clients', { token: client.token, body: { profileRef: client.ref } });
    const mine = await call(baseUrl, 'GET', '/admin/elite/clients?scope=mine', { token: A });
    const listed = mine.body?.items?.find((c) => c.userId === client.userId);
    out.push(row('AC1-off-for-members-rm-enrols', off.status === 404 && off.body?.code === 'ELITE_DISABLED' && ghost.body?.code === 'ELITE_MEMBER_NOT_FOUND'
      && enrol.status === 201 && enrol.body?.status === 'active' && asMember.status === 403 && listed?.rmName === 'Priya Manager' && listed?.status === 'active',
    `off=${off.body?.code} ghost=${ghost.body?.code} enrol=${enrol.status} member=${asMember.status} listed=${!!listed}`));

    // AC2 introductions: bride and groom only, no contact details in the note, one open introduction per pair.
    const same = await call(baseUrl, 'POST', `/admin/elite/clients/${client.userId}/introductions`, { token: A, body: { candidateProfileRef: bride2.ref, note: NOTE } });
    const phone = await call(baseUrl, 'POST', `/admin/elite/clients/${client.userId}/introductions`, { token: A, body: { candidateProfileRef: groom.ref, note: `${NOTE} Call 9876543210.` } });
    const intro = await call(baseUrl, 'POST', `/admin/elite/clients/${client.userId}/introductions`, { token: A, body: { candidateProfileRef: groom.ref, note: NOTE } });
    const dup = await call(baseUrl, 'POST', `/admin/elite/clients/${client.userId}/introductions`, { token: A, body: { candidateProfileRef: groom.ref, note: NOTE } });
    const notClient = await call(baseUrl, 'POST', `/admin/elite/clients/${groom.userId}/introductions`, { token: A, body: { candidateProfileRef: client.ref, note: NOTE } });
    out.push(row('AC2-propose-guards', same.body?.code === 'ELITE_NOT_SUITABLE' && phone.body?.code === 'ELITE_CONTACT_DETAILS' && intro.status === 201
      && intro.body?.status === 'awaitingClient' && dup.body?.code === 'ELITE_INTRO_EXISTS' && notClient.body?.code === 'ELITE_CLIENT_NOT_FOUND',
    `same=${same.body?.code} phone=${phone.body?.code} intro=${intro.status} dup=${dup.body?.code} notClient=${notClient.body?.code}`));

    // AC3 consent order: the client first, then the candidate; only then are they connected.
    await db(`update "AppSettings" set value='true'::jsonb where key=$1`, [FLAG]);
    const candidateEarly = await call(baseUrl, 'GET', '/elite/me', { token: groom.token });
    const candidateJump = await call(baseUrl, 'POST', `/elite/introductions/${intro.body.id}/accept`, { token: groom.token });
    const clientView = await call(baseUrl, 'GET', '/elite/me', { token: client.token });
    const seen = clientView.body?.introductions?.find((i) => i.id === intro.body.id);
    const stranger = await call(baseUrl, 'POST', `/elite/introductions/${intro.body.id}/accept`, { token: groom2.token });
    const clientYes = await call(baseUrl, 'POST', `/elite/introductions/${intro.body.id}/accept`, { token: client.token });
    const notYetConnected = (await db(`select count(*)::int n from "Interests" where status='accepted' and (("senderId"=$1 and "receiverId"=$2) or ("senderId"=$2 and "receiverId"=$1))`, [client.userId, groom.userId])).rows[0].n;
    const candidateView = await call(baseUrl, 'GET', '/elite/me', { token: groom.token });
    const candidateYes = await call(baseUrl, 'POST', `/elite/introductions/${intro.body.id}/accept`, { token: groom.token });
    const connected = (await db(`select count(*)::int n from "Interests" where status='accepted' and "senderId"=$1 and "receiverId"=$2`, [client.userId, groom.userId])).rows[0].n;
    out.push(row('AC3-two-sided-consent-then-connected', candidateEarly.body?.introductions?.length === 0 && candidateJump.body?.code === 'ELITE_INTRO_STATE'
      && clientView.body?.client?.rmFirstName === 'Priya' && seen?.otherName === 'Rahul' && seen?.asClient === true && stranger.status === 404
      && clientYes.body?.status === 'awaitingCandidate' && notYetConnected === 0
      && candidateView.body?.introductions?.[0]?.otherName === 'Anjali' && candidateView.body?.client === null
      && candidateYes.body?.status === 'introduced' && connected === 1,
    `early=${candidateEarly.body?.introductions?.length} jump=${candidateJump.body?.code} rm=${clientView.body?.client?.rmFirstName} other=${seen?.otherName} stranger=${stranger.status} client=${clientYes.body?.status} before=${notYetConnected} candidate=${candidateYes.body?.status} connected=${connected}`));

    // AC4 either side can decline; nothing is connected.
    const intro2 = await call(baseUrl, 'POST', `/admin/elite/clients/${client.userId}/introductions`, { token: A, body: { candidateProfileRef: groom2.ref, note: NOTE } });
    const declined = await call(baseUrl, 'POST', `/elite/introductions/${intro2.body.id}/decline`, { token: client.token });
    const detail = await call(baseUrl, 'GET', `/admin/elite/clients/${client.userId}`, { token: A });
    const d2 = detail.body?.introductions?.find((i) => i.id === intro2.body.id);
    out.push(row('AC4-decline', declined.body?.status === 'declined' && d2?.declinedBy === 'client', `declined=${declined.body?.status} by=${d2?.declinedBy}`));

    // AC5 meetings: future only; the member sees time, mode and agenda, never the RM's notes.
    const past = await call(baseUrl, 'POST', `/admin/elite/clients/${client.userId}/meetings`, { token: A, body: { scheduledAt: new Date(Date.now() - 3600_000).toISOString(), mode: 'video' } });
    const meet = await call(baseUrl, 'POST', `/admin/elite/clients/${client.userId}/meetings`, { token: A, body: { scheduledAt: new Date(Date.now() + 86400_000).toISOString(), mode: 'video', durationMinutes: 45, agenda: 'Review introductions and preferences' } });
    const notes = await call(baseUrl, 'PATCH', `/admin/elite/meetings/${meet.body?.id}`, { token: A, body: { notes: 'Family prefers Ahmedabad; ask about timeline.' } });
    const memberMeet = await call(baseUrl, 'GET', '/elite/me', { token: client.token });
    const m = memberMeet.body?.meetings?.find((x) => x.id === meet.body?.id);
    const adminMeet = (await call(baseUrl, 'GET', `/admin/elite/clients/${client.userId}`, { token: A })).body?.meetings?.find((x) => x.id === meet.body?.id);
    out.push(row('AC5-meetings-and-private-notes', past.body?.code === 'ELITE_MEETING_IN_PAST' && meet.status === 201 && notes.status === 200
      && m?.agenda === 'Review introductions and preferences' && m?.durationMinutes === 45 && !('notes' in (m ?? {})) && adminMeet?.notes?.includes('Ahmedabad'),
    `past=${past.body?.code} meet=${meet.status} memberKeys=${m && Object.keys(m)} adminNotes=${!!adminMeet?.notes}`));

    // AC6 an active Elite client's support ticket goes to the front of the queue.
    const billingBefore = (await db(`select value from "AppSettings" where key='billing.enabled'`)).rows[0]?.value ?? false;
    await db(`insert into "AppSettings"(key,value) values('billing.enabled','true'::jsonb) on conflict (key) do update set value='true'::jsonb`);
    const ticket = await call(baseUrl, 'POST', '/support/tickets', { token: client.token, body: { category: 'account', subject: 'Help with my RM', message: 'Please call me back about my meeting.' } });
    const plain = await call(baseUrl, 'POST', '/support/tickets', { token: bride2.token, body: { category: 'account', subject: 'Question', message: 'How do I change my photo?' } });
    // The ordinary member's ticket follows their plan entitlement alone (every entitlement is on while billing is off).
    const plainEnt = await call(baseUrl, 'GET', '/entitlements/me', { token: bride2.token });
    const plainExpected = plainEnt.body?.entitlements?.['support.priority'] === true;
    const clientEnt = await call(baseUrl, 'GET', '/entitlements/me', { token: client.token });
    await db(`update "AppSettings" set value=$1::jsonb where key='billing.enabled'`, [JSON.stringify(billingBefore)]);
    out.push(row('AC6-priority-support', ticket.body?.priority === true && clientEnt.body?.entitlements?.['support.priority'] === false
      && plain.body?.priority === plainExpected && plainExpected === false,
      `elite=${ticket.body?.priority} (plan alone: ${clientEnt.body?.entitlements?.['support.priority']}) plain=${plain.body?.priority} (plan: ${plainExpected})`));

    // AC7 ending the service withdraws open introductions and cancels meetings; the member no longer sees the RM.
    const intro3 = await call(baseUrl, 'POST', `/admin/elite/clients/${client.userId}/introductions`, { token: A, body: { candidateProfileRef: groom2.ref, note: NOTE } });
    const end = await call(baseUrl, 'PATCH', `/admin/elite/clients/${client.userId}`, { token: A, body: { status: 'ended' } });
    const after = (await call(baseUrl, 'GET', `/admin/elite/clients/${client.userId}`, { token: A })).body;
    const meAfter = await call(baseUrl, 'GET', '/elite/me', { token: client.token });
    const audit = (await db(`select action from "AdminAuditLog" where "adminId"=$1 order by "createdAt"`, [adminId])).rows.map((r) => r.action);
    out.push(row('AC7-end-service', end.body?.status === 'ended' && after.introductions.find((i) => i.id === intro3.body?.id)?.status === 'withdrawn'
      && after.meetings.every((x) => x.status !== 'scheduled') && meAfter.body?.client === null
      && audit.includes('ELITE_CLIENT_ENROLLED') && audit.includes('ELITE_INTRO_PROPOSED') && audit.includes('ELITE_CLIENT_STATUS'),
    `end=${end.body?.status} intro3=${after.introductions.find((i) => i.id === intro3.body?.id)?.status} client=${JSON.stringify(meAfter.body?.client)} audit=${[...new Set(audit)]}`));
  } finally {
    await db(`update "AppSettings" set value=$2::jsonb where key=$1`, [FLAG, JSON.stringify(flagBefore)]);
    await db(`delete from "AdminAuditLog" where "adminId"=$1`, [adminId]);
    await db(`delete from "Users" where id=$1`, [adminId]);
  }
  return out;
}
