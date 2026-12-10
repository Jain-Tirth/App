/**
 * Phase 2 story 3 - Web Push subscriptions and push/SMS queueing over HTTP + real PostgreSQL.
 * The test API runs PUSH_PROVIDER=dev and SMS_PROVIDER=dev (nothing leaves the machine).
 * Executed against the disposable test database via npm --prefix Backend run test:api.
 */
import { createECDH, randomUUID } from 'node:crypto';

export const name = 'Phase 2 story 3 - web push and SMS fallback';
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });
const b64u = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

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
    fullName: 'Push Subject', email: `pu${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
    profileCreatedBy: 'myself', gender: 'male', language: 'en',
    consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
  } });
  const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
  const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
  if (!token) throw new Error(`no member token: ${reg.text.slice(0, 200)} ${ver.text.slice(0, 200)}`);
  return { token, userId: reg.body.userId };
}

function browserKeys() {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  return { p256dh: b64u(ua.getPublicKey()), auth: b64u(Buffer.alloc(16, 3)) };
}

async function deliveryChannels(database, userId, code) {
  const r = await database.query(
    `select d.channel from "NotificationDeliveries" d join "Notifications" n on n.id = d."notificationId"
      where n."userId"=$1 and n.code=$2 order by d.channel`, [userId, code]);
  return r.rows.map((x) => x.channel).join(',');
}

export async function run({ baseUrl, database }) {
  const out = [];

  const m = await registerMember(baseUrl, database);
  const other = await registerMember(baseUrl, database);

  // AC1 config: a VAPID public key browsers can subscribe with.
  const cfg = await call(baseUrl, 'GET', '/push/config', { token: m.token });
  const keyBytes = cfg.body?.publicKey ? Buffer.from(cfg.body.publicKey.replace(/-/g, '+').replace(/_/g, '/'), 'base64') : Buffer.alloc(0);
  out.push(row('AC1-push-config-vapid-key', cfg.status === 200 && cfg.body.enabled === true && keyBytes.length === 65 && keyBytes[0] === 4,
    `status ${cfg.status}, enabled ${cfg.body?.enabled}, key bytes ${keyBytes.length}`));
  const anon = await call(baseUrl, 'GET', '/push/config');
  out.push(row('AC1-push-config-needs-auth', anon.status === 401, `anon ${anon.status}`));

  // AC2 subscribe: allowlisted endpoint stored; foreign host and bad keys refused (SSRF guard).
  const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${randomUUID()}`;
  const keys = browserKeys();
  const sub = await call(baseUrl, 'POST', '/push/subscriptions', { token: m.token, body: { endpoint, keys } });
  const stored = await database.query('select "userId", "revokedAt" from "PushSubscriptions" where endpoint=$1', [endpoint]);
  out.push(row('AC2-subscribe-stores-row', sub.status === 201 && stored.rows[0]?.userId === m.userId && stored.rows[0]?.revokedAt === null,
    `status ${sub.status}, owner ok ${stored.rows[0]?.userId === m.userId}`));
  const evil = [];
  for (const bad of ['http://fcm.googleapis.com/x', 'https://169.254.169.254/latest', 'https://evil.example/push', 'https://fcm.googleapis.com.evil.example/x', 'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x']) {
    const r = await call(baseUrl, 'POST', '/push/subscriptions', { token: m.token, body: { endpoint: bad, keys } });
    evil.push(`${r.status}:${r.body?.code}`);
  }
  out.push(row('AC2-foreign-endpoints-refused', evil.every((e) => e === '400:PUSH_ENDPOINT_NOT_ALLOWED'), evil.join(' ')));
  const badKeys = await call(baseUrl, 'POST', '/push/subscriptions', { token: m.token, body: { endpoint, keys: { p256dh: 'AAAA', auth: keys.auth } } });
  const extra = await call(baseUrl, 'POST', '/push/subscriptions', { token: m.token, body: { endpoint, keys, expirationTime: null, sneaky: 1 } });
  out.push(row('AC2-invalid-keys-and-unknown-fields', badKeys.status === 400 && badKeys.body?.code === 'VALIDATION_ERROR' && extra.status === 400,
    `bad keys ${badKeys.status} ${badKeys.body?.code}, unknown field ${extra.status}`));

  // AC3 queueing: with a subscription, a critical event queues email+push; a non-critical one email+push; no SMS.
  // Emit through a real path: a deletion schedule (critical, mandatory) for a subscribed and an unsubscribed member.
  const withPush = await registerMember(baseUrl, database);
  const withoutPush = await registerMember(baseUrl, database);
  await call(baseUrl, 'POST', '/push/subscriptions', { token: withPush.token, body: { endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${randomUUID()}`, keys: browserKeys() } });
  const delM = await call(baseUrl, 'POST', '/account/delete-request', { token: withPush.token, body: { password: 'Secret123' } });
  const delO = await call(baseUrl, 'POST', '/account/delete-request', { token: withoutPush.token, body: { password: 'Secret123' } });
  const mChannels = await deliveryChannels(database, withPush.userId, 'account.deletion_scheduled');
  const oChannels = await deliveryChannels(database, withoutPush.userId, 'account.deletion_scheduled');
  out.push(row('AC3-critical-with-push-no-sms', delM.status === 202 && mChannels === 'email,push', `delete ${delM.status}, channels ${mChannels}`));
  out.push(row('AC3-critical-without-push-goes-sms', delO.status === 202 && oChannels === 'email,sms', `delete ${delO.status}, channels ${oChannels}`));

  // AC4 unsubscribe: only the caller's own row; afterwards nothing new is queued on push.
  const foreign = await call(baseUrl, 'DELETE', '/push/subscriptions', { token: other.token, body: { endpoint } });
  const still = await database.query('select "revokedAt" from "PushSubscriptions" where endpoint=$1', [endpoint]);
  const mine = await call(baseUrl, 'DELETE', '/push/subscriptions', { token: m.token, body: { endpoint } });
  const gone = await database.query('select "revokedAt" from "PushSubscriptions" where endpoint=$1', [endpoint]);
  out.push(row('AC4-unsubscribe-own-only', foreign.status === 204 && still.rows[0]?.revokedAt === null && mine.status === 204 && gone.rows[0]?.revokedAt !== null,
    `other ${foreign.status} (row untouched ${still.rows[0]?.revokedAt === null}), mine ${mine.status} revoked ${gone.rows[0]?.revokedAt !== null}`));

  // AC5 same browser, new account: the endpoint moves to the latest subscriber.
  const endpoint2 = `https://updates.push.services.mozilla.com/wpush/v2/e2e-${randomUUID()}`;
  await call(baseUrl, 'POST', '/push/subscriptions', { token: m.token, body: { endpoint: endpoint2, keys } });
  const moved = await call(baseUrl, 'POST', '/push/subscriptions', { token: other.token, body: { endpoint: endpoint2, keys: browserKeys() } });
  const owner = await database.query('select "userId" from "PushSubscriptions" where endpoint=$1', [endpoint2]);
  out.push(row('AC5-endpoint-moves-to-new-account', moved.status === 201 && owner.rows[0]?.userId === other.userId && owner.rows.length === 1,
    `status ${moved.status}, rows ${owner.rows.length}, owner is other ${owner.rows[0]?.userId === other.userId}`));

  return out;
}
