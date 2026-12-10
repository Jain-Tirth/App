/**
 * Phase 2 leftovers: the audit trail covers an admin opening a support ticket and running a security check; a burst of
 * parallel wrong registration codes is limited to five evaluations (not one per request in flight).
 */
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'Phase 2 leftovers - audit trail, OTP burst limit';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const req = createRequire(path.join(ROOT, 'Backend', 'package.json'));
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence: String(evidence).slice(0, 600) });

async function call(baseUrl, method, p, { token, body } = {}) {
  const r = await fetch(`${baseUrl}${p}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* raw */ }
  return { status: r.status, body: json };
}

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);
  const s = String(Date.now()).slice(-7) + randomInt(10, 99);

  // A member with a registered (unverified) number: the registration answer carries the OTP token for the burst test.
  const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
  const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
  const reg = await call(baseUrl, 'POST', '/auth/register', {
    body: {
      fullName: 'Leftover Member', email: `lo${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender: 'male', language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    },
  });

  // AC1 twelve wrong codes at the same moment: at most five are evaluated (400), the rest are refused (429); then even the right code is refused.
  const wrong = String((Number(reg.body?.otpCode) + 1) % 10000).padStart(4, '0');
  const burst = await Promise.all(Array.from({ length: 12 }, () =>
    call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: wrong, otpToken: reg.body?.otpToken } })));
  const evaluated = burst.filter((r) => r.status === 400).length;
  const refused = burst.filter((r) => r.status === 429 && r.body?.code === 'OTP_TOO_MANY_ATTEMPTS').length;
  const right = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
  out.push(row('AC1-otp-burst-limited-to-five',
    evaluated === 5 && refused === 7 && right.status === 429,
    `12 parallel wrong codes: ${evaluated} evaluated, ${refused} refused; right code afterwards ${right.status}`));
  await db(`delete from "OtpVerifyFailures"`).catch(() => {});

  // An admin and a support ticket.
  const adminEmail = `lo-admin${Date.now()}@example.test`;
  const adminId = randomUUID();
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Leftover Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `5${String(Date.now()).slice(-9)}`]);
  try {
    const login = await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } });
    const A = login.body?.accessToken;
    const m2 = String(Date.now()).slice(-6) + randomInt(100, 999);
    const mobile2 = `8${m2.padStart(9, '0')}`.slice(0, 10);
    const reg2 = await call(baseUrl, 'POST', '/auth/register', { body: { fullName: 'Ticket Member', email: `lt${m2}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber: mobile2, profileCreatedBy: 'myself', gender: 'male', language: 'en', consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })) } });
    const ver2 = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber: mobile2, otpCode: reg2.body?.otpCode, otpToken: reg2.body?.otpToken } });
    const memberToken = ver2.body?.tokens?.accessToken ?? ver2.body?.accessToken;
    const ticket = await call(baseUrl, 'POST', '/support/tickets', { token: memberToken, body: { category: 'account', subject: 'Help please', message: 'I need help with my account' } });
    const ticketId = ticket.body?.id ?? ticket.body?.ticketId;

    // AC2 opening a member's ticket leaves an audit row.
    const view = await call(baseUrl, 'GET', `/admin/operations/support/tickets/${ticketId}`, { token: A });
    const viewed = (await db(`select count(*)::int n from "AdminAuditLog" where "adminId"=$1 and action='support.view' and notes=$2`, [adminId, `ticket ${ticketId}`])).rows[0].n;
    out.push(row('AC2-support-ticket-view-audited', view.status === 200 && viewed === 1, `ticket ${ticket.status}, view ${view.status}, audit rows ${viewed}`));

    // AC3 a manual security check leaves an audit row.
    const evalRes = await call(baseUrl, 'POST', '/admin/security/evaluate', { token: A });
    const evalAudit = (await db(`select count(*)::int n from "AdminAuditLog" where "adminId"=$1 and action='security.evaluate'`, [adminId])).rows[0].n;
    out.push(row('AC3-security-evaluate-audited', evalRes.status === 200 && evalAudit === 1, `evaluate ${evalRes.status}, audit rows ${evalAudit}`));
  } finally {
    await db(`delete from "SupportMessages" where "ticketId" in (select id from "SupportTickets" where "userId" in (select id from "Users" where email like $1))`, [`lt%@example.test`]).catch(() => {});
    await db(`delete from "AdminAuditLog" where "adminId"=$1`, [adminId]);
    await db(`delete from "LoginFailures" where "key"=$1`, [adminEmail]);
    await db(`delete from "Users" where id=$1`, [adminId]);
  }
  return out;
}
