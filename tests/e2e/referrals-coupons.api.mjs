/**
 * Phase 3 story 3 - referrals and invite tracking; coupons on the payments path. Real HTTP + PostgreSQL with the
 * fake payment provider. Billing is switched on for the run and restored afterwards.
 */
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));

export const name = 'Phase 3 story 3 - referrals and coupons';
const SECRET = 'fake-payment-secret';
const hmac = (payload) => createHmac('sha256', SECRET).update(payload).digest('hex');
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
  return { status: r.status, body: json, text };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const billingBefore = (await db(`select value from "AppSettings" where key='billing.enabled'`)).rows[0]?.value ?? false;
  const priceRow = (await db(`select pp.id, pp."amountMinor", pp."taxIncluded", pp."taxRate"::text "taxRate", pp."isActive" from "PlanPrices" pp join "Plans" p on p.id=pp."planId" where p.code='prime' and pp."durationDays"=30`)).rows[0];
  const priceId = priceRow.id;
  const createdUsers = [];
  const createdCoupons = [];

  async function member(referralCode) {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: 'Ref Person', email: `ref${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender: 'male', language: 'en', ...(referralCode !== undefined ? { referralCode } : {}),
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${reg.status} ${reg.text.slice(0, 200)}`);
    await db(`update "Users" set "accountStatus"='active' where id=$1`, [reg.body.userId]);
    createdUsers.push(reg.body.userId);
    return { token, userId: reg.body.userId, status: reg.status };
  }

  const adminId = randomUUID();
  const adminEmail = `admin-ref${Date.now()}@example.test`;
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Ref Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');

  const pay = async (m, order) => {
    const paymentId = `pay_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    return call(baseUrl, 'POST', '/billing/verify', { token: m.token, body: { orderId: order.orderId, providerPaymentId: paymentId, signature: hmac(`${order.providerOrderId}|${paymentId}`) } });
  };

  try {
    // AC1 a member gets one stable invite code and link; the public visit counter counts only real codes.
    const R = await member();
    const first = await call(baseUrl, 'GET', '/referrals/me', { token: R.token });
    const again = await call(baseUrl, 'GET', '/referrals/me', { token: R.token });
    const code = first.body?.code;
    const v1 = await call(baseUrl, 'POST', '/referrals/visits', { body: { code: code?.toLowerCase() } });
    await call(baseUrl, 'POST', '/referrals/visits', { body: { code } });
    const bogus = await call(baseUrl, 'POST', '/referrals/visits', { body: { code: 'ZZZZ2222' } });
    const bogusRows = (await db(`select count(*)::int n from "ReferralVisits" where code='ZZZZ2222'`)).rows[0].n;
    out.push(row('AC1-invite-code-link-and-visits', first.status === 200 && /^[A-Z2-9]{8}$/.test(code ?? '') && again.body?.code === code
      && first.body.link.endsWith(`/signup?ref=${code}`) && v1.status === 204 && bogus.status === 204 && bogusRows === 0,
    `code=${code} link=${first.body?.link} visit=${v1.status} bogus=${bogus.status}/${bogusRows}`));

    // AC2 signing up with the code links the new member; a bad code never blocks signup; the counts show it.
    const J = await member(code.toLowerCase());
    const K = await member('NOTACODE!');
    const linked = (await db(`select "referrerId" from "Referrals" where "referredUserId"=$1`, [J.userId])).rows[0];
    const notLinked = (await db(`select count(*)::int n from "Referrals" where "referredUserId"=$1`, [K.userId])).rows[0].n;
    await db(`update "Users" set "profileReviewStatus"='approved' where id=$1`, [J.userId]);
    const stats = await call(baseUrl, 'GET', '/referrals/me', { token: R.token });
    out.push(row('AC2-signup-attribution', J.status === 201 && K.status === 201 && linked?.referrerId === R.userId && notLinked === 0
      && stats.body.joined === 1 && stats.body.approved === 1 && stats.body.visits === 2,
    `J=${J.status} K=${K.status} referrer=${linked?.referrerId === R.userId} badCodeRows=${notLinked} stats=${JSON.stringify(stats.body)}`));

    // AC3 admin summary makes referrals measurable; members cannot read it.
    const summary = await call(baseUrl, 'GET', '/admin/referrals/summary', { token: A });
    const summaryAsMember = await call(baseUrl, 'GET', '/admin/referrals/summary', { token: R.token });
    const mine = summary.body?.topReferrers?.find((t) => t.userId === R.userId);
    out.push(row('AC3-admin-referral-summary', summary.status === 200 && summary.body.totals.joined >= 1 && mine?.joined === 1 && mine?.approved === 1
      && summaryAsMember.status === 403, `summary=${summary.status} mine=${JSON.stringify(mine)} member=${summaryAsMember.status}`));

    // AC4 admins create coupons (validated, unique, audited); members cannot.
    await db(`insert into "AppSettings"(key,value) values('billing.enabled','true'::jsonb) on conflict (key) do update set value='true'::jsonb`);
    await db(`update "PlanPrices" set "isActive"=true where id=$1`, [priceId]);
    const tag = randomInt(100000, 999999);
    const pct = `TEST${tag}`;
    const made = await call(baseUrl, 'POST', '/admin/billing/coupons', { token: A, body: { code: pct.toLowerCase(), kind: 'percent', value: 20, planCodes: ['prime'], maxRedemptions: 2, description: 'test' } });
    if (made.body?.id) createdCoupons.push(made.body.id);
    const dup = await call(baseUrl, 'POST', '/admin/billing/coupons', { token: A, body: { code: pct, kind: 'amount', value: 100 } });
    const tooMuch = await call(baseUrl, 'POST', '/admin/billing/coupons', { token: A, body: { code: `BIG${tag}`, kind: 'percent', value: 95 } });
    const badPlan = await call(baseUrl, 'POST', '/admin/billing/coupons', { token: A, body: { code: `BP${tag}`, kind: 'percent', value: 10, planCodes: ['nope'] } });
    const asMember = await call(baseUrl, 'POST', '/admin/billing/coupons', { token: R.token, body: { code: `M${tag}`, kind: 'percent', value: 10 } });
    const audit = (await db(`select count(*)::int n from "AdminAuditLog" where "adminId"=$1 and action='BILLING_COUPON_CREATED' and notes like $2`, [adminId, `%${pct}%`])).rows[0].n;
    out.push(row('AC4-admin-creates-coupons', made.status === 201 && made.body.code === pct && dup.status === 409 && dup.body?.code === 'COUPON_EXISTS'
      && tooMuch.status === 400 && badPlan.body?.code === 'COUPON_INVALID' && asMember.status === 403 && audit === 1,
    `made=${made.status} dup=${dup.body?.code} 95%=${tooMuch.status} badPlan=${badPlan.body?.code} member=${asMember.status} audit=${audit}`));

    // AC5 check then buy: the discount comes from the coupon record and the server computes the amount; the order reflects it.
    const list = priceRow.taxIncluded ? priceRow.amountMinor : priceRow.amountMinor + Math.round(priceRow.amountMinor * Number(priceRow.taxRate) / 100);
    const discount = Math.floor(priceRow.amountMinor * 20 / 100);
    const B1 = await member();
    const check = await call(baseUrl, 'POST', '/billing/coupons/check', { token: B1.token, body: { planPriceId: priceId, code: ` ${pct.toLowerCase()} ` } });
    const forged = await call(baseUrl, 'POST', '/billing/orders', { token: B1.token, body: { planPriceId: priceId, couponCode: pct, amountMinor: 1 } });
    const order = await call(baseUrl, 'POST', '/billing/orders', { token: B1.token, body: { planPriceId: priceId, couponCode: pct } });
    const stored = (await db(`select "amountMinor", "discountMinor", "listMinor", "couponId" from "PaymentOrders" where id=$1`, [order.body?.orderId])).rows[0];
    out.push(row('AC5-coupon-discount-on-the-server', check.status === 200 && check.body.discountMinor === discount && check.body.listMinor === list
      && check.body.amountMinor < list && forged.status === 400 && order.status === 201 && order.body.amountMinor === check.body.amountMinor
      && stored?.discountMinor === discount && stored?.listMinor === list && stored?.couponId === made.body.id,
    `check=${check.status} ${JSON.stringify(check.body)} forged=${forged.status} order=${order.status}/${order.body?.amountMinor} stored=${JSON.stringify(stored)}`));

    // AC6 paying records one redemption; the same member cannot use it again; the total limit is enforced.
    const paid = await pay(B1, order.body);
    const redemptions = (await db(`select "userId", "discountMinor" from "CouponRedemptions" where "orderId"=$1`, [order.body.orderId])).rows;
    const reuse = await call(baseUrl, 'POST', '/billing/coupons/check', { token: B1.token, body: { planPriceId: priceId, code: pct } });
    const B2 = await member();
    const o2 = await call(baseUrl, 'POST', '/billing/orders', { token: B2.token, body: { planPriceId: priceId, couponCode: pct } });
    await pay(B2, o2.body);
    const B3 = await member();
    const usedUp = await call(baseUrl, 'POST', '/billing/orders', { token: B3.token, body: { planPriceId: priceId, couponCode: pct } });
    out.push(row('AC6-redemption-and-limits', paid.status === 200 && redemptions.length === 1 && redemptions[0].userId === B1.userId && redemptions[0].discountMinor === discount
      && reuse.body?.code === 'COUPON_ALREADY_USED' && o2.status === 201 && usedUp.status === 400 && usedUp.body?.code === 'COUPON_USED_UP',
    `paid=${paid.status} redemptions=${redemptions.length} reuse=${reuse.body?.code} second=${o2.status} third=${usedUp.body?.code}`));

    // AC7 unknown, switched-off, expired and wrong-plan coupons are refused in plain words.
    const unknown = await call(baseUrl, 'POST', '/billing/coupons/check', { token: B3.token, body: { planPriceId: priceId, code: 'NOPE-NOPE' } });
    const off = `OFF${tag}`;
    const offMade = await call(baseUrl, 'POST', '/admin/billing/coupons', { token: A, body: { code: off, kind: 'amount', value: 5000 } });
    createdCoupons.push(offMade.body?.id);
    const toggled = await call(baseUrl, 'PATCH', `/admin/billing/coupons/${offMade.body?.id}`, { token: A, body: { isActive: false } });
    const offCheck = await call(baseUrl, 'POST', '/billing/coupons/check', { token: B3.token, body: { planPriceId: priceId, code: off } });
    const old = `OLD${tag}`;
    const oldMade = await call(baseUrl, 'POST', '/admin/billing/coupons', { token: A, body: { code: old, kind: 'amount', value: 5000, validFrom: '2020-01-01T00:00:00Z', validUntil: '2020-02-01T00:00:00Z' } });
    createdCoupons.push(oldMade.body?.id);
    const oldCheck = await call(baseUrl, 'POST', '/billing/coupons/check', { token: B3.token, body: { planPriceId: priceId, code: old } });
    const elite = `EL${tag}`;
    const eliteMade = await call(baseUrl, 'POST', '/admin/billing/coupons', { token: A, body: { code: elite, kind: 'amount', value: 5000, planCodes: ['elite'] } });
    if (eliteMade.body?.id) createdCoupons.push(eliteMade.body.id);
    const eliteCheck = await call(baseUrl, 'POST', '/billing/coupons/check', { token: B3.token, body: { planPriceId: priceId, code: elite } });
    out.push(row('AC7-refusals', unknown.body?.code === 'COUPON_NOT_FOUND' && toggled.status === 200 && offCheck.body?.code === 'COUPON_NOT_FOUND'
      && oldCheck.body?.code === 'COUPON_EXPIRED' && (eliteMade.status !== 201 || eliteCheck.body?.code === 'COUPON_NOT_FOR_PLAN')
      && typeof unknown.body?.message === 'string',
    `unknown=${unknown.body?.code} off=${offCheck.body?.code} expired=${oldCheck.body?.code} elite=${eliteMade.status}/${eliteCheck.body?.code}`));

    // AC8 the admin list shows redemptions and discount given; no coupon means no discount.
    const listed = await call(baseUrl, 'GET', '/admin/billing/coupons', { token: A });
    const entry = listed.body?.coupons?.find((c) => c.code === pct);
    const plain = await call(baseUrl, 'POST', '/billing/orders', { token: B3.token, body: { planPriceId: priceId } });
    out.push(row('AC8-admin-list-and-plain-orders', listed.status === 200 && entry?.redemptions === 2 && entry?.discountGivenMinor === discount * 2
      && plain.status === 201 && plain.body.amountMinor === list,
    `entry=${JSON.stringify(entry && { r: entry.redemptions, d: entry.discountGivenMinor })} plain=${plain.body?.amountMinor} list=${list}`));
  } finally {
    await db(`update "AppSettings" set value=$1::jsonb where key='billing.enabled'`, [JSON.stringify(billingBefore)]);
    await db(`update "PlanPrices" set "isActive"=$2 where id=$1`, [priceId, priceRow.isActive]);
    await db(`delete from "AdminAuditLog" where "adminId"=$1`, [adminId]);
    await db(`update "Coupons" set "createdBy"=null where "createdBy"=$1`, [adminId]);
    await db(`delete from "Users" where id=$1`, [adminId]);
  }
  return out;
}
