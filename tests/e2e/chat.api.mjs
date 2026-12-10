/**
 * Phase 2 story 4 - chat backend over HTTP + real PostgreSQL: eligibility on every
 * send, persistence before ack, idempotent client ids, encryption at rest, history
 * cursors, read receipts, contact confirmation, abuse scan, rate limits, report
 * freeze with evidence, blocks (chat and discovery) and isolation.
 * Executed against the disposable test database via npm --prefix Backend run test:api.
 */
import { randomInt, randomUUID } from 'node:crypto';

export const name = 'Phase 2 story 4 - chat backend';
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
  return { status: r.status, body: json, text, headers: r.headers };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);

  async function member(gender) {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: `Chat ${gender} Person`, email: `ch${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender, language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${reg.text.slice(0, 200)}`);
    const userId = reg.body.userId;
    await db(`update "Users" set "profileReviewStatus"='approved',"accountStatus"='active' where id=$1`, [userId]);
    let p = await db(`select id, "profileRef" from "Profiles" where "userId"=$1`, [userId]);
    if (!p.rows[0]) p = await db(`insert into "Profiles"("userId","profileUid") values($1,$2) returning id, "profileRef"`, [userId, `C${randomInt(100000000, 999999999)}${randomInt(10, 99)}`]);
    const pid = p.rows[0].id;
    await db(`insert into "ProfilePersonal"("profileId","dateOfBirth","heightCm") values($1,'1994-04-04',165) on conflict ("profileId") do update set "dateOfBirth"='1994-04-04'`, [pid]);
    for (const t of ['ProfileReligious', 'ProfileLocations', 'ProfileProfessional', 'ProfileFamilyBio']) {
      await db(`insert into "${t}"("profileId") values($1) on conflict ("profileId") do nothing`, [pid]);
    }
    return { token, userId, profileRef: p.rows[0].profileRef };
  }
  const match = (a, b) => db(`insert into "Interests"("senderId","receiverId",status,"respondedAt") values($1,$2,'accepted',now())`, [a.userId, b.userId]);
  const send = (m, cid, content, extra = {}) =>
    call(baseUrl, 'POST', `/chat/conversations/${cid}/messages`, { token: m.token, body: { clientMessageId: randomUUID(), content, ...extra } });

  const A = await member('male');
  const B = await member('female');
  const C = await member('female');

  // AC1 eligibility: no mutual match -> 403 CHAT_NOT_ALLOWED notMutualMatch; match -> conversation.
  const noMatch = await call(baseUrl, 'POST', '/chat/conversations', { token: A.token, body: { profileRef: B.profileRef } });
  await match(A, B);
  const opened = await call(baseUrl, 'POST', '/chat/conversations', { token: A.token, body: { profileRef: B.profileRef } });
  const again = await call(baseUrl, 'POST', '/chat/conversations', { token: B.token, body: { profileRef: A.profileRef } });
  const cid = opened.body?.id;
  out.push(row('AC1-eligibility-mutual-match', noMatch.status === 403 && noMatch.body?.code === 'CHAT_NOT_ALLOWED' && noMatch.body?.details?.reason === 'notMutualMatch'
    && opened.status === 200 && again.body?.id === cid && opened.body?.counterpart?.profileRef === B.profileRef && opened.body?.status === 'active' && opened.body?.canSend === true,
    `no match ${noMatch.status} ${noMatch.body?.details?.reason}; open ${opened.status}; same id both sides ${again.body?.id === cid}`));
  const unknownRef = await call(baseUrl, 'POST', '/chat/conversations', { token: A.token, body: { profileRef: '0'.repeat(32) } });
  const selfRef = await call(baseUrl, 'POST', '/chat/conversations', { token: A.token, body: { profileRef: A.profileRef } });
  out.push(row('AC1-unknown-and-self-profile', unknownRef.status === 404 && unknownRef.body?.code === 'PROFILE_NOT_FOUND' && selfRef.status === 404,
    `unknown ${unknownRef.status} ${unknownRef.body?.code}, self ${selfRef.status}`));

  // AC2 persisted before ack, encrypted at rest, idempotent client id, notification without content.
  const clientMessageId = randomUUID();
  const first = await call(baseUrl, 'POST', `/chat/conversations/${cid}/messages`, { token: A.token, body: { clientMessageId, content: '  Namaste, how are you?  ' } });
  const replay = await call(baseUrl, 'POST', `/chat/conversations/${cid}/messages`, { token: A.token, body: { clientMessageId, content: 'Namaste, how are you?' } });
  const stored = await db(`select content, "contentEncrypted" from "Messages" where id=$1`, [first.body?.id]);
  const count = await db(`select count(*)::int n from "Messages" where "senderId"=$1 and "clientMessageId"=$2`, [A.userId, clientMessageId]);
  out.push(row('AC2-persist-ack-idempotent', first.status === 201 && replay.status === 200 && replay.body?.id === first.body?.id && count.rows[0].n === 1
    && first.body?.content === 'Namaste, how are you?' && first.body?.mine === true && first.body?.clientMessageId === clientMessageId,
    `first ${first.status}, replay ${replay.status} same id ${replay.body?.id === first.body?.id}, rows ${count.rows[0].n}`));
  const enc = stored.rows[0]?.contentEncrypted ?? '';
  out.push(row('AC2-encrypted-at-rest', stored.rows[0]?.content === null && enc.startsWith('v1.') && !enc.includes('Namaste'),
    `plaintext column ${stored.rows[0]?.content}, ciphertext prefix ${enc.slice(0, 3)}`));
  const notif = await db(`select title, body, data from "Notifications" where "userId"=$1 and code='message.new'`, [B.userId]);
  const notifText = JSON.stringify(notif.rows);
  out.push(row('AC2-notification-generic-no-content', notif.rows.length === 1 && !notifText.includes('Namaste') && notif.rows[0].data?.url === `/app/chat/${cid}`,
    `rows ${notif.rows.length}, url ${notif.rows[0]?.data?.url}, leaks content ${notifText.includes('Namaste')}`));
  await send(A, cid, 'Second message');
  const notifAfter = await db(`select count(*)::int n from "Notifications" where "userId"=$1 and code='message.new'`, [B.userId]);
  out.push(row('AC2-one-notification-per-unread-burst', notifAfter.rows[0].n === 1, `notifications ${notifAfter.rows[0].n}`));

  // AC3 history + reconnect cursor (exactly once, in order) + read receipts.
  const m3 = await send(B, cid, 'Reply from B');
  const history = await call(baseUrl, 'GET', `/chat/conversations/${cid}/messages`, { token: B.token });
  const ids = (history.body?.items ?? []).map((m) => m.id);
  const afterFirst = await call(baseUrl, 'GET', `/chat/conversations/${cid}/messages?after=${first.body.id}`, { token: B.token });
  const afterIds = (afterFirst.body?.items ?? []).map((m) => m.id);
  const beforeLast = await call(baseUrl, 'GET', `/chat/conversations/${cid}/messages?before=${m3.body.id}&limit=1`, { token: B.token });
  out.push(row('AC3-history-and-reconnect-cursor', history.status === 200 && ids.length === 3 && ids[0] === first.body.id && ids[2] === m3.body.id
    && afterIds.length === 2 && afterIds[1] === m3.body.id && !afterIds.includes(first.body.id)
    && beforeLast.body?.items?.length === 1 && beforeLast.body?.hasMore === true && history.body.items[0].mine === false && history.body.items[0].clientMessageId === null,
    `history ${ids.length}, after ${afterIds.length}, before page ${beforeLast.body?.items?.length} hasMore ${beforeLast.body?.hasMore}`));
  const inboxB = await call(baseUrl, 'GET', '/chat/conversations', { token: B.token });
  const unreadBefore = inboxB.body?.items?.find((c) => c.id === cid)?.unreadCount;
  const read = await call(baseUrl, 'POST', `/chat/conversations/${cid}/read`, { token: B.token, body: {} });
  const inboxB2 = await call(baseUrl, 'GET', '/chat/conversations', { token: B.token });
  const historyA = await call(baseUrl, 'GET', `/chat/conversations/${cid}/messages`, { token: A.token });
  const readOnA = historyA.body?.items?.filter((m) => m.mine).every((m) => m.readAt !== null);
  out.push(row('AC3-read-receipts', unreadBefore === 2 && read.status === 200 && read.body?.updated === 2 && inboxB2.body?.items?.find((c) => c.id === cid)?.unreadCount === 0 && readOnA === true,
    `unread before ${unreadBefore}, marked ${read.body?.updated}, A sees read ${readOnA}`));
  const preview = inboxB2.body?.items?.find((c) => c.id === cid)?.lastMessage;
  out.push(row('AC3-inbox-preview', preview?.preview === 'Reply from B' && preview?.mine === true, `preview ${JSON.stringify(preview)}`));

  // AC4 safety: contact confirmation, abuse scan (nothing stored), validation.
  const before = (await db(`select count(*)::int n from "Messages" where "conversationId"=$1`, [cid])).rows[0].n;
  const phone = await send(A, cid, 'Call me on 98765 43210');
  const abuse = await send(A, cid, 'you are a bitch');
  const empty = await send(A, cid, '    ');
  const huge = await send(A, cid, 'x'.repeat(2001));
  const mid = (await db(`select count(*)::int n from "Messages" where "conversationId"=$1`, [cid])).rows[0].n;
  const confirmed = await send(A, cid, 'Call me on 98765 43210', { confirmContact: true });
  out.push(row('AC4-contact-confirmation', phone.status === 409 && phone.body?.code === 'CONTACT_CONFIRMATION_REQUIRED' && phone.body?.details?.kinds?.includes('phone') && confirmed.status === 201,
    `unconfirmed ${phone.status} ${JSON.stringify(phone.body?.details)}, confirmed ${confirmed.status}`));
  out.push(row('AC4-abuse-and-validation-not-stored', abuse.status === 422 && abuse.body?.code === 'MESSAGE_BLOCKED' && empty.status === 400 && huge.status === 400 && mid === before,
    `abuse ${abuse.status} ${abuse.body?.code}, empty ${empty.status}, huge ${huge.status}, stored delta ${mid - before}`));

  // AC5 isolation: a non-participant sees 404 everywhere.
  const cGet = await call(baseUrl, 'GET', `/chat/conversations/${cid}`, { token: C.token });
  const cMsgs = await call(baseUrl, 'GET', `/chat/conversations/${cid}/messages`, { token: C.token });
  const cSend = await send(C, cid, 'hi');
  const cRead = await call(baseUrl, 'POST', `/chat/conversations/${cid}/read`, { token: C.token, body: {} });
  const cDel = await call(baseUrl, 'DELETE', `/chat/messages/${first.body.id}`, { token: C.token });
  const cList = await call(baseUrl, 'GET', '/chat/conversations', { token: C.token });
  out.push(row('AC5-non-participant-isolation', [cGet, cMsgs, cSend, cRead].every((r) => r.status === 404 && r.body?.code === 'CONVERSATION_NOT_FOUND') && cDel.status === 404 && (cList.body?.items ?? []).length === 0,
    `get ${cGet.status}, msgs ${cMsgs.status}, send ${cSend.status}, read ${cRead.status}, delete ${cDel.status}, list ${(cList.body?.items ?? []).length}`));

  // AC6 delete own message: the other side sees "deleted" with no content.
  const del = await call(baseUrl, 'DELETE', `/chat/messages/${first.body.id}`, { token: A.token });
  const delOther = await call(baseUrl, 'DELETE', `/chat/messages/${m3.body.id}`, { token: A.token });
  const seen = (await call(baseUrl, 'GET', `/chat/conversations/${cid}/messages`, { token: B.token })).body?.items?.find((m) => m.id === first.body.id);
  out.push(row('AC6-sender-soft-delete', del.status === 204 && delOther.status === 404 && seen?.deleted === true && seen?.content === null,
    `delete ${del.status}, someone else's ${delOther.status}, seen ${JSON.stringify(seen)}`));

  // AC7 report freezes immediately with evidence kept even for the deleted message.
  const report = await call(baseUrl, 'POST', `/chat/conversations/${cid}/report`, { token: B.token, body: { reasonCode: 'harassment', details: 'rude', messageIds: [first.body.id] } });
  const frozenSend = await send(A, cid, 'are you there?');
  const evidence = await db(`select "reasonCode", priority, evidence, "targetUserId" from "Reports" where id=$1`, [report.body?.reportId]);
  const hidden = await db(`select 1 from "HiddenProfiles" where "userId"=$1 and "hiddenId"=$2`, [B.userId, A.userId]);
  out.push(row('AC7-report-freezes-with-evidence', report.status === 200 && report.body?.status === 'frozen' && frozenSend.status === 409 && frozenSend.body?.code === 'CONVERSATION_FROZEN'
    && evidence.rows[0]?.priority === 'high' && evidence.rows[0]?.targetUserId === A.userId && evidence.rows[0]?.evidence?.messages?.[0]?.text === 'Namaste, how are you?' && hidden.rows.length === 1,
    `report ${report.status} ${report.body?.status}, send ${frozenSend.status} ${frozenSend.body?.code}, evidence msgs ${evidence.rows[0]?.evidence?.messages?.length}, hidden ${hidden.rows.length}`));

  // AC8 block: closes the conversation, refuses chat both ways, hides from discovery both ways; unblock lifts it.
  const D = await member('female');
  await match(A, D);
  const cd = (await call(baseUrl, 'POST', '/chat/conversations', { token: A.token, body: { profileRef: D.profileRef } })).body?.id;
  const blk = await call(baseUrl, 'POST', '/blocks', { token: D.token, body: { profileRef: A.profileRef } });
  const afterBlockSend = await send(A, cd, 'hello?');
  const reopenByA = await call(baseUrl, 'POST', '/chat/conversations', { token: A.token, body: { profileRef: D.profileRef } });
  const reopenByD = await call(baseUrl, 'POST', '/chat/conversations', { token: D.token, body: { profileRef: A.profileRef } });
  const detailAD = await call(baseUrl, 'GET', `/profiles/${D.profileRef}`, { token: A.token });
  const detailDA = await call(baseUrl, 'GET', `/profiles/${A.profileRef}`, { token: D.token });
  const list = await call(baseUrl, 'GET', '/blocks', { token: D.token });
  out.push(row('AC8-block-closes-and-excludes', blk.status === 200 && afterBlockSend.status === 409 && afterBlockSend.body?.code === 'CONVERSATION_CLOSED'
    && reopenByA.status === 403 && reopenByA.body?.details?.reason === 'unavailable' && reopenByD.status === 403 && reopenByD.body?.details?.reason === 'blocked'
    && detailAD.status === 404 && detailDA.status === 404 && list.body?.items?.[0]?.profileRef === A.profileRef,
    `block ${blk.status}, send ${afterBlockSend.status} ${afterBlockSend.body?.code}, open A ${reopenByA.status} ${reopenByA.body?.details?.reason}, open D ${reopenByD.body?.details?.reason}, detail ${detailAD.status}/${detailDA.status}`));
  const unblk = await call(baseUrl, 'DELETE', `/blocks/${A.profileRef}`, { token: D.token });
  const reopened = await call(baseUrl, 'POST', '/chat/conversations', { token: A.token, body: { profileRef: D.profileRef } });
  const history8 = await db(`select "removedAt" from "MemberBlocks" where "blockerId"=$1 and "blockedId"=$2`, [D.userId, A.userId]);
  out.push(row('AC8-unblock-reopens-and-keeps-history', unblk.status === 200 && reopened.status === 200 && reopened.body?.id === cd && reopened.body?.status === 'active' && history8.rows.length === 1 && history8.rows[0].removedAt !== null,
    `unblock ${unblk.status}, reopen ${reopened.status} ${reopened.body?.status}, history rows ${history8.rows.length}`));

  // AC9 rate limit: 30 per minute per sender, 429 with Retry-After, nothing stored past the limit.
  const E = await member('female');
  await match(A, E);
  const ce = (await call(baseUrl, 'POST', '/chat/conversations', { token: A.token, body: { profileRef: E.profileRef } })).body?.id;
  const recent = (await db(`select count(*)::int n from "Messages" where "senderId"=$1 and "createdAt" > now() - interval '1 minute'`, [A.userId])).rows[0].n;
  let limited = null;
  for (let i = recent; i < 31; i += 1) {
    const r = await send(A, ce, `msg ${i}`);
    if (r.status === 429) { limited = r; break; }
  }
  const sentNow = (await db(`select count(*)::int n from "Messages" where "senderId"=$1 and "createdAt" > now() - interval '1 minute'`, [A.userId])).rows[0].n;
  out.push(row('AC9-rate-limit-per-minute', limited?.body?.code === 'RATE_LIMITED' && limited?.headers.get('retry-after') === '60' && sentNow === 30,
    `limited ${limited?.status} ${limited?.body?.code} retry-after ${limited?.headers?.get('retry-after')}, stored in window ${sentNow}`));

  // AC9b concurrent opens of a new pair all succeed with one conversation (no 500 from the unique pair).
  const F = await member('female');
  const G = await member('female');
  await match(A, F);
  await match(A, G);
  const racers = await Promise.all(Array.from({ length: 6 }, (_, i) =>
    call(baseUrl, 'POST', '/chat/conversations', { token: i % 2 === 0 ? A.token : (i === 1 ? F.token : A.token), body: { profileRef: i === 1 ? A.profileRef : F.profileRef } })));
  const racerIds = new Set(racers.map((r) => r.body?.id));
  const pairRows = (await db(`select count(*)::int n from "Conversations" where "user1Id" in ($1,$2) and "user2Id" in ($1,$2)`, [A.userId, F.userId])).rows[0].n;
  out.push(row('AC9b-concurrent-open-idempotent', racers.every((r) => r.status === 200) && racerIds.size === 1 && pairRows === 1,
    `statuses ${racers.map((r) => r.status)}, distinct ids ${racerIds.size}, rows ${pairRows}`));

  // AC10 auth.
  const anon = await call(baseUrl, 'GET', '/chat/conversations');
  out.push(row('AC10-auth-required', anon.status === 401, `anon ${anon.status}`));

  return out;
}
