/**
 * Phase 2 story 5 - real-time chat over real Socket.io connections + real PostgreSQL:
 * authenticated handshake, persist-before-ack, live delivery to both members' devices,
 * read receipts, throttled typing that reaches only the other participant, presence,
 * REST-sent messages pushed live, status events, and reconnect catch-up with no loss
 * or duplicates. Executed against the disposable test database via npm --prefix Backend run test:api.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'Phase 2 story 5 - real-time chat';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { io } = createRequire(path.join(ROOT, 'UserWeb', 'package.json'))('socket.io-client');
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

/** A socket plus a log of every event it receives. */
function connect(origin, token) {
  const socket = io(origin, { path: '/api/v1/socket.io', auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  const log = [];
  for (const type of ['message:new', 'message:read', 'message:deleted', 'conversation:status', 'typing', 'presence', 'auth:error']) {
    socket.on(type, (payload) => log.push({ type, ...payload }));
  }
  const ready = new Promise((resolve) => {
    socket.once('connect', () => setTimeout(() => resolve(true), 150));
    socket.once('disconnect', () => resolve(false));
    socket.once('connect_error', () => resolve(false));
  });
  return { socket, log, ready, of: (type) => log.filter((e) => e.type === type) };
}

const emit = (socket, event, body) => new Promise((resolve) => socket.timeout(5000).emit(event, body, (err, ack) => resolve(err ? { ok: false, code: 'TIMEOUT' } : ack)));
const waitFor = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(40); }
  return fn();
};

