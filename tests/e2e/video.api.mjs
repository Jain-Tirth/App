/**
 * Phase 3 stories 6 and 7 - video calls (consent, eligibility, tokens, report) and live events (registration, capacity,
 * gallery, host controls, report). Real HTTP + PostgreSQL. Both switches are restored afterwards.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));

export const name = 'Phase 3 stories 6 and 7 - Video calls and live events';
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
  const flagsBefore = Object.fromEntries(await Promise.all(FLAGS.map(async (f) => [f, (await db(`select value from "AppSettings" where key=$1`, [f])).rows[0]?.value ?? false])));
  const setFlag = (f, v) => db(`update "AppSettings" set value=$2::jsonb where key=$1`, [f, JSON.stringify(v)]);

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
  const adminEmail = `admin-video${Date.now()}@example.test`;
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Host Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');
  const eventIds = [];

  try {
    for (const f of FLAGS) await setFlag(f, false);
    const a = await member('female', 'Anjali Shah');
    const b = await member('male', 'Rahul Mehta');
    const c = await member('male', 'Vikram Patel');
    await db(`insert into "Interests"("senderId","receiverId",status,"respondedAt") values($1,$2,'accepted',now())`, [a.userId, b.userId]);
    const convo = await call(baseUrl, 'POST', '/chat/conversations', { token: a.token, body: { profileRef: b.ref } });
    const conversationId = convo.body?.id;

    // AC1 off by default.
    const status0 = await call(baseUrl, 'GET', '/video/status', { token: a.token });
    const off = await call(baseUrl, 'POST', '/video/calls', { token: a.token, body: { conversationId } });
    out.push(row('AC1-calls-off-by-default', status0.body?.enabled === false && off.status === 404 && off.body?.code === 'VIDEO_NOT_AVAILABLE',
      `enabled=${status0.body?.enabled} start=${off.status} ${off.body?.code}`));

    await setFlag('video.calls.enabled', true);

    // AC2 start: mutual matches only, one live call per conversation, a signed room token for the caller.
    const noMatch = await call(baseUrl, 'POST', '/chat/conversations', { token: a.token, body: { profileRef: c.ref } });
    const [u1, u2] = [a.userId, c.userId].sort();
    const strangerConv = (await db(`insert into "Conversations"("user1Id","user2Id") values($1,$2) returning id`, [u1, u2])).rows[0].id;
    const notMatched = await call(baseUrl, 'POST', '/video/calls', { token: a.token, body: { conversationId: strangerConv } });
    const outsider = await call(baseUrl, 'POST', '/video/calls', { token: c.token, body: { conversationId } });
    const start = await call(baseUrl, 'POST', '/video/calls', { token: a.token, body: { conversationId, mode: 'video' } });
    const second = await call(baseUrl, 'POST', '/video/calls', { token: a.token, body: { conversationId } });
    const callId = start.body?.call?.id;
    out.push(row('AC2-start-guards', noMatch.status !== 201 && notMatched.status === 403 && notMatched.body?.details?.reason === 'notMutualMatch'
      && outsider.status === 404 && start.status === 201 && start.body?.call?.status === 'ringing' && start.body?.call?.direction === 'outgoing'
      && start.body?.room?.token?.startsWith('dev.') && start.body?.room?.canPublish === true && second.status === 409 && second.body?.code === 'CALL_IN_PROGRESS',
    `chatNoMatch=${noMatch.status} notMatched=${notMatched.status}/${notMatched.body?.details?.reason} outsider=${outsider.status} start=${start.status} second=${second.body?.code}`));

    // AC3 consent: only the callee is prompted and only the callee can answer; the token is room-scoped and expiring.
    const prompt = await call(baseUrl, 'GET', '/video/calls/incoming', { token: b.token });
    const callerPrompt = await call(baseUrl, 'GET', '/video/calls/incoming', { token: a.token });
    const callerAccept = await call(baseUrl, 'POST', `/video/calls/${callId}/accept`, { token: a.token });
    const strangerGet = await call(baseUrl, 'GET', `/video/calls/${callId}`, { token: c.token });
    const accept = await call(baseUrl, 'POST', `/video/calls/${callId}/accept`, { token: b.token });
    const callerToken = await call(baseUrl, 'POST', `/video/calls/${callId}/token`, { token: a.token });
    const strangerToken = await call(baseUrl, 'POST', `/video/calls/${callId}/token`, { token: c.token });
    out.push(row('AC3-consent-and-tokens', prompt.body?.items?.[0]?.id === callId && prompt.body.items[0].caller?.firstName === 'Anjali' && callerPrompt.body?.items?.length === 0
      && callerAccept.status === 403 && strangerGet.status === 404 && accept.body?.call?.status === 'active' && accept.body?.room?.channel === start.body?.room?.channel
      && accept.body?.room?.uid !== start.body?.room?.uid && callerToken.status === 200 && strangerToken.status === 404
      && new Date(accept.body?.room?.expiresAt).getTime() > Date.now() && new Date(accept.body?.room?.expiresAt).getTime() <= Date.now() + 16 * 60_000,
    `prompt=${prompt.body?.items?.length} callerAccept=${callerAccept.status} accept=${accept.body?.call?.status} sameRoom=${accept.body?.room?.channel === start.body?.room?.channel} stranger=${strangerGet.status}/${strangerToken.status}`));

    // AC4 hang up logs metadata only; ending twice is harmless; a finished call gives no token.
    const end = await call(baseUrl, 'POST', `/video/calls/${callId}/end`, { token: b.token });
    const endAgain = await call(baseUrl, 'POST', `/video/calls/${callId}/end`, { token: a.token });
    const afterEnd = await call(baseUrl, 'POST', `/video/calls/${callId}/token`, { token: a.token });
    const hist = await call(baseUrl, 'GET', '/video/calls', { token: a.token });
    const stored = (await db(`select status, "endReason", "endedBy", "answeredAt", "endedAt" from "VideoCalls" where id=$1`, [callId])).rows[0];
    out.push(row('AC4-end-and-metadata', end.body?.status === 'ended' && endAgain.body?.status === 'ended'
      && afterEnd.status === 409 && afterEnd.body?.code === 'CALL_NOT_ACTIVE' && stored.endReason === 'hangup' && stored.endedBy === b.userId && !!stored.answeredAt && !!stored.endedAt
      && hist.body?.items?.[0]?.id === callId && hist.body.items[0].direction === 'outgoing',
    `end=${end.body?.status} again=${endAgain.status} afterEnd=${afterEnd.body?.code} stored=${stored.status}/${stored.endReason}`));

    // AC5 decline / cancel go to the right person only.
    const d1 = await call(baseUrl, 'POST', '/video/calls', { token: a.token, body: { conversationId, mode: 'audio' } });
    const callerDecline = await call(baseUrl, 'POST', `/video/calls/${d1.body?.call?.id}/decline`, { token: a.token });
    const calleeDecline = await call(baseUrl, 'POST', `/video/calls/${d1.body?.call?.id}/decline`, { token: b.token });
    const d2 = await call(baseUrl, 'POST', '/video/calls', { token: a.token, body: { conversationId } });
    const calleeCancel = await call(baseUrl, 'POST', `/video/calls/${d2.body?.call?.id}/cancel`, { token: b.token });
    const callerCancel = await call(baseUrl, 'POST', `/video/calls/${d2.body?.call?.id}/cancel`, { token: a.token });
    out.push(row('AC5-decline-cancel', d1.body?.call?.mode === 'audio' && callerDecline.status === 403 && calleeDecline.body?.status === 'declined'
      && calleeCancel.status === 403 && callerCancel.body?.status === 'cancelled',
    `callerDecline=${callerDecline.status} calleeDecline=${calleeDecline.body?.status} calleeCancel=${calleeCancel.status} callerCancel=${callerCancel.body?.status}`));

    // AC6 an unanswered call stops ringing and shows as missed; a new call can then be placed.
    const m1 = await call(baseUrl, 'POST', '/video/calls', { token: a.token, body: { conversationId } });
    await db(`update "VideoCalls" set "createdAt" = now() - interval '2 minutes' where id=$1`, [m1.body?.call?.id]);
    const quiet = await call(baseUrl, 'GET', '/video/calls/incoming', { token: b.token });
    const missed = await call(baseUrl, 'GET', `/video/calls/${m1.body?.call?.id}`, { token: a.token });
    const m2 = await call(baseUrl, 'POST', '/video/calls', { token: a.token, body: { conversationId } });
    out.push(row('AC6-missed-then-new-call', quiet.body?.items?.length === 0 && missed.body?.status === 'missed' && m2.status === 201,
      `incoming=${quiet.body?.items?.length} status=${missed.body?.status} new=${m2.status}`));

    // AC7 report in a call: the call ends and a high-priority report carries the call metadata.
    await call(baseUrl, 'POST', `/video/calls/${m2.body?.call?.id}/accept`, { token: b.token });
    const rep = await call(baseUrl, 'POST', `/video/calls/${m2.body?.call?.id}/report`, { token: b.token, body: { reasonCode: 'harassment', details: 'Inappropriate behaviour on the call.' } });
    const repRow = (await db(`select "reporterId","targetUserId",priority,"reasonCode",evidence from "Reports" where id=$1`, [rep.body?.reportId])).rows[0];
    const endedBy = (await db(`select status,"endReason" from "VideoCalls" where id=$1`, [m2.body?.call?.id])).rows[0];
    out.push(row('AC7-report-in-call', rep.status === 201 && rep.body?.callEnded === true && repRow?.reporterId === b.userId && repRow?.targetUserId === a.userId
      && repRow?.priority === 'high' && repRow?.evidence?.call?.id === m2.body?.call?.id && repRow?.evidence?.call?.mode === 'video' && endedBy.endReason === 'reported',
    `report=${rep.status} priority=${repRow?.priority} evidence=${JSON.stringify(repRow?.evidence?.call && Object.keys(repRow.evidence.call))} call=${endedBy.status}/${endedBy.endReason}`));

    // AC8 a block stops calls and token refresh immediately.
    const live = await call(baseUrl, 'POST', '/video/calls', { token: a.token, body: { conversationId } });
    await call(baseUrl, 'POST', `/video/calls/${live.body?.call?.id}/accept`, { token: b.token });
    await db(`insert into "MemberBlocks"("blockerId","blockedId") values($1,$2)`, [b.userId, a.userId]);
    const blockedToken = await call(baseUrl, 'POST', `/video/calls/${live.body?.call?.id}/token`, { token: a.token });
    await call(baseUrl, 'POST', `/video/calls/${live.body?.call?.id}/end`, { token: b.token });
    const blockedStart = await call(baseUrl, 'POST', '/video/calls', { token: a.token, body: { conversationId } });
    await db(`delete from "MemberBlocks" where "blockerId"=$1 and "blockedId"=$2`, [b.userId, a.userId]);
    out.push(row('AC8-block-stops-calls', blockedToken.status === 403 && blockedToken.body?.details?.reason === 'unavailable' && blockedStart.status !== 201,
      `token=${blockedToken.status} start=${blockedStart.status}`));

    // ---------- live events ----------
    const evOff = await call(baseUrl, 'GET', '/events', { token: a.token });
    const soon = new Date(Date.now() + 3 * 3600_000).toISOString();
    const pastEvent = await call(baseUrl, 'POST', '/admin/events', { token: A, body: { title: 'Old meetup', startsAt: new Date(Date.now() - 3600_000).toISOString() } });
    const memberCreate = await call(baseUrl, 'POST', '/admin/events', { token: a.token, body: { title: 'Nope', startsAt: soon } });
    const created = await call(baseUrl, 'POST', '/admin/events', { token: A, body: { title: 'Gujarat evening meetup', description: 'An introductory video meetup.', startsAt: soon, durationMinutes: 60, capacity: 2 } });
    const eventId = created.body?.id; eventIds.push(eventId);
    const regOff = await call(baseUrl, 'POST', `/events/${eventId}/register`, { token: a.token });
    out.push(row('AC9-events-off-and-admin-create', evOff.body?.enabled === false && evOff.body?.items?.length === 0 && pastEvent.body?.code === 'EVENT_IN_PAST'
      && [401, 403].includes(memberCreate.status) && created.status === 201 && regOff.status === 404 && regOff.body?.code === 'EVENTS_NOT_AVAILABLE',
    `list=${evOff.body?.enabled} past=${pastEvent.body?.code} member=${memberCreate.status} create=${created.status} register=${regOff.status}`));

    await setFlag('events.enabled', true);

    // AC10 registration is opt-in and capped; withdrawing frees a place; a removed member cannot return.
    const listed = await call(baseUrl, 'GET', '/events', { token: a.token });
    const regA = await call(baseUrl, 'POST', `/events/${eventId}/register`, { token: a.token });
    const regAagain = await call(baseUrl, 'POST', `/events/${eventId}/register`, { token: a.token });
    const regB = await call(baseUrl, 'POST', `/events/${eventId}/register`, { token: b.token });
    const regC = await call(baseUrl, 'POST', `/events/${eventId}/register`, { token: c.token });
    await call(baseUrl, 'DELETE', `/events/${eventId}/register`, { token: b.token });
    const regC2 = await call(baseUrl, 'POST', `/events/${eventId}/register`, { token: c.token });
    const mine = (await call(baseUrl, 'GET', '/events', { token: a.token })).body?.items?.find((e) => e.id === eventId);
    out.push(row('AC10-registration-and-capacity', listed.body?.items?.some((e) => e.id === eventId && e.registeredByMe === false) && regA.body?.registered === true
      && regAagain.status < 300 && regB.body?.registered === true && regC.status === 409 && regC.body?.code === 'EVENT_FULL' && regC2.body?.registered === true
      && mine?.registered === 2 && mine?.registeredByMe === true,
    `listed=${listed.body?.items?.length} full=${regC.body?.code} afterWithdraw=${regC2.status} registered=${mine?.registered}`));

    // AC11 the gallery shows only registered, approved, unblocked members and only safe fields.
    const galleryA = await call(baseUrl, 'GET', `/events/${eventId}/gallery`, { token: a.token });
    const outsiderGallery = await call(baseUrl, 'GET', `/events/${eventId}/gallery`, { token: b.token });
    const keys = galleryA.body?.items?.[0] ? Object.keys(galleryA.body.items[0]).sort().join(',') : '';
    await db(`insert into "MemberBlocks"("blockerId","blockedId") values($1,$2)`, [c.userId, a.userId]);
    const galleryBlocked = await call(baseUrl, 'GET', `/events/${eventId}/gallery`, { token: a.token });
    await db(`delete from "MemberBlocks" where "blockerId"=$1 and "blockedId"=$2`, [c.userId, a.userId]);
    out.push(row('AC11-moderated-gallery', galleryA.body?.items?.length === 1 && galleryA.body.items[0].profileRef === c.ref && galleryA.body.items[0].firstName === 'Vikram'
      && keys === 'age,city,firstName,profileRef' && outsiderGallery.status === 404 && galleryBlocked.body?.items?.length === 0,
    `items=${galleryA.body?.items?.length} keys=${keys} withdrawn=${outsiderGallery.status} blocked=${galleryBlocked.body?.items?.length}`));

    // AC12 joining is only possible in the window; the host can mute (listen-only token) and remove.
    const tooEarly = await call(baseUrl, 'POST', `/events/${eventId}/token`, { token: a.token });
    await call(baseUrl, 'PATCH', `/admin/events/${eventId}`, { token: A, body: { startsAt: new Date(Date.now() + 5 * 60_000).toISOString() } });
    const open = await call(baseUrl, 'POST', `/events/${eventId}/token`, { token: a.token });
    const mute = await call(baseUrl, 'POST', `/admin/events/${eventId}/participants/${a.userId}/mute`, { token: A, body: {} });
    const muted = await call(baseUrl, 'POST', `/events/${eventId}/token`, { token: a.token });
    await call(baseUrl, 'POST', `/admin/events/${eventId}/participants/${a.userId}/mute`, { token: A, body: { muted: false } });
    const unmuted = await call(baseUrl, 'POST', `/events/${eventId}/token`, { token: a.token });
    const remove = await call(baseUrl, 'POST', `/admin/events/${eventId}/participants/${c.userId}/remove`, { token: A });
    const removedToken = await call(baseUrl, 'POST', `/events/${eventId}/token`, { token: c.token });
    const reRegister = await call(baseUrl, 'POST', `/events/${eventId}/register`, { token: c.token });
    out.push(row('AC12-window-mute-remove', tooEarly.status === 409 && tooEarly.body?.code === 'EVENT_NOT_OPEN' && open.status === 200 && open.body?.canPublish === true
      && mute.body?.action === 'mute' && muted.body?.canPublish === false && unmuted.body?.canPublish === true && remove.body?.action === 'remove'
      && removedToken.status === 404 && reRegister.status === 403,
    `early=${tooEarly.body?.code} open=${open.status} muted=${muted.body?.canPublish} unmuted=${unmuted.body?.canPublish} removed=${removedToken.status} again=${reRegister.status}`));

    // AC13 a participant report becomes a high-priority report with the event; admins see it with an audit trail.
    await call(baseUrl, 'POST', `/events/${eventId}/register`, { token: b.token });
    const strangerReport = await call(baseUrl, 'POST', `/events/${eventId}/report`, { token: c.token, body: { profileRef: a.ref, reasonCode: 'harassment' } });
    const rep2 = await call(baseUrl, 'POST', `/events/${eventId}/report`, { token: b.token, body: { profileRef: a.ref, reasonCode: 'inappropriatePhoto', details: 'Offensive image shown.' } });
    const self = await call(baseUrl, 'POST', `/events/${eventId}/report`, { token: b.token, body: { profileRef: b.ref, reasonCode: 'spam' } });
    const rrow = (await db(`select "reporterId","targetUserId",priority,evidence from "Reports" where id=$1`, [rep2.body?.reportId])).rows[0];
    const detail = await call(baseUrl, 'GET', `/admin/events/${eventId}`, { token: A });
    const audit = (await db(`select action from "AdminAuditLog" where "adminId"=$1`, [adminId])).rows.map((r) => r.action);
    out.push(row('AC13-report-and-audit', strangerReport.status === 404 && rep2.status === 201 && self.status === 404 && rrow?.priority === 'high' && rrow?.targetUserId === a.userId
      && rrow?.evidence?.event?.id === eventId && detail.body?.reports?.length === 1 && detail.body?.participants?.some((p) => p.userId === c.userId && p.status === 'removed')
      && ['EVENT_CREATED', 'EVENT_UPDATED', 'EVENT_PARTICIPANT_MUTE', 'EVENT_PARTICIPANT_REMOVE'].every((x) => audit.includes(x)),
    `stranger=${strangerReport.status} report=${rep2.status} self=${self.status} reports=${detail.body?.reports?.length} audit=${[...new Set(audit)]}`));
  } finally {
    for (const f of FLAGS) await setFlag(f, flagsBefore[f]);
    await db(`delete from "AdminAuditLog" where "adminId"=$1`, [adminId]);
    await db(`delete from "Users" where id=$1`, [adminId]);
  }
  return out;
}
