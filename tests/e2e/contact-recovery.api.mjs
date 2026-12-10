/**
 * Phase 2 SEC-36 - account takeover recovery: a login email/mobile change is announced to the old contact with a 72 h
 * undo link; support can change contact details only with recorded proof of identity. Real HTTP + PostgreSQL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));

export const name = 'Phase 2 SEC-36 - Contact change notice and undo';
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

  async function member(gender, fullName) {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `4${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName, email: `recover${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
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
  const adminEmail = `admin-recover${Date.now()}@example.test`;
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Support Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');
  const user = async (id) => (await db(`select email, mobile, "sessionVersion" from "Users" where id=$1`, [id])).rows[0];
  const uniq = () => String(Date.now()).slice(-7) + randomInt(10, 99);
  try {
    // AC1 a handover keeps the old login details for 72 hours with a hashed undo token.
    const parent = await member('female', 'Meena Shah');
    await db(`update "Users" set "profileCreatedBy"='daughter' where id=$1`, [parent.userId]);
    const before = await user(parent.userId);
    const s = uniq();
    const target = { newEmail: `daughter${s}@example.test`, countryCode: '+91', mobileNumber: `9${s.padStart(9, '0')}`.slice(0, 10) };
    const started = await call(baseUrl, 'POST', '/account/ownership-transfer', { token: parent.token, body: { ...target, currentPassword: 'Secret123' } });
    const accepted = await call(baseUrl, 'POST', '/ownership-transfer/accept', { body: { transferId: started.body?.transferId, code: started.body?.code, newPassword: 'NewSecret123' } });
    const change = (await db(`select source, "oldEmail", "oldMobile", "newEmail", "tokenHash", extract(epoch from "expiresAt" - "createdAt")::int as window from "ContactChanges" where "userId"=$1`, [parent.userId])).rows[0];
    out.push(row('AC1-handover-recorded-for-undo', accepted.status === 200 && !JSON.stringify(accepted.body).includes('undo') && change?.source === 'ownershipTransfer'
      && change.oldEmail === before.email && change.oldMobile === before.mobile && change.newEmail === target.newEmail && /^[0-9a-f]{64}$/.test(change.tokenHash)
      && change.window === 72 * 3600,
    `accept=${accepted.status} source=${change?.source} oldEmail=${change?.oldEmail === before.email} window=${JSON.stringify(change?.window)}`));

    // AC2 support recovery needs proof of identity, is audited, signs everyone out and leaves no usable password.
    const victim = await member('male', 'Rahul Mehta');
    const old = await user(victim.userId);
    const r = uniq();
    const recovered = { newEmail: `recovered${r}@example.test`, countryCode: '+91', mobileNumber: `8${r.padStart(9, '0')}`.slice(0, 10) };
    const noProof = await call(baseUrl, 'POST', `/admin/users/${victim.userId}/recover-contact`, { token: A, body: { ...recovered, proofNote: 'Checked on a call' } });
    const shortNote = await call(baseUrl, 'POST', `/admin/users/${victim.userId}/recover-contact`, { token: A, body: { ...recovered, identityProof: 'videoCall', proofNote: 'ok' } });
    const asMember = await call(baseUrl, 'POST', `/admin/users/${victim.userId}/recover-contact`, { token: victim.token, body: { ...recovered, identityProof: 'videoCall', proofNote: 'Matched face to KYC selfie on video call' } });
    const rec = await call(baseUrl, 'POST', `/admin/users/${victim.userId}/recover-contact`, { token: A, body: { ...recovered, identityProof: 'videoCall', proofNote: 'Matched face to KYC selfie on video call' } });
    const after = await user(victim.userId);
    const oldToken = await call(baseUrl, 'GET', '/account/settings', { token: victim.token });
    const oldLogin = await call(baseUrl, 'POST', '/auth/login', { body: { email: old.email, password: 'Secret123' } });
    const audits = (await db(`select action, notes from "AdminAuditLog" where "adminId"=$1`, [adminId])).rows;
    const memberAudit = (await db(`select "eventType" from "AccountAuditLog" where "userId"=$1 and "eventType" like 'contact_%'`, [victim.userId])).rows.map((x) => x.eventType);
    out.push(row('AC2-support-recovery-needs-proof', noProof.status === 400 && shortNote.status === 400 && [401, 403].includes(asMember.status) && rec.status === 200
      && after.email === recovered.newEmail && after.sessionVersion > old.sessionVersion && oldToken.status === 401 && oldLogin.status !== 200 && oldLogin.status !== 201
      && audits.some((x) => x.action === 'CONTACT_RECOVERED' && /proof=videoCall/.test(x.notes)) && memberAudit.includes('contact_recovered_by_support') && !!rec.body?.devUndoToken,
    `noProof=${noProof.status} short=${shortNote.status} member=${asMember.status} rec=${rec.status} email=${after.email === recovered.newEmail} oldToken=${oldToken.status} oldLogin=${oldLogin.status}`));

    // AC3 the old email can undo it once; bad and reused links are refused; the account is back with no usable password.
    const bad = await call(baseUrl, 'POST', '/account/contact-change/revert', { body: { token: `${rec.body?.devUndoToken?.split('.')[0]}.${'x'.repeat(43)}` } });
    const undo = await call(baseUrl, 'POST', '/account/contact-change/revert', { body: { token: rec.body?.devUndoToken } });
    const again = await call(baseUrl, 'POST', '/account/contact-change/revert', { body: { token: rec.body?.devUndoToken } });
    const restored = await user(victim.userId);
    const loginOld = await call(baseUrl, 'POST', '/auth/login', { body: { email: old.email, password: 'Secret123' } });
    const reverted = (await db(`select "eventType" from "AccountAuditLog" where "userId"=$1 and "eventType"='contact_change_reverted'`, [victim.userId])).rows.length;
    out.push(row('AC3-undo-restores-once', bad.status === 400 && bad.body?.code === 'CONTACT_REVERT_INVALID' && undo.status === 200 && again.body?.code === 'CONTACT_REVERT_INVALID'
      && restored.email === old.email && restored.mobile === old.mobile && restored.sessionVersion > after.sessionVersion && loginOld.status !== 200 && loginOld.status !== 201 && reverted === 1,
    `bad=${bad.body?.code} undo=${undo.status} again=${again.body?.code} restored=${restored.email === old.email} login=${loginOld.status} audit=${reverted}`));

    // AC4 an expired link is refused.
    const v2 = await member('female', 'Neha Desai');
    const q = uniq();
    const rec2 = await call(baseUrl, 'POST', `/admin/users/${v2.userId}/recover-contact`, { token: A, body: { newEmail: `late${q}@example.test`, identityProof: 'kycDocument', proofNote: 'Aadhaar matched the KYC record' } });
    await db(`update "ContactChanges" set "expiresAt" = now() - interval '1 minute' where "userId"=$1`, [v2.userId]);
    const late = await call(baseUrl, 'POST', '/account/contact-change/revert', { body: { token: rec2.body?.devUndoToken } });
    out.push(row('AC4-expired-link', rec2.status === 200 && late.status === 410 && late.body?.code === 'CONTACT_REVERT_EXPIRED', `rec=${rec2.status} late=${late.status} ${late.body?.code}`));
  } finally {
    await db(`delete from "AdminAuditLog" where "adminId"=$1`, [adminId]);
    await db(`delete from "ContactChanges" where "createdBy"=$1`, [adminId]);
    await db(`delete from "Users" where id=$1`, [adminId]);
  }
  return out;
}
