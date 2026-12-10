/**
 * Phase 2 story 6 - orders, checkout verification, webhooks and idempotent membership activation
 * against a real API and PostgreSQL, using the fake payment provider (the same HMAC contract as Razorpay).
 * Billing is switched on and a price activated for the run and restored afterwards.
 */
import { createHmac, randomInt, randomUUID } from 'node:crypto';

export const name = 'Phase 2 story 6 - payments';
const SECRET = 'fake-payment-secret';
const hmac = (payload) => createHmac('sha256', SECRET).update(payload).digest('hex');
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });

async function call(baseUrl, method, p, { token, body, headers = {}, raw } = {}) {
  const r = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { ...(body || raw ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* raw */ }
  return { status: r.status, body: json, text };
}

const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const before = (await db(`select value from "AppSettings" where key='billing.enabled'`)).rows[0]?.value ?? false;

  async function member() {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: 'Pay Person', email: `pay${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender: 'male', language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${reg.text.slice(0, 200)}`);
    await db(`update "Users" set "accountStatus"='active' where id=$1`, [reg.body.userId]);
    return { token, userId: reg.body.userId };
  }
  const memberships = async (userId) => (await db(`select m.id, m."startsAt", m."endsAt", m.status, m."paymentOrderId", p.code from "Memberships" m join "Plans" p on p.id=m."planId" where m."userId"=$1 order by m."startsAt"`, [userId])).rows;
  const pay = (order, paymentId) => ({ orderId: order.orderId, providerPaymentId: paymentId, signature: hmac(`${order.providerOrderId}|${paymentId}`) });
  const hook = (type, order, paymentId, amount = order.amountMinor, eventId = randomUUID()) => {
    const raw = JSON.stringify({ event: type, payload: { payment: { entity: { id: paymentId, order_id: order.providerOrderId, amount, method: 'upi', status: type === 'payment.failed' ? 'failed' : 'captured' } } } });
    return { raw, headers: { 'x-razorpay-signature': hmac(raw), 'x-razorpay-event-id': eventId }, eventId };
  };

  const priceId = (await db(`select pp.id from "PlanPrices" pp join "Plans" p on p.id=pp."planId" where p.code='prime' and pp."durationDays"=30`)).rows[0].id;
  try {
    const A = await member();
    const B = await member();

    // AC1 billing off by default: no checkout is possible.
    await db(`insert into "AppSettings"(key,value) values('billing.enabled','false'::jsonb) on conflict (key) do update set value='false'::jsonb`);
    await db(`update "PlanPrices" set "isActive"=true where id=$1`, [priceId]);
    const off = await call(baseUrl, 'POST', '/billing/orders', { token: A.token, body: { planPriceId: priceId } });
    out.push(row('AC1-billing-disabled-blocks-checkout', off.status === 403 && off.body?.code === 'BILLING_DISABLED', `status ${off.status} ${off.body?.code}`));

    await db(`update "AppSettings" set value='true'::jsonb where key='billing.enabled'`);

    // AC2 orders: amount from the server, input strictly validated, reuse, inactive price refused.
    const anon = await call(baseUrl, 'POST', '/billing/orders', { body: { planPriceId: priceId } });
    const forged = await call(baseUrl, 'POST', '/billing/orders', { token: A.token, body: { planPriceId: priceId, amountMinor: 1 } });
    const badId = await call(baseUrl, 'POST', '/billing/orders', { token: A.token, body: { planPriceId: 'nope' } });
    const orderRes = await call(baseUrl, 'POST', '/billing/orders', { token: A.token, body: { planPriceId: priceId } });
    const order = orderRes.body;
    const again = await call(baseUrl, 'POST', '/billing/orders', { token: A.token, body: { planPriceId: priceId } });
    const stored = (await db(`select "amountMinor","baseMinor","taxMinor",status from "PaymentOrders" where id=$1`, [order.orderId])).rows[0];
    const inactive = (await db(`select pp.id from "PlanPrices" pp join "Plans" p on p.id=pp."planId" where p.code='prime' and pp."durationDays"=90`)).rows[0].id;
    const unsold = await call(baseUrl, 'POST', '/billing/orders', { token: A.token, body: { planPriceId: inactive } });
    out.push(row('AC2-order-server-priced-and-validated',
      anon.status === 401 && forged.status === 400 && badId.status === 400 && orderRes.status === 201 && order.amountMinor === 49900 && order.currency === 'INR'
      && stored.amountMinor === 49900 && stored.baseMinor + stored.taxMinor === 49900 && stored.status === 'created' && order.checkoutKey === 'fake_key_id'
      && again.body?.orderId === order.orderId && unsold.status === 404,
      `anon ${anon.status}, forged amount ${forged.status}, bad id ${badId.status}, created ${orderRes.status} amount ${order.amountMinor}, reuse same ${again.body?.orderId === order.orderId}, inactive price ${unsold.status}`));

    // AC3 checkout verification.
    const wrong = await call(baseUrl, 'POST', '/billing/verify', { token: A.token, body: { ...pay(order, `pay_A1_${RUN}`), signature: hmac('something else') } });
    const intruder = await call(baseUrl, 'POST', '/billing/verify', { token: B.token, body: pay(order, `pay_A1_${RUN}`) });
    const none = await memberships(A.userId);
    const good = await call(baseUrl, 'POST', '/billing/verify', { token: A.token, body: pay(order, `pay_A1_${RUN}`) });
    const replay = await call(baseUrl, 'POST', '/billing/verify', { token: A.token, body: pay(order, `pay_A1_${RUN}`) });
    const ms = await memberships(A.userId);
    const days = (ms[0]?.endsAt - ms[0]?.startsAt) / 86400000;
    const ent = await call(baseUrl, 'GET', '/entitlements/me', { token: A.token });
    const payRows = (await db(`select count(*)::int n from "Payments" where "orderId"=$1`, [order.orderId])).rows[0].n;
    out.push(row('AC3-verify-activates-once',
      wrong.status === 400 && wrong.body?.code === 'PAYMENT_SIGNATURE_INVALID' && intruder.status === 404 && none.length === 0
      && good.status === 200 && good.body.status === 'paid' && good.body.alreadyApplied === false && Math.round(days) === 30
      && replay.status === 200 && replay.body.alreadyApplied === true && ms.length === 1 && payRows === 1
      && ent.body?.plan?.code === 'prime' && ent.body?.entitlements?.['chat.start'] === true,
      `bad signature ${wrong.status}, other member ${intruder.status}, memberships before ${none.length}, verify ${good.status} ${days}d, replay applied ${replay.body?.alreadyApplied}, memberships ${ms.length}, payments ${payRows}, plan ${ent.body?.plan?.code}`));

    // AC4 webhooks: signature required, activation, duplicate events, and a verify after the webhook.
    const o2 = (await call(baseUrl, 'POST', '/billing/orders', { token: B.token, body: { planPriceId: priceId } })).body;
    const forgedHook = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: hook('payment.captured', o2, `pay_B1_${RUN}`).raw, headers: { 'x-razorpay-signature': hmac('x') } });
    const noSig = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: hook('payment.captured', o2, `pay_B1_${RUN}`).raw });
    const h = hook('payment.captured', o2, `pay_B1_${RUN}`);
    const first = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: h.raw, headers: h.headers });
    const dup = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: h.raw, headers: h.headers });
    const late = await call(baseUrl, 'POST', '/billing/verify', { token: B.token, body: pay(o2, `pay_B1_${RUN}`) });
    const bm = await memberships(B.userId);
    out.push(row('AC4-webhook-signed-idempotent',
      forgedHook.status === 401 && noSig.status === 401 && first.status === 200 && first.body.outcome === 'paid' && dup.body.outcome === 'duplicate'
      && late.body.alreadyApplied === true && bm.length === 1,
      `forged ${forgedHook.status}, unsigned ${noSig.status}, first ${first.body?.outcome}, duplicate ${dup.body?.outcome}, verify after webhook applied ${late.body?.alreadyApplied}, memberships ${bm.length}`));

    // AC5 amount mismatch, unknown order, irrelevant event, unsigned body that is not JSON.
    const C = await member();
    const o3 = (await call(baseUrl, 'POST', '/billing/orders', { token: C.token, body: { planPriceId: priceId } })).body;
    const mism = hook('payment.captured', o3, `pay_C1_${RUN}`, 100);
    const mismatch = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: mism.raw, headers: mism.headers });
    const ghost = hook('payment.captured', { providerOrderId: 'order_nope', amountMinor: 1 }, `pay_G1_${RUN}`);
    const unknown = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: ghost.raw, headers: ghost.headers });
    const otherRaw = JSON.stringify({ event: 'subscription.charged', payload: {}, nonce: RUN });
    const ignored = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: otherRaw, headers: { 'x-razorpay-signature': hmac(otherRaw) } });
    const notJson = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: 'not json', headers: { 'x-razorpay-signature': hmac('not json') } });
    out.push(row('AC5-mismatch-unknown-ignored-never-activate',
      mismatch.body?.outcome === 'amount_mismatch' && (await memberships(C.userId)).length === 0 && unknown.body?.outcome === 'unknown_order' && ignored.body?.outcome === 'ignored' && notJson.status === 400,
      `mismatch ${mismatch.body?.outcome}, memberships ${(await memberships(C.userId)).length}, unknown ${unknown.body?.outcome}, other event ${ignored.body?.outcome}, not json ${notJson.status}`));

    // AC6 a failed attempt does not stop a later successful payment on the same order.
    const f = hook('payment.failed', o3, `pay_C0_${RUN}`);
    const failed = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: f.raw, headers: f.headers });
    const status1 = (await db(`select status from "PaymentOrders" where id=$1`, [o3.orderId])).rows[0].status;
    const retry = await call(baseUrl, 'POST', '/billing/verify', { token: C.token, body: pay(o3, `pay_C2_${RUN}`) });
    out.push(row('AC6-failed-then-paid', failed.body?.outcome === 'failed_recorded' && status1 === 'failed' && retry.body?.status === 'paid' && (await memberships(C.userId)).length === 1,
      `failed ${failed.body?.outcome}, order ${status1}, then paid ${retry.body?.status}`));

    // AC7 renewal extends the running membership instead of overlapping it.
    await db(`update "PaymentOrders" set "createdAt"=now()-interval '2 hours' where id=$1`, [order.orderId]);
    const renew = (await call(baseUrl, 'POST', '/billing/orders', { token: A.token, body: { planPriceId: priceId } })).body;
    const renewed = await call(baseUrl, 'POST', '/billing/verify', { token: A.token, body: pay(renew, `pay_A2_${RUN}`) });
    const all = await memberships(A.userId);
    const gap = all.length === 2 ? Math.abs(all[1].startsAt - all[0].endsAt) : -1;
    out.push(row('AC7-renewal-extends', renewed.status === 200 && all.length === 2 && gap < 1000 && Math.round((all[1].endsAt - all[0].startsAt) / 86400000) === 60,
      `memberships ${all.length}, start of second vs end of first ${gap} ms, total ${all.length === 2 ? Math.round((all[1].endsAt - all[0].startsAt) / 86400000) : '?'} days`));

    // AC8 order history is private.
    const mine = await call(baseUrl, 'GET', '/billing/orders', { token: A.token });
    const theirs = await call(baseUrl, 'GET', '/billing/orders', { token: C.token });
    out.push(row('AC8-order-history-own-only', mine.status === 200 && mine.body.items.length === 2 && theirs.body.items.every((o) => o.status === 'paid') && !JSON.stringify(mine.body).includes(B.userId),
      `mine ${mine.body?.items?.length}, other member's ${theirs.body?.items?.length}`));
  } finally {
    await db(`update "AppSettings" set value=$1::jsonb where key='billing.enabled'`, [JSON.stringify(before)]);
    await db(`update "PlanPrices" set "isActive"=false where id=$1`, [priceId]);
  }
  return out;
}
