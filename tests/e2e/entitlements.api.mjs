/**
 * Phase 2 story 2 - entitlement service and plans catalogue over HTTP + real PostgreSQL:
 * launch mode resolves everything to allowed, admin flips (audited), billing on follows
 * the plan matrix, memberships and overrides, catalogue shape, auth and validation.
 * Every global setting it changes is restored in a finally block.
 * Executed against the disposable test database via npm --prefix Backend run test:api.
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'Phase 2 story 2 - entitlements and plans';
const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend');
const req = createRequire(path.join(BACKEND_DIR, 'package.json'));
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

async function registerMember(baseUrl, database) {
  const s = String(Date.now()).slice(-7) + Math.floor(Math.random() * 90 + 10);
  const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
  const { rows: docs } = await database.query('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
  const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
    fullName: 'Plan Subject', email: `en${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
    profileCreatedBy: 'myself', gender: 'male', language: 'en',
    consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
  } });
  const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
  const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
  if (!token) throw new Error(`no member token: ${reg.text.slice(0, 200)} ${ver.text.slice(0, 200)}`);
  return { token, userId: reg.body.userId };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const bcrypt = req('bcrypt');
  const adminId = randomUUID();
  const adminEmail = `admin-e${Date.now()}@example.test`;
  await database.query(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'E2E Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await bcrypt.hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');

  const before = await database.query(`select value from "AppSettings" where key='billing.enabled'`);
  const reveal = await database.query(`select "freeInLaunchMode" from "Entitlements" where key='contact.reveal'`);
  const m = await registerMember(baseUrl, database);
  const other = await registerMember(baseUrl, database);

  try {
    // AC1 launch mode: every entitlement allowed, Free plan, launch limits.
    await database.query(`update "AppSettings" set value='false' where key='billing.enabled'`);
    const me = await call(baseUrl, 'GET', '/entitlements/me', { token: m.token });
    const allTrue = me.body && Object.values(me.body.entitlements).every((v) => v === true);
    out.push(row('AC1-launch-mode-everything-allowed', me.status === 200 && allTrue && me.body.billingEnabled === false && me.body.plan.code === 'free' && me.body.membership === null,
      `status ${me.status}, billingEnabled ${me.body?.billingEnabled}, plan ${me.body?.plan?.code}, keys ${Object.keys(me.body?.entitlements ?? {}).length}, all allowed ${allTrue}`));
    out.push(row('AC1-launch-mode-generous-limits', me.body?.limits?.['shortlist.maxProfiles'] === 1000 && me.body?.limits?.['recommendations.daily'] === 15,
      `limits ${JSON.stringify(me.body?.limits)}`));

    // AC2 catalogue: active plans only (Elite inactive), placeholder prices inactive so none listed, no hardcoded copy.
    const plans = await call(baseUrl, 'GET', '/billing/plans', { token: m.token });
    const codes = (plans.body?.plans ?? []).map((p) => p.code);
    out.push(row('AC2-catalogue-active-plans', plans.status === 200 && codes.join(',') === 'free,prime' && plans.body.billingEnabled === false,
      `status ${plans.status}, plans ${codes}, billingEnabled ${plans.body?.billingEnabled}`));
    const primePrices = plans.body?.plans?.find((p) => p.code === 'prime')?.prices ?? null;
    out.push(row('AC2-placeholder-prices-not-sold', Array.isArray(primePrices) && primePrices.length === 0, `prime prices listed: ${JSON.stringify(primePrices)}`));
    await database.query(`update "PlanPrices" set "isActive"=true where "interval"='month' and "planId"=(select id from "Plans" where code='prime')`);
    const priced = await call(baseUrl, 'GET', '/billing/plans', { token: m.token });
    const month = priced.body?.plans?.find((p) => p.code === 'prime')?.prices?.[0];
    out.push(row('AC2-price-shape-minor-units', month && Number.isInteger(month.amountMinor) && month.currency === 'INR' && month.interval === 'month' && month.durationDays === 30 && month.taxRate === 18 && month.taxIncluded === true,
      `price ${JSON.stringify(month)}`));
    await database.query(`update "PlanPrices" set "isActive"=false where "planId"=(select id from "Plans" where code='prime')`);

    // AC3 admin flips one capability to paid in launch mode (audited), no release.
    const flip = await call(baseUrl, 'PATCH', '/admin/billing/entitlements/contact.reveal', { token: A, body: { freeInLaunchMode: false } });
    const afterFlip = await call(baseUrl, 'GET', '/entitlements/me', { token: m.token });
    const audit = await database.query(`select notes from "AdminAuditLog" where "adminId"=$1 and action='ENTITLEMENT_CONFIG_CHANGED'`, [adminId]);
    out.push(row('AC3-admin-flips-capability-to-paid', flip.status === 200 && afterFlip.body?.entitlements?.['contact.reveal'] === false && afterFlip.body?.entitlements?.['chat.start'] === true && audit.rows.some((r) => r.notes === 'contact.reveal.freeInLaunchMode=false'),
      `patch ${flip.status}, contact.reveal ${afterFlip.body?.entitlements?.['contact.reveal']}, chat.start ${afterFlip.body?.entitlements?.['chat.start']}, audit ${JSON.stringify(audit.rows)}`));
    const unknown = await call(baseUrl, 'PATCH', '/admin/billing/entitlements/nope.key', { token: A, body: { freeInLaunchMode: false } });
    const bad = await call(baseUrl, 'PATCH', '/admin/billing/entitlements/chat.start', { token: A, body: { freeInLaunchMode: 'no' } });
    out.push(row('AC3-unknown-key-and-validation', unknown.status === 404 && unknown.body?.code === 'ENTITLEMENT_NOT_FOUND' && bad.status === 400,
      `unknown ${unknown.status} ${unknown.body?.code}, bad body ${bad.status} ${bad.body?.code}`));

    // AC4 billing on: free member follows the matrix; a Prime membership grants; expiry and overrides per request.
    const on = await call(baseUrl, 'PATCH', '/admin/billing/settings', { token: A, body: { billingEnabled: true } });
    const freeOn = await call(baseUrl, 'GET', '/entitlements/me', { token: m.token });
    out.push(row('AC4-billing-on-free-matrix', on.status === 200 && on.body?.billingEnabled === true && freeOn.body?.entitlements?.['chat.start'] === false && freeOn.body?.limits?.['shortlist.maxProfiles'] === 200,
      `settings ${on.status}, chat.start ${freeOn.body?.entitlements?.['chat.start']}, shortlist ${freeOn.body?.limits?.['shortlist.maxProfiles']}`));
    await database.query(`insert into "Memberships"("userId","planId",source,status,"startsAt","endsAt") select $1, id, 'adminGrant', 'active', now() - interval '1 day', now() + interval '30 days' from "Plans" where code='prime'`, [m.userId]);
    const prime = await call(baseUrl, 'GET', '/entitlements/me', { token: m.token });
    out.push(row('AC4-prime-membership-grants', prime.body?.plan?.code === 'prime' && prime.body?.entitlements?.['chat.start'] === true && prime.body?.membership?.status === 'active' && prime.body?.entitlements?.['assisted.rm'] === false,
      `plan ${prime.body?.plan?.code}, membership ${JSON.stringify(prime.body?.membership)}`));
    await database.query(`update "Memberships" set "startsAt"=now() - interval '40 days', "endsAt"=now() - interval '1 second' where "userId"=$1`, [m.userId]);
    const expired = await call(baseUrl, 'GET', '/entitlements/me', { token: m.token });
    out.push(row('AC4-expiry-evaluated-per-request', expired.body?.plan?.code === 'free' && expired.body?.membership === null,
      `plan ${expired.body?.plan?.code}`));
    await database.query(`insert into "EntitlementOverrides"("userId","entitlementKey",granted,reason,"expiresAt","createdBy") values($1,'chat.start',true,'support grant',now() + interval '1 day',$2)`, [m.userId, adminId]);
    const granted = await call(baseUrl, 'GET', '/entitlements/me', { token: m.token });
    const otherView = await call(baseUrl, 'GET', '/entitlements/me', { token: other.token });
    out.push(row('AC4-override-grant-only-that-member', granted.body?.entitlements?.['chat.start'] === true && otherView.body?.entitlements?.['chat.start'] === false,
      `member chat.start ${granted.body?.entitlements?.['chat.start']}, other ${otherView.body?.entitlements?.['chat.start']}`));
    const settingAudit = await database.query(`select notes from "AdminAuditLog" where "adminId"=$1 and action='BILLING_SETTING_CHANGED'`, [adminId]);
    out.push(row('AC4-billing-switch-audited', settingAudit.rows.some((r) => r.notes === 'billing.enabled=true'), JSON.stringify(settingAudit.rows)));

    // AC5 auth: member token on admin routes is 403, no token is 401, admin config lists every key.
    const memberOnAdmin = await call(baseUrl, 'GET', '/admin/billing/config', { token: m.token });
    const anon = await call(baseUrl, 'GET', '/entitlements/me');
    const anonPlans = await call(baseUrl, 'GET', '/billing/plans');
    const cfg = await call(baseUrl, 'GET', '/admin/billing/config', { token: A });
    out.push(row('AC5-auth-and-config', memberOnAdmin.status === 403 && anon.status === 401 && anonPlans.status === 401 && cfg.status === 200 && cfg.body?.entitlements?.length === 13,
      `member on admin ${memberOnAdmin.status}, anon ${anon.status}/${anonPlans.status}, config ${cfg.status} keys ${cfg.body?.entitlements?.length}`));
  } finally {
    await database.query(`update "AppSettings" set value=$1 where key='billing.enabled'`, [JSON.stringify(before.rows[0]?.value ?? false)]);
    await database.query(`update "Entitlements" set "freeInLaunchMode"=$1 where key='contact.reveal'`, [reveal.rows[0]?.freeInLaunchMode ?? true]);
  }
  return out;
}
