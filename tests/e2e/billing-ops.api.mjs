/**
 * Phase 2 story 7 - invoices, refunds, cancellation, admin plans, grants, against a real API and PostgreSQL
 * with the fake payment provider. Billing is switched on for the run and restored afterwards.
 */
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));

export const name = 'Phase 2 story 7 - invoices, refunds, cancellation, admin billing';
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

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const before = (await db(`select value from "AppSettings" where key='billing.enabled'`)).rows[0]?.value ?? false;
  const primeBefore = (await db(`select entitlements, limits from "Plans" where code='prime'`)).rows[0];
  const sellerBefore = (await db(`select value from "AppSettings" where key='billing.seller'`)).rows[0]?.value;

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
    if (!token) throw new Error(`no member token: ${reg.text.slice(0, 200)}`);
    await db(`update "Users" set "accountStatus"='active' where id=$1`, [reg.body.userId]);
    return { token, userId: reg.body.userId };
  }
  const bcrypt = req('bcrypt');
  const adminId = randomUUID();
  const adminEmail = `admin-b${Date.now()}@example.test`;
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Billing Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await bcrypt.hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');

  const priceId = (await db(`select pp.id from "PlanPrices" pp join "Plans" p on p.id=pp."planId" where p.code='prime' and pp."durationDays"=30`)).rows[0].id;
  const buy = async (m, { gstin } = {}) => {
    const order = (await call(baseUrl, 'POST', '/billing/orders', { token: m.token, body: gstin ? { planPriceId: priceId, gstin } : { planPriceId: priceId } })).body;
    const paymentId = `pay_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const verified = await call(baseUrl, 'POST', '/billing/verify', { token: m.token, body: { orderId: order.orderId, providerPaymentId: paymentId, signature: hmac(`${order.providerOrderId}|${paymentId}`) } });
    return { order, paymentId, verified };
  };
  const hook = (event, payload, eventId = randomUUID()) => {
    const raw = JSON.stringify({ event, payload });
    return { raw, headers: { 'x-razorpay-signature': hmac(raw), 'x-razorpay-event-id': eventId } };
  };
  const memberships = async (userId) => (await db(`select status, source, "endsAt" from "Memberships" where "userId"=$1 order by "startsAt"`, [userId])).rows;

  try {
    await db(`insert into "AppSettings"(key,value) values('billing.enabled','true'::jsonb) on conflict (key) do update set value='true'::jsonb`);
    await db(`update "PlanPrices" set "isActive"=true where id=$1`, [priceId]);
    const U = await member();
    const V = await member();

    // AC1 admin sets seller details (validated, audited); the invoice freezes them with the buyer.
    const badSeller = await call(baseUrl, 'PATCH', '/admin/billing/seller', { token: A, body: { legalName: 'X', address: 'Y', state: 'Gujarat', gstin: 'bad' } });
    const seller = { legalName: 'Dhobi Matrimony Pvt Ltd', address: '1 Test Road, Vadodara', state: 'Gujarat', gstin: '24AABCU9603R1ZX' };
    const setSeller = await call(baseUrl, 'PATCH', '/admin/billing/seller', { token: A, body: seller });
    const anonSeller = await call(baseUrl, 'PATCH', '/admin/billing/seller', { token: U.token, body: seller });

    // AC2 invoice on payment.
    const badGstin = await call(baseUrl, 'POST', '/billing/orders', { token: U.token, body: { planPriceId: priceId, gstin: '123' } });
    const first = await buy(U, { gstin: '27AAPFU0939F1ZV' });
    const invList = await call(baseUrl, 'GET', '/billing/invoices', { token: U.token });
    const inv = invList.body?.items?.[0];
    const detail = inv ? await call(baseUrl, 'GET', `/billing/invoices/${inv.id}`, { token: U.token }) : null;
    const foreign = inv ? await call(baseUrl, 'GET', `/billing/invoices/${inv.id}`, { token: V.token }) : null;
    const replay = await call(baseUrl, 'POST', '/billing/verify', { token: U.token, body: { orderId: first.order.orderId, providerPaymentId: first.paymentId, signature: hmac(`${first.order.providerOrderId}|${first.paymentId}`) } });
    const invCount = (await db(`select count(*)::int n from "Invoices" where "userId"=$1`, [U.userId])).rows[0].n;
    out.push(row('AC1-seller-config-validated-and-admin-only', badSeller.status === 400 && setSeller.status === 200 && anonSeller.status >= 401, `bad gstin ${badSeller.status}, set ${setSeller.status}, member ${anonSeller.status}`));
    out.push(row('AC2-invoice-issued-once-with-gst-split-and-frozen-parties',
      badGstin.status === 400 && first.verified.status === 200 && invList.body.items.length === 1 && /^INV\/20\d\d-\d\d\/\d{6}$/.test(detail.body.invoiceNumber)
      && detail.body.baseMinor + detail.body.taxMinor === detail.body.amountMinor && detail.body.amountMinor === 49900 && detail.body.taxRate === '18.00'
      && detail.body.buyerGstin === '27AAPFU0939F1ZV' && detail.body.seller.gstin === seller.gstin && detail.body.buyerName === 'Ops Person'
      && foreign.status === 404 && invCount === 1 && replay.body.alreadyApplied === true,
      `invoice ${detail?.body?.invoiceNumber}, base ${detail?.body?.baseMinor} tax ${detail?.body?.taxMinor} total ${detail?.body?.amountMinor}, other member ${foreign?.status}, invoices after replay ${invCount}`));

    // AC3 consecutive invoices are numbered without gaps.
    const second = await buy(V);
    const nums = (await db(`select "invoiceNumber" from "Invoices" where "userId" = any($1::uuid[]) order by "issuedAt"`, [[U.userId, V.userId]])).rows.map((r) => Number(r.invoiceNumber.split('/')[2]));
    out.push(row('AC3-invoice-numbers-sequential', second.verified.status === 200 && nums.length === 2 && nums[1] === nums[0] + 1, `numbers ${nums.join(', ')}`));

    // AC4 the member is told the plan is active (mandatory notification).
    const notes = await db(`select code from "Notifications" where "userId"=$1 order by "createdAt"`, [U.userId]);
    out.push(row('AC4-activation-notification', notes.rows.some((r) => r.code === 'membership.renewed'), `codes ${JSON.stringify(notes.rows.map((r) => r.code))}`));

    // AC5 self-service cancellation: access continues to the end date, idempotent, never ends early.
    const none = await call(baseUrl, 'POST', '/billing/membership/cancel', { token: (await member()).token });
    const cancelled = await call(baseUrl, 'POST', '/billing/membership/cancel', { token: U.token });
    const again = await call(baseUrl, 'POST', '/billing/membership/cancel', { token: U.token });
    const ent = await call(baseUrl, 'GET', '/entitlements/me', { token: U.token });
    out.push(row('AC5-cancel-keeps-access-until-end',
      none.status === 404 && none.body?.code === 'NO_ACTIVE_MEMBERSHIP' && cancelled.status === 200 && again.status === 200 && cancelled.body.endsAt === again.body.endsAt
      && ent.body.plan.code === 'prime' && ent.body.membership.status === 'cancelled' && new Date(cancelled.body.endsAt) > new Date(),
      `no plan ${none.status}, cancel ${cancelled.status}, repeat ${again.status}, plan still ${ent.body?.plan?.code} (${ent.body?.membership?.status})`));

    // AC6 refunds: admin only, reason required, never more than paid, partial keeps the plan, full revokes it.
    const target = await buy(await (async () => { const m = await member(); out._r = m; return m; })());
    const R = out._r; delete out._r;
    const memberTry = await call(baseUrl, 'POST', '/admin/billing/refunds', { token: R.token, body: { orderId: target.order.orderId, reason: 'because' } });
    const noReason = await call(baseUrl, 'POST', '/admin/billing/refunds', { token: A, body: { orderId: target.order.orderId } });
    const tooMuch = await call(baseUrl, 'POST', '/admin/billing/refunds', { token: A, body: { orderId: target.order.orderId, amountMinor: 50000, reason: 'too much test' } });
    const partial = await call(baseUrl, 'POST', '/admin/billing/refunds', { token: A, body: { orderId: target.order.orderId, amountMinor: 10000, reason: 'service issue' } });
    const stillActive = (await memberships(R.userId))[0]?.status;
    const rest = await call(baseUrl, 'POST', '/admin/billing/refunds', { token: A, body: { orderId: target.order.orderId, reason: 'full goodwill refund' } });
    const over = await call(baseUrl, 'POST', '/admin/billing/refunds', { token: A, body: { orderId: target.order.orderId, amountMinor: 1, reason: 'one more rupee' } });
    const afterFull = (await memberships(R.userId))[0]?.status;
    const entR = await call(baseUrl, 'GET', '/entitlements/me', { token: R.token });
    const invoiceR = (await db(`select "refundedMinor" from "Invoices" where "orderId"=$1`, [target.order.orderId])).rows[0];
    const audits = (await db(`select action, notes from "AdminAuditLog" where "adminId"=$1 and action='PAYMENT_REFUNDED'`, [adminId])).rows;
    const refundNote = (await db(`select code from "Notifications" where "userId"=$1`, [R.userId])).rows.some((r) => r.code === 'membership.refunded');
    out.push(row('AC6-refund-rules', memberTry.status >= 401 && noReason.status === 400 && tooMuch.status === 409 && tooMuch.body?.code === 'REFUND_EXCEEDS_PAID' && partial.status === 201 && partial.body.planRevoked === false && stillActive === 'active',
      `member ${memberTry.status}, no reason ${noReason.status}, over ${tooMuch.status}, partial ${partial.status} revoked ${partial.body?.planRevoked}, plan after partial ${stillActive}`));
    out.push(row('AC6-full-refund-revokes-and-never-exceeds', rest.status === 201 && rest.body.amountMinor === 39900 && rest.body.planRevoked === true && over.status === 409 && afterFull === 'refunded'
      && entR.body.plan.code === 'free' && invoiceR.refundedMinor === 49900 && audits.length === 2 && audits.every((a) => a.notes.includes(`order=${target.order.orderId}`)) && refundNote,
      `rest ${rest.body?.amountMinor} revoked ${rest.body?.planRevoked}, one more ${over.status}, membership ${afterFull}, plan ${entR.body?.plan?.code}, invoice refunded ${invoiceR?.refundedMinor}, audit rows ${audits.length}, notified ${refundNote}`));

    // AC7 refund.processed webhook: a refund made in the gateway dashboard revokes the plan; replays change nothing.
    const W = await member();
    const dash = await buy(W);
    const rf = hook('refund.processed', { refund: { entity: { id: `rfnd_${randomUUID().slice(0, 8)}`, payment_id: dash.paymentId, amount: 49900 } } });
    const applied = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: rf.raw, headers: rf.headers });
    const dup = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: rf.raw, headers: rf.headers });
    const rf2 = hook('refund.processed', { refund: { entity: { id: JSON.parse(rf.raw).payload.refund.entity.id, payment_id: dash.paymentId, amount: 49900 } } });
    const sameRefundNewEvent = await call(baseUrl, 'POST', '/billing/webhooks/razorpay', { raw: rf2.raw, headers: rf2.headers });
    out.push(row('AC7-dashboard-refund-webhook-idempotent', applied.body?.outcome === 'refund_applied' && dup.body?.outcome === 'duplicate' && ['duplicate', 'refund_already_applied'].includes(sameRefundNewEvent.body?.outcome) && (await memberships(W.userId))[0].status === 'refunded'
      && (await db(`select count(*)::int n from "Refunds" where "orderId"=$1`, [dash.order.orderId])).rows[0].n === 1,
      `applied ${applied.body?.outcome}, redelivered ${dup.body?.outcome}, same refund new event ${sameRefundNewEvent.body?.outcome}`));

    // AC8 grants: with a reason, audited, revocable, and a paid plan cannot be "revoked" as a grant.
    const G = await member();
    const noReasonGrant = await call(baseUrl, 'POST', '/admin/billing/grants', { token: A, body: { userId: G.userId, planCode: 'prime', days: 10 } });
    const grant = await call(baseUrl, 'POST', '/admin/billing/grants', { token: A, body: { userId: G.userId, planCode: 'prime', days: 10, reason: 'goodwill after outage' } });
    const freeGrant = await call(baseUrl, 'POST', '/admin/billing/grants', { token: A, body: { userId: G.userId, planCode: 'free', days: 10, reason: 'nope nope' } });
    const entG = await call(baseUrl, 'GET', '/entitlements/me', { token: G.token });
    const paidRevoke = await call(baseUrl, 'POST', `/admin/billing/grants/${(await db(`select id from "Memberships" where "userId"=$1 and source='razorpay'`, [W.userId])).rows[0].id}/revoke`, { token: A, body: { reason: 'try to revoke paid' } });
    const revoke = await call(baseUrl, 'POST', `/admin/billing/grants/${grant.body.membershipId}/revoke`, { token: A, body: { reason: 'granted by mistake' } });
    const entG2 = await call(baseUrl, 'GET', '/entitlements/me', { token: G.token });
    const grantAudits = (await db(`select action from "AdminAuditLog" where "adminId"=$1 and action like 'BILLING_GRANT%'`, [adminId])).rows.map((r) => r.action);
    out.push(row('AC8-grant-and-revoke-audited',
      noReasonGrant.status === 400 && grant.status === 201 && freeGrant.status === 404 && entG.body.plan.code === 'prime' && paidRevoke.status === 409 && paidRevoke.body?.code === 'NOT_A_GRANT'
      && revoke.status === 200 && entG2.body.plan.code === 'free' && grantAudits.includes('BILLING_GRANT_CREATED') && grantAudits.includes('BILLING_GRANT_REVOKED'),
      `no reason ${noReasonGrant.status}, grant ${grant.status}, free plan ${freeGrant.status}, prime ${entG.body?.plan?.code}, revoke paid ${paidRevoke.status}, revoke grant ${revoke.status}, after ${entG2.body?.plan?.code}`));

    // AC9 admin plans and prices: validated, audited, prices immutable (only added or switched off).
    const plans = await call(baseUrl, 'GET', '/admin/billing/plans', { token: A });
    const badKey = await call(baseUrl, 'PATCH', '/admin/billing/plans/prime', { token: A, body: { entitlements: ['not.a.key'] } });
    const badLimit = await call(baseUrl, 'PATCH', '/admin/billing/plans/prime', { token: A, body: { limits: { 'recommendations.daily': -1 } } });
    const noEn = await call(baseUrl, 'PATCH', '/admin/billing/plans/prime', { token: A, body: { name: { hi: 'x' } } });
    const freeOff = await call(baseUrl, 'PATCH', '/admin/billing/plans/free', { token: A, body: { isActive: false } });
    const edit = await call(baseUrl, 'PATCH', '/admin/billing/plans/prime', { token: A, body: { limits: { 'recommendations.daily': 16 } } });
    const newPrice = await call(baseUrl, 'POST', '/admin/billing/plans/prime/prices', { token: A, body: { amountMinor: 99900, interval: 'quarter', durationDays: 91, taxRate: 18, taxIncluded: true } });
    const priceOnFree = await call(baseUrl, 'POST', '/admin/billing/plans/free/prices', { token: A, body: { amountMinor: 100, interval: 'month', durationDays: 30, taxRate: 18, taxIncluded: true } });
    const unsold = await call(baseUrl, 'POST', '/billing/orders', { token: G.token, body: { planPriceId: newPrice.body?.id } });
    const publish = await call(baseUrl, 'PATCH', `/admin/billing/prices/${newPrice.body?.id}`, { token: A, body: { isActive: true } });
    const sold = await call(baseUrl, 'POST', '/billing/orders', { token: G.token, body: { planPriceId: newPrice.body?.id } });
    const catalogue = await call(baseUrl, 'GET', '/billing/plans', { token: G.token });
    const planAudits = (await db(`select action from "AdminAuditLog" where "adminId"=$1 and action like 'BILLING_P%'`, [adminId])).rows.map((r) => r.action);
    await call(baseUrl, 'PATCH', `/admin/billing/prices/${newPrice.body?.id}`, { token: A, body: { isActive: false } });
    await call(baseUrl, 'PATCH', '/admin/billing/plans/prime', { token: A, body: { limits: { 'recommendations.daily': 15 } } });
    out.push(row('AC9-admin-plans-and-prices',
      plans.status === 200 && plans.body.plans.length >= 3 && badKey.status === 400 && badLimit.status === 400 && noEn.status === 400 && freeOff.status === 409 && edit.status === 200
      && newPrice.status === 201 && priceOnFree.status === 409 && unsold.status === 404 && publish.status === 200 && sold.status === 201 && sold.body.amountMinor === 99900
      && planAudits.includes('BILLING_PRICE_CREATED') && planAudits.includes('BILLING_PLAN_CHANGED') && planAudits.includes('BILLING_PRICE_TOGGLED'),
      `bad key ${badKey.status}, bad limit ${badLimit.status}, no en ${noEn.status}, free off ${freeOff.status}, price ${newPrice.status}, inactive price sale ${unsold.status}, after publish ${sold.status} ${sold.body?.amountMinor}, audits ${planAudits.length}`));

    // AC10 support view of one member.
    const view = await call(baseUrl, 'GET', `/admin/billing/members/${U.userId}`, { token: A });
    const viewDenied = await call(baseUrl, 'GET', `/admin/billing/members/${U.userId}`, { token: U.token });
    out.push(row('AC10-support-view-admin-only', view.status === 200 && view.body.orders.length === 1 && view.body.memberships.length === 1 && viewDenied.status >= 401, `admin ${view.status}, member ${viewDenied.status}`));
  } finally {
    await db(`update "AppSettings" set value=$1::jsonb where key='billing.enabled'`, [JSON.stringify(before)]);
    await db(`update "PlanPrices" set "isActive"=false where id=$1`, [priceId]);
    await db(`update "Plans" set entitlements=$1::jsonb, limits=$2::jsonb where code='prime'`, [JSON.stringify(primeBefore.entitlements), JSON.stringify(primeBefore.limits)]);
    if (sellerBefore) await db(`update "AppSettings" set value=$1::jsonb where key='billing.seller'`, [JSON.stringify(sellerBefore)]);
  }
  return out;
}
