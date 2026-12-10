/**
 * Phase 3 story 5 - a profile manager hands the account over to the member. Real HTTP + PostgreSQL with the dev mail
 * sender (the code is returned outside production).
 */
import { randomInt } from 'node:crypto';

export const name = 'Phase 3 story 5 - ownership transfer';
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

const uniq = () => String(Date.now()).slice(-7) + randomInt(10, 99);

export async function run({ baseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);

  async function member(profileCreatedBy) {
    const s = uniq();
    const mobileNumber = `8${s.padStart(9, '0')}`.slice(0, 10);
    const email = `own${s}@example.test`;
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: 'Owner Person', email, password: 'Secret123', countryCode: '+91', mobileNumber, profileCreatedBy, gender: 'female', language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${reg.status} ${reg.text.slice(0, 200)}`);
    return { token, userId: reg.body.userId, email, mobileNumber };
  }
  const newContact = () => { const s = uniq(); return { newEmail: `Daughter${s}@Example.test`, countryCode: '+91', mobileNumber: `9${s.padStart(9, '0')}`.slice(0, 10) }; };

  // AC1 start needs the current password; a self-managed profile and taken contacts are refused.
  const parent = await member('daughter');
  const self = await member('myself');
  const target = newContact();
  const wrongPw = await call(baseUrl, 'POST', '/account/ownership-transfer', { token: parent.token, body: { ...target, currentPassword: 'Wrong1234' } });
  const selfStart = await call(baseUrl, 'POST', '/account/ownership-transfer', { token: self.token, body: { ...target, currentPassword: 'Secret123' } });
  const taken = await call(baseUrl, 'POST', '/account/ownership-transfer', { token: parent.token, body: { ...target, newEmail: self.email, currentPassword: 'Secret123' } });
  const anon = await call(baseUrl, 'POST', '/account/ownership-transfer', { body: { ...target, currentPassword: 'Secret123' } });
  out.push(row('AC1-start-guards', wrongPw.body?.code === 'OWNERSHIP_PASSWORD_INCORRECT' && selfStart.body?.code === 'OWNERSHIP_ALREADY_SELF'
    && taken.body?.code === 'OWNERSHIP_CONTACT_TAKEN' && anon.status === 401,
  `wrongPw=${wrongPw.body?.code} self=${selfStart.body?.code} taken=${taken.body?.code} anon=${anon.status}`));

  // AC2 start emails a code (returned outside production), stores only its hash, shows as pending, and is audited.
  const first = await call(baseUrl, 'POST', '/account/ownership-transfer', { token: parent.token, body: { ...target, currentPassword: 'Secret123' } });
  const restart = await call(baseUrl, 'POST', '/account/ownership-transfer', { token: parent.token, body: { ...target, currentPassword: 'Secret123' } });
  const stored = (await db(`select status, "codeHash", "newEmail", "newMobile" from "OwnershipTransfers" where "userId"=$1 order by "createdAt"`, [parent.userId])).rows;
  const status = await call(baseUrl, 'GET', '/account/ownership-transfer', { token: parent.token });
  const started = (await db(`select count(*)::int n from "AccountAuditLog" where "userId"=$1 and "eventType"='ownership_transfer_started'`, [parent.userId])).rows[0].n;
  out.push(row('AC2-start-sends-code', first.status === 201 && /^\d{6}$/.test(first.body?.code ?? '') && restart.status === 201
    && stored.length === 2 && stored[0].status === 'cancelled' && stored[1].status === 'pending' && !stored.some((r) => r.codeHash.includes(restart.body.code))
    && stored[1].newEmail === target.newEmail.toLowerCase() && stored[1].newMobile === `+91${target.mobileNumber}`
    && status.body?.pending?.id === restart.body.transferId && status.body?.profileCreatedBy === 'daughter' && started === 2,
  `first=${first.status} restart=${restart.status} rows=${stored.map((r) => r.status)} pending=${status.body?.pending?.id === restart.body?.transferId} audit=${started}`));

  // AC3 the replaced transfer's code no longer works; wrong codes count; five wrong codes lock it.
  const oldCode = await call(baseUrl, 'POST', '/ownership-transfer/accept', { body: { transferId: first.body.transferId, code: first.body.code, newPassword: 'NewSecret9' } });
  const locker = await member('son');
  const lockStart = await call(baseUrl, 'POST', '/account/ownership-transfer', { token: locker.token, body: { ...newContact(), currentPassword: 'Secret123' } });
  const wrong = lockStart.body.code === '000000' ? '111111' : '000000';
  const tries = [];
  for (let i = 0; i < 5; i += 1) {
    tries.push((await call(baseUrl, 'POST', '/ownership-transfer/accept', { body: { transferId: lockStart.body.transferId, code: wrong, newPassword: 'NewSecret9' } })).body?.code);
  }
  const afterLock = await call(baseUrl, 'POST', '/ownership-transfer/accept', { body: { transferId: lockStart.body.transferId, code: lockStart.body.code, newPassword: 'NewSecret9' } });
  out.push(row('AC3-old-code-and-lockout', oldCode.body?.code === 'OWNERSHIP_CODE_INVALID' && tries.slice(0, 4).every((c) => c === 'OWNERSHIP_CODE_INVALID')
    && tries[4] === 'OWNERSHIP_LOCKED' && afterLock.body?.code === 'OWNERSHIP_CODE_INVALID',
  `old=${oldCode.body?.code} tries=${tries.join(',')} afterLock=${afterLock.body?.code}`));

  // AC4 an expired code is refused.
  const expirer = await member('brother');
  const expStart = await call(baseUrl, 'POST', '/account/ownership-transfer', { token: expirer.token, body: { ...newContact(), currentPassword: 'Secret123' } });
  await db(`update "OwnershipTransfers" set "expiresAt"=now() - interval '1 minute' where id=$1`, [expStart.body.transferId]);
  const expired = await call(baseUrl, 'POST', '/ownership-transfer/accept', { body: { transferId: expStart.body.transferId, code: expStart.body.code, newPassword: 'NewSecret9' } });
  out.push(row('AC4-expired', expired.status === 410 && expired.body?.code === 'OWNERSHIP_EXPIRED', `expired=${expired.status}/${expired.body?.code}`));

  // AC5 accept: login details change, the profile becomes self-managed, every old session ends, the new owner signs in.
  const shortPw = await call(baseUrl, 'POST', '/ownership-transfer/accept', { body: { transferId: restart.body.transferId, code: restart.body.code, newPassword: 'short' } });
  const accept = await call(baseUrl, 'POST', '/ownership-transfer/accept', { body: { transferId: restart.body.transferId, code: restart.body.code, newPassword: 'NewSecret9' } });
  const replay = await call(baseUrl, 'POST', '/ownership-transfer/accept', { body: { transferId: restart.body.transferId, code: restart.body.code, newPassword: 'NewSecret9' } });
  const user = (await db(`select email, mobile, "profileCreatedBy"::text pcb, "emailVerified" from "Users" where id=$1`, [parent.userId])).rows[0];
  const sessions = (await db(`select count(*)::int n from "UserSessions" where "userId"=$1`, [parent.userId])).rows[0].n;
  const oldToken = await call(baseUrl, 'GET', '/account/ownership-transfer', { token: parent.token });
  const oldLogin = await call(baseUrl, 'POST', '/auth/login', { body: { email: parent.email, password: 'Secret123' } });
  const newLogin = await call(baseUrl, 'POST', '/auth/login', { body: { email: target.newEmail.toLowerCase(), password: 'NewSecret9' } });
  const completed = (await db(`select count(*)::int n from "AccountAuditLog" where "userId"=$1 and "eventType"='ownership_transfer_completed'`, [parent.userId])).rows[0].n;
  out.push(row('AC5-accept-hands-over', shortPw.status === 400 && accept.status === 200 && replay.body?.code === 'OWNERSHIP_CODE_INVALID'
    && user.email === target.newEmail.toLowerCase() && user.mobile === `+91${target.mobileNumber}` && user.pcb === 'myself' && user.emailVerified === true
    && sessions === 0 && oldToken.status === 401 && oldLogin.status === 401 && [200, 201].includes(newLogin.status) && completed === 1,
  `short=${shortPw.status} accept=${accept.status} replay=${replay.body?.code} user=${JSON.stringify(user)} sessions=${sessions} oldToken=${oldToken.status} oldLogin=${oldLogin.status} newLogin=${newLogin.status} audit=${completed}`));

  // AC6 the manager can cancel a pending handover; cancelling twice says there is nothing to cancel.
  const canceller = await member('relative');
  const cStart = await call(baseUrl, 'POST', '/account/ownership-transfer', { token: canceller.token, body: { ...newContact(), currentPassword: 'Secret123' } });
  const cancel = await call(baseUrl, 'DELETE', '/account/ownership-transfer', { token: canceller.token });
  const cancelAgain = await call(baseUrl, 'DELETE', '/account/ownership-transfer', { token: canceller.token });
  const afterCancel = await call(baseUrl, 'POST', '/ownership-transfer/accept', { body: { transferId: cStart.body.transferId, code: cStart.body.code, newPassword: 'NewSecret9' } });
  out.push(row('AC6-cancel', cancel.status === 204 && cancelAgain.body?.code === 'OWNERSHIP_NOT_PENDING' && afterCancel.body?.code === 'OWNERSHIP_CODE_INVALID',
    `cancel=${cancel.status} again=${cancelAgain.body?.code} accept=${afterCancel.body?.code}`));
  return out;
}
