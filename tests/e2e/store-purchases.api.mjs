/**
 * Phase 4 story 3: App Store / Google Play purchases (reported by RevenueCat) become Memberships. The webhook is
 * authenticated by a shared secret, deduplicated by event id, ignores stale events, and keeps access to the end of the
 * paid period after a cancellation. Whoever signs in with the account has the membership (restore by account).
 */
import { randomInt, randomUUID } from 'node:crypto';

export const name = 'Phase 4 story 3 - store purchases (RevenueCat)';
const SECRET = 'test-revenuecat-secret';
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence: String(evidence).slice(0, 700) });

async function call(baseUrl, method, p, { token, body, headers } = {}) {
  const r = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(headers ?? {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* raw */ }
  return { status: r.status, body: json };
}

async function registerMember(baseUrl, database) {
  const s = String(Date.now()).slice(-7) + randomInt(10, 99);
  const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
  const { rows: docs } = await database.query('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
  const reg = await call(baseUrl, 'POST', '/auth/register', {
    body: { fullName: 'Store Buyer', email: `sp${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber, profileCreatedBy: 'myself', gender: 'male', language: 'en', consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })) },
  });
  const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
  return { token: ver.body?.tokens?.accessToken ?? ver.body?.accessToken, userId: reg.body.userId };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const M = await registerMember(baseUrl, database);
  const tag = randomUUID().slice(0, 8);
  const plan = (await db(`select id from "Plans" where code = 'prime'`)).rows[0];
  const productApple = `prime_month_${tag}_ios`;
  const productGoogle = `prime_month_${tag}_android`;
  for (const [provider, product] of [['apple', productApple], ['google', productGoogle]]) {
    await db(`insert into "PlanPrices"("planId","currency","amountMinor","interval","durationDays",provider,"providerPriceId","isActive") values($1,'INR',49900,'month',30,$2,$3,false)`, [plan.id, provider, product]);
  }
  const hook = (event, { secret = SECRET, headers } = {}) => call(baseUrl, 'POST', '/billing/webhooks/revenuecat', { body: { event }, headers: { authorization: `Bearer ${secret}`, ...(headers ?? {}) } });
  const now = Date.now();
  const base = (over = {}) => ({ id: `evt-${randomUUID()}`, type: 'INITIAL_PURCHASE', app_user_id: M.userId, product_id: productApple, store: 'APP_STORE', original_transaction_id: `orig-${tag}-a`, purchased_at_ms: now, expiration_at_ms: now + 30 * 86_400_000, event_timestamp_ms: now, ...over });
  const planOf = async () => (await call(baseUrl, 'GET', '/entitlements/me', { token: M.token })).body;
  const memberships = async () => (await db(`select source, status, "endsAt", "providerSubscriptionId" from "Memberships" where "userId"=$1 order by "createdAt"`, [M.userId])).rows;

  // AC1 the shared secret is required.
  const noAuth = await call(baseUrl, 'POST', '/billing/webhooks/revenuecat', { body: { event: base() } });
  const wrong = await hook(base(), { secret: 'nope' });
  const bad = await call(baseUrl, 'POST', '/billing/webhooks/revenuecat', { body: { nothing: true }, headers: { authorization: `Bearer ${SECRET}` } });
  out.push(row('AC1-secret-required-body-validated', noAuth.status === 401 && wrong.status === 401 && bad.status === 400, `none ${noAuth.status}, wrong ${wrong.status}, malformed body ${bad.status}`));

  // AC2 a purchase makes an apple membership and the plan applies.
  const first = base({ id: `evt-first-${tag}` });
  const bought = await hook(first);
  const m1 = await memberships(); const e1 = await planOf();
  out.push(row('AC2-purchase-creates-membership', bought.body?.outcome === 'activated' && m1.length === 1 && m1[0].source === 'apple' && m1[0].status === 'active' && e1?.plan?.code === 'prime',
    `outcome ${bought.body?.outcome}, memberships ${JSON.stringify(m1.map((m) => [m.source, m.status]))}, plan ${e1?.plan?.code}`));

  // AC3 the same event twice does nothing; a renewal extends the one membership.
  const again = await hook(first);
  const renewEnds = now + 61 * 86_400_000;
  const renewed = await hook(base({ type: 'RENEWAL', expiration_at_ms: renewEnds, event_timestamp_ms: now + 1000 }));
  const m3 = await memberships();
  out.push(row('AC3-duplicate-ignored-renewal-extends', again.body?.outcome === 'duplicate' && renewed.body?.outcome === 'updated' && m3.length === 1 && Math.abs(new Date(m3[0].endsAt).getTime() - renewEnds) < 1000,
    `duplicate ${again.body?.outcome}, renewal ${renewed.body?.outcome}, memberships ${m3.length}, endsAt ${new Date(m3[0]?.endsAt).toISOString()}`));

  // AC4 an older event arriving late does not undo a newer one.
  const stale = await hook(base({ type: 'CANCELLATION', cancel_reason: 'UNSUBSCRIBE', event_timestamp_ms: now - 5000 }));
  const m4 = await memberships();
  out.push(row('AC4-stale-event-ignored', stale.body?.outcome === 'stale' && m4[0].status === 'active', `outcome ${stale.body?.outcome}, status ${m4[0].status}`));

  // AC5 cancelling keeps access to the end of the period; the expiry then ends it.
  const cancelled = await hook(base({ type: 'CANCELLATION', cancel_reason: 'UNSUBSCRIBE', event_timestamp_ms: now + 2000 }));
  const e5 = await planOf();
  const expired = await hook(base({ type: 'EXPIRATION', event_timestamp_ms: now + 3000 }));
  const e6 = await planOf();
  out.push(row('AC5-cancel-keeps-access-expiry-ends-it', cancelled.body?.outcome === 'cancelled' && e5?.plan?.code === 'prime' && expired.body?.outcome === 'expired' && e6?.plan?.code === 'free',
    `cancel ${cancelled.body?.outcome} (plan ${e5?.plan?.code}), expire ${expired.body?.outcome} (plan ${e6?.plan?.code})`));

  // AC6 a store refund (support) ends access at once; Google Play purchases are google memberships.
  const gSub = `orig-${tag}-g`;
  const g = await hook(base({ product_id: productGoogle, store: 'PLAY_STORE', original_transaction_id: gSub, event_timestamp_ms: now + 4000 }));
  const gRefund = await hook(base({ product_id: productGoogle, store: 'PLAY_STORE', original_transaction_id: gSub, type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT', event_timestamp_ms: now + 5000 }));
  const gRow = (await memberships()).find((m) => m.providerSubscriptionId === gSub);
  out.push(row('AC6-google-purchase-and-store-refund', g.body?.outcome === 'activated' && gRefund.body?.outcome === 'refunded' && gRow?.source === 'google' && gRow?.status === 'refunded',
    `google ${g.body?.outcome}, refund ${gRefund.body?.outcome}, row ${JSON.stringify([gRow?.source, gRow?.status])}`));

  // AC7 events that cannot be applied are answered, not retried forever: unknown product, unknown member, ignored type.
  const unknownProduct = await hook(base({ product_id: 'no_such_product', original_transaction_id: `orig-${tag}-x` }));
  const unknownUser = await hook(base({ app_user_id: '$RCAnonymousID:abc123', original_transaction_id: `orig-${tag}-y` }));
  const ignored = await hook(base({ type: 'TEST' }));
  out.push(row('AC7-unappliable-events-answered', unknownProduct.body?.outcome === 'unknown_product' && unknownUser.body?.outcome === 'unknown_user' && ignored.body?.outcome === 'ignored',
    `product ${unknownProduct.body?.outcome}, user ${unknownUser.body?.outcome}, type TEST ${ignored.body?.outcome}`));

  // AC8 a cancellation that arrives before its purchase is retried later (503) and then applies.
  const lateSub = `orig-${tag}-late`;
  const cancelFirst = base({ id: `evt-early-${tag}`, type: 'CANCELLATION', cancel_reason: 'UNSUBSCRIBE', original_transaction_id: lateSub, event_timestamp_ms: now + 7000 });
  const early = await hook(cancelFirst);
  await hook(base({ original_transaction_id: lateSub, event_timestamp_ms: now + 6000 }));
  const retried = await hook(cancelFirst);
  out.push(row('AC8-early-cancellation-retried-later', early.status === 503 && early.body?.code === 'WEBHOOK_RETRY_LATER' && retried.body?.outcome === 'cancelled',
    `before purchase ${early.status} ${early.body?.code}, retry after purchase ${retried.body?.outcome}`));

  await db(`delete from "Memberships" where "userId"=$1`, [M.userId]);
  await db(`delete from "PlanPrices" where "providerPriceId" in ($1,$2)`, [productApple, productGoogle]);
  return out;
}
