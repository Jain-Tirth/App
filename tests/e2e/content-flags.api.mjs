/**
 * Phase 2 SEC-35 - bios and chat never carry requests for money; contact details stay out of bios. Each blocked attempt
 * is recorded for moderators (without the text) and repeated attempts are slowed down. Real HTTP + PostgreSQL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));

export const name = 'Phase 2 SEC-35 - Payment and contact flagging';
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
      fullName, email: `flag${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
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



  const a = await member('female', 'Anjali Shah');
  const b = await member('male', 'Rahul Mehta');
  const flags = async (userId) => (await db(`select note from "ModerationActions" where "targetUserId"=$1 and action='contentFlagged' order by "createdAt"`, [userId])).rows.map((r) => r.note);
  const bio = (token, aboutMyself) => call(baseUrl, 'PUT', '/profiles/step-5', { token, body: { aboutMyself } });
  const sendMsg = (token, conversationId, content) => call(baseUrl, 'POST', `/chat/conversations/${conversationId}/messages`, { token, body: { clientMessageId: randomUUID(), content } });

  // AC1 bios: money requests and contact details are refused with a clear reason; ordinary money talk is fine.
  await db(`update "Users" set "profileReviewStatus"='draft' where id=$1`, [a.userId]);
  const ok = await bio(a.token, 'I pay school fees for my younger brother and send money home every month.');
  const pay = await bio(a.token, 'Kindly send me 5000 rupees for the registration.');
  const upi = await bio(a.token, 'Family friendly. My UPI id is anjali@okaxis');
  const phone = await bio(a.token, 'Call me on 9876543210 after 6pm.');
  const stored = (await db(`select pf."aboutMyself" from "ProfileFamilyBio" pf join "Profiles" p on p.id = pf."profileId" where p."userId"=$1`, [a.userId]).catch(() => ({ rows: [] }))).rows[0]?.aboutMyself;
  const bioFlags = await flags(a.userId);
  out.push(row('AC1-bio-flagging', ok.status === 200 && pay.status === 400 && pay.body?.code === 'BIO_PAYMENT_SOLICITATION' && upi.body?.code === 'BIO_PAYMENT_SOLICITATION'
    && phone.body?.code === 'BIO_CONTACT_DETAILS' && /school fees/.test(stored ?? "")
    && bioFlags.join(',') === 'surface=bio kind=payment,surface=bio kind=payment,surface=bio kind=contact',
  `ok=${ok.status} pay=${pay.body?.code} upi=${upi.body?.code} phone=${phone.body?.code} stored=${stored?.slice(0, 20)} flags=${bioFlags}`));

  // AC2 chat: a request for money is never delivered and is recorded without the text; normal messages still go.
  await db(`update "Users" set "profileReviewStatus"='approved' where id=$1`, [a.userId]);
  await db(`insert into "Interests"("senderId","receiverId",status,"respondedAt") values($1,$2,'accepted',now())`, [a.userId, b.userId]);
  const convo = (await call(baseUrl, 'POST', '/chat/conversations', { token: b.token, body: { profileRef: a.ref } })).body?.id;
  const hello = await sendMsg(b.token, convo, 'Hello! How was your weekend?');
  const scam = await sendMsg(b.token, convo, 'My mother is in hospital, please send money urgently via Western Union');
  const stranger = await sendMsg(a.token, '00000000-0000-4000-8000-000000000000', 'send me 500 now');
  const delivered = (await db(`select count(*)::int n from "Messages" where "conversationId"=$1`, [convo])).rows[0].n;
  const chatFlags = await flags(b.userId);
  out.push(row('AC2-chat-payment-blocked', hello.status === 201 && scam.status === 422 && scam.body?.code === 'MESSAGE_PAYMENT_BLOCKED' && stranger.status === 404
    && delivered === 1 && chatFlags.length === 1 && chatFlags[0] === 'surface=chat kind=payment' && !chatFlags[0].includes('hospital'),
  `hello=${hello.status} scam=${scam.status}/${scam.body?.code} stranger=${stranger.status} delivered=${delivered} flags=${chatFlags}`));

  // AC3 repeated attempts are slowed down (more than 5 an hour).
  const codes = [];
  for (let i = 0; i < 6; i += 1) codes.push((await sendMsg(b.token, convo, `send me ${1000 + i} rupees`)).body?.code);
  out.push(row('AC3-rate-limit', codes.slice(0, 4).every((c) => c === 'MESSAGE_PAYMENT_BLOCKED') && codes.slice(4).every((c) => c === 'CONTENT_FLAG_RATE_LIMITED'),
    `codes=${codes}`));

  // AC4 moderators see the flags in the member's moderation history.
  out.push(row('AC4-visible-to-moderators', (await flags(b.userId)).length === 7, `flags=${(await flags(b.userId)).length}`));
  return out;
}
