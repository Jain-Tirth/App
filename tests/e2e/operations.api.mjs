/**
 * Phase 2 story 10 - operations against a real API and PostgreSQL: feature flags, maintenance mode, minimum
 * version, support tickets, taxonomy and broadcasts. Everything that changes global state is put back.
 */
import { createRequire } from 'node:module';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'Phase 2 story 10 - operations';
const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });

async function call(baseUrl, method, p, { token, body, headers = {} } = {}) {
  const r = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* empty or not json */ }
  return { status: r.status, body: json, headers: r.headers };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const setting = async (key) => (await db(`select value from "AppSettings" where key=$1`, [key])).rows[0]?.value;
  const billingBefore = (await setting('billing.enabled')) ?? false;
  const maintenanceBefore = await setting('ops.maintenance');
  const minBefore = await setting('ops.minVersion');
  const primeBefore = (await db(`select entitlements from "Plans" where code='prime'`)).rows[0].entitlements;
  const setBilling = (on) => db(`insert into "AppSettings"(key,value) values('billing.enabled',$1::jsonb) on conflict (key) do update set value=$1::jsonb`, [JSON.stringify(on)]);
  const tag = String(Date.now()).slice(-6) + randomInt(10, 99);

  async function member() {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: 'Ops Person', email: `ops${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender: 'male', language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${JSON.stringify(reg.body).slice(0, 200)}`);
    await db(`update "Users" set "accountStatus"='active', "profileReviewStatus"='approved' where id=$1`, [reg.body.userId]);
    return { token, userId: reg.body.userId };
  }
  const adminEmail = `admin-ops${Date.now()}@example.test`;
  const adminId = randomUUID();
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Ops Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');

  try {
    await setBilling(false);
    const M = await member();

    // AC1 feature flags: validated, read by the public config, audited, removable.
    const flag = `beta.chat-${tag}`;
    const bad = await call(baseUrl, 'PUT', '/admin/operations/flags/Bad%20Key', { token: A, body: { enabled: true } });
    const on = await call(baseUrl, 'PUT', `/admin/operations/flags/${flag}`, { token: A, body: { enabled: true, description: 'Test flag' } });
    const config = await call(baseUrl, 'GET', '/app/config');
    const memberAdmin = await call(baseUrl, 'PUT', `/admin/operations/flags/${flag}`, { token: M.token, body: { enabled: false } });
    const anonAdmin = await call(baseUrl, 'GET', '/admin/operations/flags');
    await call(baseUrl, 'PUT', `/admin/operations/flags/${flag}`, { token: A, body: { enabled: false } });
    const off = await call(baseUrl, 'GET', '/app/config');
    const del = await call(baseUrl, 'DELETE', `/admin/operations/flags/${flag}`, { token: A });
    const delAgain = await call(baseUrl, 'DELETE', `/admin/operations/flags/${flag}`, { token: A });
    const afterDelete = await call(baseUrl, 'GET', '/app/config');
    out.push(row('AC1-feature-flags', bad.status === 400 && on.status === 200 && config.status === 200 && config.body.flags[flag] === true && off.body.flags[flag] === false && !(flag in afterDelete.body.flags)
      && memberAdmin.status === 403 && anonAdmin.status === 401 && del.status === 204 && delAgain.status === 404 && /max-age=\d+/.test(config.headers.get('cache-control') ?? ''),
      `bad key ${bad.status}, on ${on.status}, public config shows ${config.body?.flags?.[flag]}, off ${off.body?.flags?.[flag]}, deleted ${del.status} then ${delAgain.status}, member as admin ${memberAdmin.status}, anonymous ${anonAdmin.status}`));

    // AC2 maintenance mode: everyone is told, the team and payment webhooks still get through.
    const mOn = await call(baseUrl, 'PUT', '/admin/operations/maintenance', { token: A, body: { enabled: true, message: 'Back in ten minutes.' } });
    const blocked = await call(baseUrl, 'GET', '/discovery/recommendations', { token: M.token });
    const blockedLogin = await call(baseUrl, 'POST', '/auth/login', { body: { email: 'x@example.test', password: 'Secret123' } });
    const publicState = await call(baseUrl, 'GET', '/app/config');
    const teamStillIn = await call(baseUrl, 'GET', '/admin/operations/state', { token: A });
    const webhook = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { body: { event: 'x' }, headers: { 'x-razorpay-signature': 'nope' } });
    const mOff = await call(baseUrl, 'PUT', '/admin/operations/maintenance', { token: A, body: { enabled: false } });
    const back = await call(baseUrl, 'GET', '/discovery/recommendations', { token: M.token });
    out.push(row('AC2-maintenance-mode', mOn.status === 200 && blocked.status === 503 && blocked.body?.code === 'MAINTENANCE' && blocked.body?.message === 'Back in ten minutes.' && blocked.headers.get('retry-after') === '60'
      && blockedLogin.status === 503 && publicState.body?.maintenance?.enabled === true && teamStillIn.status === 200 && webhook.status !== 503 && mOff.status === 200 && back.status === 200,
      `on ${mOn.status}, member ${blocked.status} ${blocked.body?.code} retry-after ${blocked.headers.get('retry-after')}, login ${blockedLogin.status}, config shows ${publicState.body?.maintenance?.enabled}, admin ${teamStillIn.status}, webhook ${webhook.status}, after off ${back.status}`));

    // AC3 minimum version: only clients that say who they are can be told to update.
    const badVersion = await call(baseUrl, 'PUT', '/admin/operations/min-version', { token: A, body: { web: 'two' } });
    const setMin = await call(baseUrl, 'PUT', '/admin/operations/min-version', { token: A, body: { web: '2.0.0' } });
    const h = (platform, version) => ({ 'x-app-platform': platform, 'x-app-version': version });
    const old = await call(baseUrl, 'GET', '/discovery/recommendations', { token: M.token, headers: h('web', '1.9.9') });
    const oldTextOrder = await call(baseUrl, 'GET', '/discovery/recommendations', { token: M.token, headers: h('web', '1.10.0') });
    const current = await call(baseUrl, 'GET', '/discovery/recommendations', { token: M.token, headers: h('web', '2.0.0') });
    const unidentified = await call(baseUrl, 'GET', '/discovery/recommendations', { token: M.token });
    const otherPlatform = await call(baseUrl, 'GET', '/discovery/recommendations', { token: M.token, headers: h('android', '0.0.1') });
    const unreadable = await call(baseUrl, 'GET', '/discovery/recommendations', { token: M.token, headers: h('web', 'dev-build') });
    const configMin = await call(baseUrl, 'GET', '/app/config');
    out.push(row('AC3-minimum-version', badVersion.status === 400 && setMin.status === 200 && old.status === 426 && old.body?.code === 'UPGRADE_REQUIRED' && old.body?.details?.minimum === '2.0.0'
      && oldTextOrder.status === 426 && current.status === 200 && unidentified.status === 200 && otherPlatform.status === 200 && unreadable.status === 200 && configMin.body?.minVersion?.web === '2.0.0',
      `1.9.9 -> ${old.status} ${old.body?.code}, 1.10.0 -> ${oldTextOrder.status}, 2.0.0 -> ${current.status}, no headers ${unidentified.status}, android ${otherPlatform.status}, unreadable ${unreadable.status}`));
    await call(baseUrl, 'PUT', '/admin/operations/min-version', { token: A, body: { web: '0.0.0' } });

    // AC4 support tickets: caps, ownership, priority for members who pay, replies notify.
    await setBilling(true);
    await db(`update "Plans" set entitlements = entitlements || '["support.priority"]'::jsonb where code='prime' and not entitlements ? 'support.priority'`);
    const free = await member();
    const prime = await member();
    await db(`insert into "Memberships"("userId","planId","source","status","startsAt","endsAt") select $1, id, 'adminGrant', 'active', now() - interval '1 day', now() + interval '30 days' from "Plans" where code='prime'`, [prime.userId]);
    const t1 = await call(baseUrl, 'POST', '/support/tickets', { token: free.token, body: { category: 'account', subject: `Cannot log in ${tag}`, message: 'I forgot which email I used.' } });
    const t2 = await call(baseUrl, 'POST', '/support/tickets', { token: prime.token, body: { category: 'payment', subject: `Charged twice ${tag}`, message: 'My card was charged two times.' } });
    const tooShort = await call(baseUrl, 'POST', '/support/tickets', { token: free.token, body: { category: 'other', subject: 'x', message: 'y' } });
    const queue = await call(baseUrl, 'GET', '/admin/operations/support/tickets?limit=100', { token: A });
    const ids = (queue.body?.items ?? []).map((t) => t.id);
    const teamReply = await call(baseUrl, 'POST', `/admin/operations/support/tickets/${t1.body.id}/replies`, { token: A, body: { message: 'Please try your mobile number instead.' } });
    const mineAfter = await call(baseUrl, 'GET', `/support/tickets/${t1.body.id}`, { token: free.token });
    const notice = (await db(`select count(*)::int as n from "Notifications" where "userId"=$1 and code='support.reply'`, [free.userId])).rows[0].n;
    const stranger = await call(baseUrl, 'GET', `/support/tickets/${t1.body.id}`, { token: prime.token });
    const memberReply = await call(baseUrl, 'POST', `/support/tickets/${t1.body.id}/replies`, { token: free.token, body: { message: 'That worked, thank you.' } });
    const afterMember = await call(baseUrl, 'GET', `/support/tickets/${t1.body.id}`, { token: free.token });
    const closed = await call(baseUrl, 'POST', `/support/tickets/${t1.body.id}/close`, { token: free.token });
    const replyClosed = await call(baseUrl, 'POST', `/support/tickets/${t1.body.id}/replies`, { token: free.token, body: { message: 'One more thing.' } });
    for (let i = 0; i < 5; i++) await call(baseUrl, 'POST', '/support/tickets', { token: free.token, body: { category: 'other', subject: `Another question ${i}`, message: 'Just asking.' } });
    const capped = await call(baseUrl, 'POST', '/support/tickets', { token: free.token, body: { category: 'other', subject: 'One too many', message: 'Still asking.' } });
    out.push(row('AC4-support-tickets',
      t1.status === 201 && t1.body.priority === false && t2.status === 201 && t2.body.priority === true && tooShort.status === 400
      && ids.indexOf(t2.body.id) !== -1 && ids.indexOf(t2.body.id) < ids.indexOf(t1.body.id)
      && teamReply.status === 201 && teamReply.body.status === 'pending' && mineAfter.body.messages.length === 2 && mineAfter.body.messages[1].authorKind === 'admin' && notice === 1
      && stranger.status === 404 && memberReply.status === 201 && afterMember.body.status === 'open' && closed.status === 201 && replyClosed.status === 409 && replyClosed.body?.code === 'TICKET_CLOSED'
      && capped.status === 409 && capped.body?.code === 'TICKET_LIMIT',
      `free priority ${t1.body?.priority}, Prime priority ${t2.body?.priority}, queue puts Prime first ${ids.indexOf(t2.body?.id) < ids.indexOf(t1.body?.id)}, reply ${teamReply.status} -> ${teamReply.body?.status}, member notified ${notice}, other member ${stranger.status}, closed then reply ${replyClosed.status} ${replyClosed.body?.code}, sixth open ${capped.status} ${capped.body?.code}`));
    await db(`delete from "Memberships" where "userId"=$1`, [prime.userId]);
    await setBilling(false);

    // AC5 taxonomy.
    const value = `Testfaith${tag}`;
    const created = await call(baseUrl, 'POST', '/admin/operations/taxonomy', { token: A, body: { kind: 'religion', value, labels: { hi: 'परीक्षा', gu: 'કસોટી' }, sortOrder: 9999 } });
    const dup = await call(baseUrl, 'POST', '/admin/operations/taxonomy', { token: A, body: { kind: 'religion', value: value.toUpperCase() } });
    const badLabels = await call(baseUrl, 'POST', '/admin/operations/taxonomy', { token: A, body: { kind: 'religion', value: `${value}x`, labels: { english: 'no' } } });
    const listed = await call(baseUrl, 'GET', '/taxonomy/religion');
    const rename = await call(baseUrl, 'PATCH', `/admin/operations/taxonomy/${created.body?.id}`, { token: A, body: { value: 'Renamed' } });
    const off2 = await call(baseUrl, 'PATCH', `/admin/operations/taxonomy/${created.body?.id}`, { token: A, body: { isActive: false } });
    const listedOff = await call(baseUrl, 'GET', '/taxonomy/religion');
    const unknownKind = await call(baseUrl, 'GET', '/taxonomy/shoe-size');
    out.push(row('AC5-taxonomy', created.status === 201 && dup.status === 409 && badLabels.status === 400 && (listed.body?.items ?? []).some((i) => i.value === value && i.labels.hi === 'परीक्षा')
      && rename.status === 400 && off2.status === 200 && !(listedOff.body?.items ?? []).some((i) => i.value === value) && unknownKind.status === 404,
      `create ${created.status}, duplicate ${dup.status}, bad labels ${badLabels.status}, listed ${(listed.body?.items ?? []).length} values, rename ${rename.status}, switched off then hidden ${!(listedOff.body?.items ?? []).some((i) => i.value === value)}, unknown list ${unknownKind.status}`));

    // AC6 broadcast to the Prime segment: one notification each, counted, with a delivery breakdown.
    await setBilling(false);
    const b1 = await member();
    await db(`insert into "Memberships"("userId","planId","source","status","startsAt","endsAt") select $1, id, 'adminGrant', 'active', now() - interval '1 day', now() + interval '30 days' from "Plans" where code='prime'`, [b1.userId]);
    const memberBroadcast = await call(baseUrl, 'POST', '/admin/operations/broadcasts', { token: M.token, body: { title: 'Hi', message: 'Hello everyone', segment: 'all' } });
    const badSegment = await call(baseUrl, 'POST', '/admin/operations/broadcasts', { token: A, body: { title: 'Hello', message: 'Hello everyone', segment: 'nobody' } });
    const made = await call(baseUrl, 'POST', '/admin/operations/broadcasts', { token: A, body: { title: `Holiday hours ${tag}`, message: 'Support is closed on Diwali.', segment: 'prime' } });
    let detail;
    for (let i = 0; i < 60; i++) {
      detail = await call(baseUrl, 'GET', `/admin/operations/broadcasts/${made.body?.id}`, { token: A });
      if (detail.body?.status === 'sent' || detail.body?.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const notified = (await db(`select count(*)::int as n from "Notifications" where code='system.broadcast' and data->>'broadcastId'=$1`, [made.body?.id])).rows[0].n;
    const mine = (await db(`select title, body from "Notifications" where "userId"=$1 and code='system.broadcast' and data->>'broadcastId'=$2`, [b1.userId, made.body?.id])).rows[0];
    const freeGot = (await db(`select count(*)::int as n from "Notifications" where "userId"=$1 and code='system.broadcast'`, [M.userId])).rows[0].n;
    const smsQueued = (await db(`select count(*)::int as n from "NotificationDeliveries" d join "Notifications" n on n.id=d."notificationId" where n.code='system.broadcast' and n.data->>'broadcastId'=$1 and d.channel='sms'`, [made.body?.id])).rows[0].n;
    const list = await call(baseUrl, 'GET', '/admin/operations/broadcasts', { token: A });
    await db(`delete from "Memberships" where "userId"=$1`, [b1.userId]);
    out.push(row('AC6-broadcast', memberBroadcast.status === 403 && badSegment.status === 400 && made.status === 202 && detail?.body?.status === 'sent' && detail.body.sentCount === detail.body.recipientCount && notified === detail.body.recipientCount
      && detail.body.recipientCount >= 1 && mine?.title === `Holiday hours ${tag}` && freeGot === 0 && smsQueued === 0 && Array.isArray(detail.body.deliveries) && (list.body?.items ?? []).some((b) => b.id === made.body?.id),
      `member tries ${memberBroadcast.status}, bad segment ${badSegment.status}, create ${made.status} -> ${detail?.body?.status}, recipients ${detail?.body?.recipientCount}, notifications ${notified}, free member got ${freeGot}, SMS queued ${smsQueued}, delivery rows ${JSON.stringify(detail?.body?.deliveries)}`));

    // AC7 every team action is in the audit log under this admin.
    const actions = (await db(`select distinct action from "AdminAuditLog" where "adminId"=$1`, [adminId])).rows.map((r) => r.action).sort();
    const wanted = ['broadcast.create', 'ops.flag.delete', 'ops.flag.set', 'ops.maintenance.set', 'ops.minVersion.set', 'support.reply', 'taxonomy.create', 'taxonomy.update'];
    out.push(row('AC7-audited', wanted.every((a) => actions.includes(a)), `audited actions: ${actions.join(', ')}`));
  } finally {
    await db(`update "AppSettings" set value=$1::jsonb where key='billing.enabled'`, [JSON.stringify(billingBefore)]);
    if (maintenanceBefore) await db(`update "AppSettings" set value=$1::jsonb where key='ops.maintenance'`, [JSON.stringify(maintenanceBefore)]);
    if (minBefore) await db(`update "AppSettings" set value=$1::jsonb where key='ops.minVersion'`, [JSON.stringify(minBefore)]);
    await db(`update "Plans" set entitlements=$1::jsonb where code='prime'`, [JSON.stringify(primeBefore)]);
  }
  return out;
}