export async function run({ baseUrl, database }) {
  const out = [];
  const origin = new URL(baseUrl).origin;
  const db = (s, p) => database.query(s, p);
  const sockets = [];
  const open = (token) => { const c = connect(origin, token); sockets.push(c.socket); return c; };

  async function member(gender) {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: `Live ${gender} Person`, email: `rt${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender, language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${reg.text.slice(0, 200)}`);
    const userId = reg.body.userId;
    await db(`update "Users" set "profileReviewStatus"='approved',"accountStatus"='active' where id=$1`, [userId]);
    let p = await db(`select id, "profileRef" from "Profiles" where "userId"=$1`, [userId]);
    if (!p.rows[0]) p = await db(`insert into "Profiles"("userId","profileUid") values($1,$2) returning id, "profileRef"`, [userId, `R${randomInt(100000000, 999999999)}${randomInt(10, 99)}`]);
    return { token, userId, profileRef: p.rows[0].profileRef };
  }

  try {
    const A = await member('male');
    const B = await member('female');
    const C = await member('female');
    await db(`insert into "Interests"("senderId","receiverId",status,"respondedAt") values($1,$2,'accepted',now())`, [A.userId, B.userId]);
    const conv = (await call(baseUrl, 'POST', '/chat/conversations', { token: A.token, body: { profileRef: B.profileRef } })).body.id;

    // AC1 handshake: no token, a garbage token and a revoked session are refused; a valid token connects.
    const none = open(undefined);
    const garbage = open('not-a-jwt');
    const revoked = await member('male');
    await call(baseUrl, 'POST', '/account/logout-all', { token: revoked.token, body: {} });
    const old = open(revoked.token);
    const okA = open(A.token);
    const [noneOk, garbageOk, oldOk, aOk] = await Promise.all([none.ready, garbage.ready, old.ready, okA.ready]);
    out.push(row('AC1-handshake-authenticated', noneOk === false && garbageOk === false && oldOk === false && aOk === true && okA.socket.connected,
      `no token ${noneOk}, garbage ${garbageOk}, revoked session ${oldOk}, valid ${aOk}`));

    // AC2 persist before ack, live delivery to the recipient and the sender's other device.
    const bSock = open(B.token);
    const aSecond = open(A.token);
    await Promise.all([bSock.ready, aSecond.ready]);
    const cid = randomUUID();
    const ack = await emit(okA.socket, 'message:send', { conversationId: conv, clientMessageId: cid, content: 'Hello live' });
    const stored = await db(`select id from "Messages" where "senderId"=$1 and "clientMessageId"=$2`, [A.userId, cid]);
    out.push(row('AC2-persisted-before-ack', ack.ok === true && ack.replayed === false && ack.message?.content === 'Hello live' && stored.rows.length === 1 && stored.rows[0].id === ack.message.id,
      `ack ${JSON.stringify({ ok: ack.ok, replayed: ack.replayed })}, stored rows ${stored.rows.length}`));
    const gotB = await waitFor(() => bSock.of('message:new')[0]);
    const gotA2 = await waitFor(() => aSecond.of('message:new')[0]);
    out.push(row('AC2-live-delivery-both-members-devices', gotB?.message?.id === ack.message.id && gotB.message.content === 'Hello live' && gotB.message.mine === false && gotA2?.message?.id === ack.message.id,
      `B got ${gotB?.message?.id === ack.message.id}, sender's other device got ${gotA2?.message?.id === ack.message.id}`));
    const replay = await emit(okA.socket, 'message:send', { conversationId: conv, clientMessageId: cid, content: 'Hello live' });
    await sleep(200);
    out.push(row('AC2-retry-same-client-id-no-duplicate', replay.ok && replay.replayed === true && replay.message.id === ack.message.id && bSock.of('message:new').length === 1,
      `replayed ${replay.replayed}, B events ${bSock.of('message:new').length}`));

    // AC3 errors come back through the ack, never as a stored message.
    const abuse = await emit(okA.socket, 'message:send', { conversationId: conv, clientMessageId: randomUUID(), content: 'you are a bitch' });
    const contact = await emit(okA.socket, 'message:send', { conversationId: conv, clientMessageId: randomUUID(), content: 'mail me a@b.com' });
    const malformed = await emit(okA.socket, 'message:send', { conversationId: conv, clientMessageId: 'x', content: 'hi' });
    const foreign = open(C.token);
    await foreign.ready;
    const foreignSend = await emit(foreign.socket, 'message:send', { conversationId: conv, clientMessageId: randomUUID(), content: 'hi' });
    out.push(row('AC3-ack-errors', abuse.code === 'MESSAGE_BLOCKED' && contact.code === 'CONTACT_CONFIRMATION_REQUIRED' && contact.details?.kinds?.includes('email') && malformed.code === 'VALIDATION_ERROR' && foreignSend.code === 'CONVERSATION_NOT_FOUND',
      `abuse ${abuse.code}, contact ${contact.code}, malformed ${malformed.code}, non-participant ${foreignSend.code}`));

    // AC4 read receipts reach the sender's devices.
    const read = await emit(bSock.socket, 'message:read', { conversationId: conv });
    const gotRead = await waitFor(() => okA.of('message:read')[0]);
    const gotRead2 = await waitFor(() => aSecond.of('message:read')[0]);
    out.push(row('AC4-read-receipt-live', read.ok && read.updated === 1 && gotRead?.readerId === B.userId && !!gotRead2,
      `read ${JSON.stringify(read)}, A ${!!gotRead}, A2 ${!!gotRead2}`));

    // AC5 typing: relayed once per 3s, only to the other participant, never to outsiders or the sender.
    await emit(okA.socket, 'typing:start', { conversationId: conv });
    await emit(okA.socket, 'typing:start', { conversationId: conv });
    await emit(okA.socket, 'typing:start', { conversationId: conv });
    await sleep(300);
    const typed = bSock.of('typing');
    await emit(okA.socket, 'typing:stop', { conversationId: conv });
    await waitFor(() => bSock.of('typing').length >= 2);
    const outsiderTyping = await emit(foreign.socket, 'typing:start', { conversationId: conv });
    await sleep(200);
    out.push(row('AC5-typing-throttled-and-private', typed.length === 1 && typed[0].typing === true && bSock.of('typing').at(-1)?.typing === false
      && okA.of('typing').length === 0 && foreign.of('typing').length === 0 && outsiderTyping.code === 'CONVERSATION_NOT_FOUND',
      `B typing events after 3 starts ${typed.length}, after stop ${bSock.of('typing').length}, sender got ${okA.of('typing').length}, outsider got ${foreign.of('typing').length}, outsider emit ${outsiderTyping.code}`));

    // AC6 isolation: the outsider received nothing of this conversation.
    out.push(row('AC6-no-leak-to-non-participants', foreign.log.filter((e) => e.type !== 'presence').length === 0,
      `outsider events ${JSON.stringify(foreign.log.map((e) => e.type))}`));

    // AC7 presence: online to the partner of an active conversation, offline on the last socket closing.
    const pres = await emit(okA.socket, 'presence:get', { conversationId: conv });
    const presOut = await emit(foreign.socket, 'presence:get', { conversationId: conv });
    const before = bSock.of('presence').length;
    aSecond.socket.disconnect();
    await sleep(300);
    const stillOnline = bSock.of('presence').length === before;
    okA.socket.disconnect();
    const offline = await waitFor(() => bSock.of('presence').find((e) => e.online === false));
    const bPres = await emit(bSock.socket, 'presence:get', { conversationId: conv });
    out.push(row('AC7-presence-online-offline-privacy', stillOnline && offline?.conversationId === conv && bPres.ok === true && bPres.online === false && presOut.code === 'CONVERSATION_NOT_FOUND' && pres.ok === true && pres.online === true && !('lastSeen' in (offline ?? {})),
      `A sees B online ${pres.online}, one device closed -> no event ${stillOnline}, last device closed -> offline event ${!!offline}, B sees A online ${bPres.online}, outsider ${presOut.code}, lastSeen exposed ${'lastSeen' in (offline ?? {})}`));

    // AC8 reconnect catch-up: messages sent while B is offline arrive exactly once, in order, via the REST cursor.
    const anchor = (await call(baseUrl, 'GET', `/chat/conversations/${conv}/messages`, { token: B.token })).body.items.at(-1).id;
    bSock.socket.disconnect();
    await sleep(200);
    const sent = [];
    for (const text of ['one', 'two', 'three']) {
      const r = await call(baseUrl, 'POST', `/chat/conversations/${conv}/messages`, { token: A.token, body: { clientMessageId: randomUUID(), content: text } });
      sent.push(r.body.id);
    }
    const bAgain = open(B.token);
    await bAgain.ready;
    const missed = (await call(baseUrl, 'GET', `/chat/conversations/${conv}/messages?after=${anchor}`, { token: B.token })).body.items;
    const again = (await call(baseUrl, 'GET', `/chat/conversations/${conv}/messages?after=${missed.at(-1).id}`, { token: B.token })).body.items;
    out.push(row('AC8-reconnect-no-loss-no-duplicates', JSON.stringify(missed.map((m) => m.id)) === JSON.stringify(sent) && again.length === 0 && bAgain.of('message:new').length === 0,
      `missed ${missed.length} in order ${JSON.stringify(missed.map((m) => m.id)) === JSON.stringify(sent)}, next page ${again.length}`));

    // AC9 a REST send is pushed live to a connected socket (one source of truth).
    const restId = randomUUID();
    await call(baseUrl, 'POST', `/chat/conversations/${conv}/messages`, { token: A.token, body: { clientMessageId: restId, content: 'via rest' } });
    const live = await waitFor(() => bAgain.of('message:new').find((e) => e.message.content === 'via rest'));
    out.push(row('AC9-rest-send-pushed-live', !!live && live.message.clientMessageId === null, `delivered ${!!live}`));

    // AC10 deletes and status changes are live: delete -> message:deleted, report -> frozen, send then refused in the ack.
    const toDelete = sent[0];
    await call(baseUrl, 'DELETE', `/chat/messages/${toDelete}`, { token: A.token });
    const deleted = await waitFor(() => bAgain.of('message:deleted').find((e) => e.messageId === toDelete));
    await call(baseUrl, 'POST', `/chat/conversations/${conv}/report`, { token: B.token, body: { reasonCode: 'spam' } });
    const frozen = await waitFor(() => bAgain.of('conversation:status').find((e) => e.status === 'frozen'));
    const refused = await emit(bAgain.socket, 'message:send', { conversationId: conv, clientMessageId: randomUUID(), content: 'still there?' });
    out.push(row('AC10-delete-and-freeze-live', !!deleted && !!frozen && refused.code === 'CONVERSATION_FROZEN',
      `deleted event ${!!deleted}, frozen event ${!!frozen}, send after freeze ${refused.code}`));

    // AC11 a socket that floods is slowed, then closed, and another socket of the same member is not affected.
    const flooder = open(A.token);
    const calm = open(A.token);
    await Promise.all([flooder.ready, calm.ready]);
    const burst = [];
    for (let i = 0; i < 33; i++) burst.push(await emit(flooder.socket, 'presence:get', { conversationId: conv }));
    const allowed = burst.filter((r) => r.code !== 'RATE_LIMITED' && r.code !== 'TIMEOUT').length;
    const limited = burst.filter((r) => r.code === 'RATE_LIMITED');
    const closed = await waitFor(() => flooder.socket.disconnected);
    const stillFine = await emit(calm.socket, 'presence:get', { conversationId: conv });
    out.push(row('AC11-socket-flood-limited', allowed === 30 && limited.length === 2 && limited.every((r) => r.retryAfter >= 1) && closed === true && stillFine.code !== 'RATE_LIMITED' && stillFine.code !== 'TIMEOUT',
      `of 33 rapid events ${allowed} were handled and ${limited.length} refused (retryAfter ${limited[0]?.retryAfter}s), the third strike closes the socket: closed ${closed}, same member's other socket ${stillFine.code ?? 'still works'}`));
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
  return out;
}
