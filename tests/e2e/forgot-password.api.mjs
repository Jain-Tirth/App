/**
 * Phase 1 story 11 - forgot password for members and admins (backend only).
 * HTTP + real PostgreSQL. This suite boots its OWN app instances from Backend/dist/main.js against
 * the test database so it can (a) capture the full app log and scan it for secrets, (b) restart the
 * process to prove the rate limits live in the database, (c) sign admin/member tokens with known
 * secrets (an admin token WITHOUT an `sv` claim), and (d) run the app in staging / production mode
 * to prove the fail-closed 503. The harness `baseUrl` instance is not used.
 *   dev        :3103  NODE_ENV=development (dev sender returns `resetCode` for a real account)
 *   staging    :3104  NODE_ENV=staging     (no sender)
 *   production :3105  NODE_ENV=production  (dev mail sender; must refuse to boot, so no reset can run without a real sender)
 * Every scenario uses its own X-Forwarded-For value so the 20-per-IP-per-hour limit is not shared.
 * Everything runs sequentially (known pg pool timeout risk with bursts).
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'Phase 1 story 11 - forgot password for members and admins';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const BACKEND_DIR = path.join(REPO, 'Backend');
const ART = path.join(REPO, '.loop', 'artifacts');
const req = createRequire(path.join(BACKEND_DIR, 'package.json'));
const TEST_DB = 'postgresql://postgres:postgres@localhost:5428/dhobi_matrimony_test';
const PW = 'Secret123';
const SECRETS = {
  JWT_SECRET: `e2e-member-${randomUUID()}`,
  JWT_REFRESH_SECRET: `e2e-refresh-${randomUUID()}`,
  ADMIN_JWT_SECRET: `e2e-admin-${randomUUID()}`,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startApp(port, nodeEnv, logSink) {
  const extra = nodeEnv === 'production'
    ? {
        STORAGE_PROVIDER: 's3', AWS_ACCESS_KEY_ID: 'AKIAE2EDUMMY', AWS_SECRET_ACCESS_KEY: 'e2e-dummy-secret', AWS_S3_BUCKET_DOCUMENTS: 'e2e-dummy-docs', AWS_S3_BUCKET_PHOTOS: 'e2e-dummy-photos',
        // Every other production guard satisfied without a network provider, so MAIL_PROVIDER=dev is the only thing refused.
        MAIL_PROVIDER: 'dev', PUSH_PROVIDER: 'none', SMS_PROVIDER: 'none', PAYMENT_PROVIDER: 'none',
      }
    : { STORAGE_PROVIDER: 'fake' };
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: BACKEND_DIR,
    env: { ...process.env, ...SECRETS, ...extra, DATABASE_URL: TEST_DB, PORT: String(port), NODE_ENV: nodeEnv, KYC_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), TRUST_PROXY_HOPS: '1', PAYMENT_PROVIDER: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (c) => { logSink.text += c.toString(); });
  child.stderr.on('data', (c) => { logSink.text += c.toString(); });
  const base = `http://127.0.0.1:${port}/api/v1`;
  return { child, base, port, nodeEnv, logSink };
}
async function waitUp(app) {
  for (let i = 0; i < 120; i++) {
    if (app.child.exitCode !== null) throw new Error(`${app.nodeEnv} app exited early (${app.child.exitCode}): ${app.logSink.text.slice(-600)}`);
    try { const r = await fetch(`${app.base}/consents/current`); if (r.status === 401 || r.ok) return; } catch { /* not yet */ }
    await sleep(500);
  }
  throw new Error(`${app.nodeEnv} app did not start: ${app.logSink.text.slice(-600)}`);
}
async function stopApp(app) {
  if (app.child.exitCode === null) {
    const done = new Promise((r) => app.child.once('exit', r));
    app.child.kill();
    await Promise.race([done, sleep(5000)]);
  }
}

async function call(base, method, p, { token, body, ip, headers: extra } = {}) {
  const headers = { ...(extra ?? {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  if (ip) headers['x-forwarded-for'] = ip;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const t0 = performance.now();
  const r = await fetch(`${base}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const ms = performance.now() - t0;
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* raw */ }
  return { status: r.status, body: json, text, headers: r.headers, ms };
}

export async function run({ database }) {
  const out = [];
  const db = (sql, p) => database.query(sql, p);
  const row = async (sql, p) => (await db(sql, p)).rows[0];
  const add = (ac, ok, evidence) => out.push({ ac, status: ok ? 'PASS' : 'FAIL', evidence: String(evidence).slice(0, 1200) });
  const check = async (ac, fn) => {
    try { const [ok, ev] = await fn(); add(ac, ok, ev); } catch (e) { add(ac, false, `threw ${e.stack?.split('\n').slice(0, 3).join(' / ') ?? e.message}`); }
  };
  mkdirSync(ART, { recursive: true });

  const bcrypt = req('bcrypt');
  const jwt = req('jsonwebtoken');
  const yaml = (() => { try { const y = req('js-yaml'); return (t) => y.load(t); } catch { return null; } })();
  const hashKey = (await import('node:crypto')).createHmac('sha256', SECRETS.JWT_SECRET).update('password-reset-v1').digest('hex');
  const emailKeyOf = (kind, email) => (hashKeyed(hashKey, `email:${kind}:${email}`));
  function hashKeyed(key, s) { return req('node:crypto').createHmac('sha256', key).update(s).digest('hex'); }

  const devLog = { text: '' };
  const stgLog = { text: '' };
  const prodLog = { text: '' };
  let dev = startApp(3103, 'development', devLog);
  await waitUp(dev);
  const D = (m, p, o) => call(dev.base, m, p, o);
  const newIp = () => `e2e-${randomUUID()}`;
  const nowTag = `${Date.now().toString(36)}${randomInt(1000, 9999)}`;
  const uniqEmail = (p) => `${p}.${nowTag}.${randomUUID().slice(0, 8)}@example.test`;
  const newPw = () => `Np${randomInt(1e6, 9e6)}Zq${randomInt(10, 99)}`; // 11-12 chars, unique per call
  const allCodes = [];
  const allPasswords = [];
  const wrongOf = (c) => String((Number(c) + 1) % 1000000).padStart(6, '0');
  const cheapHash = await bcrypt.hash(PW, 4);

  async function insertUser(role, prefix, status = 'active') {
    const id = randomUUID();
    const email = uniqEmail(prefix);
    await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,$2,$3,$4,$5,$6,$7)`,
      [id, `E2E ${prefix}`, email, cheapHash, `6${randomInt(100000000, 999999999)}`, role, status]);
    return { id, email, role };
  }
  async function registerMember(fullName = 'Forgot Caller') {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
    const email = uniqEmail('mem');
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await D('POST', '/auth/register', { body: { fullName, email, password: PW, countryCode: '+91', mobileNumber, profileCreatedBy: 'myself', gender: 'male', language: 'en', consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })) } });
    const ver = await D('POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    if (!reg.body?.userId || ![200, 201].includes(ver.status)) throw new Error(`register failed ${reg.status} ${ver.status} ${reg.text.slice(0, 200)}`);
    return { id: reg.body.userId, email, role: 'user' };
  }
  const memberLogin = async (m, password = PW) => {
    const r = await D('POST', '/auth/login', { body: { email: m.email, password } });
    const t = r.body?.tokens ?? r.body;
    return { status: r.status, access: t?.accessToken, refresh: t?.refreshToken, text: r.text };
  };
  const adminLogin = async (a, password = PW) => {
    const r = await D('POST', '/admin/login', { body: { email: a.email, password } });
    return { status: r.status, access: r.body?.accessToken ?? r.body?.tokens?.accessToken, text: r.text };
  };
  const forgotPath = (kind) => (kind === 'admin' ? '/admin/auth/forgot-password' : '/auth/forgot-password');
  const resetPath = (kind) => (kind === 'admin' ? '/admin/auth/reset-password' : '/auth/reset-password');
  async function forgot(kind, email, ip = newIp()) {
    const r = await D('POST', forgotPath(kind), { body: { email }, ip });
    if (r.body?.resetCode) allCodes.push(r.body.resetCode);
    return r;
  }
  async function reset(kind, email, code, newPassword, ip = newIp()) {
    allPasswords.push(newPassword);
    return D('POST', resetPath(kind), { body: { email, code, newPassword }, ip });
  }
  const lastCode = (userId) => row(`select * from "PasswordResetCodes" where "userId"=$1 order by "createdAt" desc limit 1`, [userId]);
  const volatileHeaders = new Set(['date', 'etag', 'content-length', 'x-request-id', 'keep-alive', 'connection']);
  const hdrs = (r) => JSON.stringify([...r.headers.entries()].filter(([k]) => !volatileHeaders.has(k)).sort());
  const stripCode = (r) => { const { resetCode, ...rest } = r.body ?? {}; return JSON.stringify(rest); };
  const shape = (b) => JSON.stringify({ keys: Object.keys(b ?? {}).sort(), detailKeys: Object.keys(b?.details ?? {}).sort(), code: b?.code, message: b?.message });
  const noReqId = (t) => t.replace(/"requestId":"[0-9a-f-]+"/, '"requestId":"X"'); // the envelope's per-request correlation id is the only per-call difference
  const isInvalid = (r) => r.status === 400 && r.body?.code === 'INVALID_RESET_CODE';

  // fixtures
  const M1 = await registerMember('Forgot One');
  const M2 = await registerMember('Forgot Two');
  const A1 = await insertUser('admin', 'adm1');
  const A2 = await insertUser('admin', 'adm2');
  const A3 = await insertUser('admin', 'adm3');
  const blocked = await insertUser('user', 'blk', 'blocked');
  const pending = await insertUser('user', 'pend');
  await db(`update "Users" set "deletionRequestedAt"=now(), "deletionScheduledPurgeAt"=now()+interval '30 days' where id=$1`, [pending.id]);

  // ================================================================= AC1
  const counts = async () => ({
    codes: (await row(`select count(*)::int n from "PasswordResetCodes"`)).n,
    reqs: (await row(`select count(*)::int n from "PasswordResetRequests"`)).n,
    acct: (await row(`select count(*)::int n from "AccountAuditLog" where "eventType" like 'password_reset%'`)).n,
    adm: (await row(`select count(*)::int n from "AdminAuditLog" where action like 'password_reset%'`)).n,
  });
  for (const kind of ['member', 'admin']) {
    await check(`AC1-forgot-${kind}-identical-202`, async () => {
      const real = kind === 'admin' ? A1 : M1;
      const other = kind === 'admin' ? M1 : A1; // wrong-role email
      const extraReal = kind === 'admin' ? A2 : blocked;
      const rReal = await forgot(kind, real.email);
      const rExtra = await forgot(kind, extraReal.email);
      const rPend = kind === 'member' ? await forgot(kind, pending.email) : rExtra;
      const rUnknown = await forgot(kind, uniqEmail('nobody'));
      const rOther = await forgot(kind, other.email);
      const rUpper = await forgot(kind, real.email.toUpperCase());
      const all = [rReal, rExtra, rPend, rUnknown, rOther, rUpper];
      const bodies = [rReal, rExtra, rPend, rUnknown, rOther].map(stripCode);
      const okStatus = all.every((r) => r.status === 202);
      const codeOnlyForReal = /^\d{6}$/.test(rReal.body?.resetCode ?? '') && /^\d{6}$/.test(rExtra.body?.resetCode ?? '') && /^\d{6}$/.test(rPend.body?.resetCode ?? '')
        && rUnknown.body?.resetCode === undefined && rOther.body?.resetCode === undefined && !rUnknown.text.includes('resetCode') && !rOther.text.includes('resetCode');
      const identical = new Set(bodies).size === 1 && rUnknown.text === rOther.text && hdrs(rReal) === hdrs(rUnknown) && hdrs(rUnknown) === hdrs(rOther);
      const upperOk = /^\d{6}$/.test(rUpper.body?.resetCode ?? '') && stripCode(rUpper) === bodies[0];
      return [okStatus && codeOnlyForReal && identical && upperOk,
        `statuses=${all.map((r) => r.status)}; body(real, no code)=${bodies[0]}; all bodies equal=${new Set(bodies).size === 1}; unknown vs wrong-role raw text equal=${rUnknown.text === rOther.text} (${rUnknown.text}); headers equal=${hdrs(rReal) === hdrs(rUnknown)}; resetCode present: real=${!!rReal.body?.resetCode} ${kind === 'member' ? `blocked=${!!rExtra.body?.resetCode} pendingDeletion=${!!rPend.body?.resetCode}` : `admin2=${!!rExtra.body?.resetCode}`} unknown=${!!rUnknown.body?.resetCode} wrongRole=${!!rOther.body?.resetCode}; UPPERCASE email works=${upperOk}`];
    });
    await check(`AC1-forgot-${kind}-malformed-400`, async () => {
      const before = await counts();
      const ip = newIp();
      const rs = [];
      for (const body of [{ email: 'not-an-email' }, { email: '' }, {}, { email: 123 }, { email: 'a'.repeat(250) + '@example.test' }, { email: 'a@example.test', extra: 1 }]) {
        rs.push([JSON.stringify(body).slice(0, 40), await D('POST', forgotPath(kind), { body, ip })]);
      }
      const after = await counts();
      const ipRows = (await row(`select count(*)::int n from "PasswordResetRequests" where ip=$1`, [ip])).n;
      return [rs.every(([, r]) => r.status === 400 && r.body?.code === 'VALIDATION_ERROR') && ipRows === 0 && after.reqs === before.reqs,
        rs.map(([k, r]) => `${k} -> ${r.status} ${r.body?.code}`).join('; ') + `; counter rows for ip=${ipRows}; counts unchanged=${JSON.stringify(before) === JSON.stringify(after)}`];
    });
  }

  // production: without a real mail sender the app refuses to start, so a reset can never run there unsent.
  // (Story 11 first proved a 503 at request time; a later rule moved the guard to boot, which is stricter.)
  await check('AC1-production-refuses-to-boot-without-a-mail-sender', async () => {
    const app = startApp(3105, 'production', prodLog);
    const exitCode = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 30000);
      app.child.once('exit', (code) => { clearTimeout(timer); resolve(code); });
    });
    await stopApp(app);
    let reachable = false;
    try { await fetch(`${app.base}/consents/current`); reachable = true; } catch { /* nothing listening: expected */ }
    const named = prodLog.text.includes('MAIL_PROVIDER: the dev mail sender is not allowed in production');
    const onlyMail = !/(PUSH_PROVIDER|SMS_PROVIDER|PAYMENT_PROVIDER|STORAGE_PROVIDER):/.test(prodLog.text);
    return [exitCode !== null && exitCode !== 0 && named && onlyMail && !reachable,
      `exit=${exitCode}; refusal names MAIL_PROVIDER=${named}; no other guard tripped=${onlyMail}; port 3105 reachable=${reachable}`];
  });

  // staging: fail closed at request time
  for (const [nodeEnv, port, sink] of [['staging', 3104, stgLog]]) {
    await check(`AC1-${nodeEnv}-mode-503-fail-closed`, async () => {
      const app = startApp(port, nodeEnv, sink);
      try {
        await waitUp(app);
      } catch (e) {
        await stopApp(app);
        return [false, `could not boot ${nodeEnv}: ${e.message.slice(0, 500)}`];
      }
      try {
        const before = await counts();
        const ip = newIp();
        const emails = [M1.email, uniqEmail('nobody'), A1.email, blocked.email];
        const rs = [];
        for (const [kind, p] of [['member', '/auth/forgot-password'], ['admin', '/admin/auth/forgot-password']]) {
          for (const e of emails) rs.push([`${kind} forgot ${e === M1.email ? 'member' : e === A1.email ? 'adminEmail' : e === blocked.email ? 'blocked' : 'unknown'}`, await call(app.base, 'POST', p, { body: { email: e }, ip })]);
        }
        for (const [kind, p] of [['member', '/auth/reset-password'], ['admin', '/admin/auth/reset-password']]) {
          for (const e of emails) rs.push([`${kind} reset`, await call(app.base, 'POST', p, { body: { email: e, code: '123456', newPassword: newPw() }, ip })]);
        }
        const after = await counts();
        const forgotBodies = new Set(rs.filter(([k]) => k.includes('forgot')).map(([, r]) => noReqId(r.text)));
        const resetBodies = new Set(rs.filter(([k]) => k.includes('reset')).map(([, r]) => noReqId(r.text)));
        const ok = rs.every(([, r]) => r.status === 503 && r.body?.code === 'PASSWORD_RESET_UNAVAILABLE' && !r.text.includes('resetCode'))
          && forgotBodies.size === 1 && resetBodies.size === 1 && [...forgotBodies][0] === [...resetBodies][0]
          && JSON.stringify(before) === JSON.stringify(after);
        return [ok, `NODE_ENV=${nodeEnv}: ${rs.length} requests all ${[...new Set(rs.map(([, r]) => r.status))]} code=${rs[0][1].body?.code}; one distinct body across 16 calls=${forgotBodies.size === 1 && [...forgotBodies][0] === [...resetBodies][0]} ${[...forgotBodies][0]}; no PasswordResetCodes/Requests/audit rows created=${JSON.stringify(before) === JSON.stringify(after)} (${JSON.stringify(after)})`];
      } finally {
        await stopApp(app);
      }
    });
  }

  // ================================================================= AC2
  await check('AC2-hash-only-row-and-expiry-config', async () => {
    const ip = newIp();
    const u = await insertUser('user', 'hash');
    const r = await forgot('member', u.email, ip);
    const code = r.body?.resetCode;
    const c = await lastCode(u.id);
    const minutes = (c.expiresAt - c.createdAt) / 60000;
    const leak = (await row(`select count(*)::int n from "PasswordResetCodes" where "codeHash" like '%'||$1||'%' or "requestIp" like '%'||$1||'%'`, [code])).n;
    const aud = await row(`select ip, "userAgent" from "AccountAuditLog" where "userId"=$1 and "eventType"='password_reset_requested'`, [u.id]);
    return [/^\d{6}$/.test(code) && /^[0-9a-f]{64}$/.test(c.codeHash) && c.codeHash !== code && leak === 0 && Math.abs(minutes - 15) < 0.05 && c.attempts === 0 && c.usedAt === null && c.requestIp === ip && aud.ip === ip,
      `row: codeHash=${c.codeHash.slice(0, 12)}... (64 hex), attempts=${c.attempts}, usedAt=${c.usedAt}, ttl minutes=${minutes.toFixed(3)}, requestIp=${c.requestIp === ip}; rows containing the plain code in codeHash/requestIp=${leak}`];
  });
  await check('AC2-expired-code-refused', async () => {
    const u = await insertUser('user', 'exp');
    const code = (await forgot('member', u.email)).body.resetCode;
    await db(`update "PasswordResetCodes" set "expiresAt"=now()-interval '1 second' where "userId"=$1`, [u.id]);
    const r = await reset('member', u.email, code, newPw());
    const pwSame = await bcrypt.compare(PW, (await row(`select "passwordHash" h from "Users" where id=$1`, [u.id])).h);
    // boundary: a code 1 minute before expiry still works
    const u2 = await insertUser('user', 'exp2');
    const code2 = (await forgot('member', u2.email)).body.resetCode;
    await db(`update "PasswordResetCodes" set "expiresAt"=now()+interval '1 minute' where "userId"=$1`, [u2.id]);
    const r2 = await reset('member', u2.email, code2, newPw());
    return [isInvalid(r) && pwSame && r2.status === 200, `expired -> ${r.status} ${r.body?.code}; password unchanged=${pwSame}; code with 1 minute left -> ${r2.status}`];
  });
  await check('AC2-single-use', async () => {
    const u = await insertUser('user', 'once');
    const code = (await forgot('member', u.email)).body.resetCode;
    const p1 = newPw();
    const r1 = await reset('member', u.email, code, p1);
    const r2 = await reset('member', u.email, code, newPw());
    const stillP1 = await bcrypt.compare(p1, (await row(`select "passwordHash" h from "Users" where id=$1`, [u.id])).h);
    const c = await lastCode(u.id);
    return [r1.status === 200 && isInvalid(r2) && stillP1 && c.usedAt !== null, `first ${r1.status}; replay ${r2.status} ${r2.body?.code}; password still the first new one=${stillP1}; usedAt set=${c.usedAt !== null}`];
  });
  await check('AC2-new-request-invalidates-earlier-code', async () => {
    const u = await insertUser('user', 'inval');
    const c1 = (await forgot('member', u.email)).body.resetCode;
    let c2 = (await forgot('member', u.email)).body.resetCode;
    while (c2 === c1) c2 = (await forgot('member', u.email)).body.resetCode; // 1 in 1e6
    const rows = (await db(`select "usedAt","attempts" from "PasswordResetCodes" where "userId"=$1 order by "createdAt"`, [u.id])).rows;
    const rOld = await reset('member', u.email, c1, newPw());
    const rNew = await reset('member', u.email, c2, newPw());
    return [rows.length >= 2 && rows[0].usedAt !== null && rows.at(-1).usedAt === null && isInvalid(rOld) && rNew.status === 200,
      `rows=${rows.length}; first usedAt set=${rows[0].usedAt !== null}; newest open=${rows.at(-1).usedAt === null}; old code -> ${rOld.status} ${rOld.body?.code}; new code -> ${rNew.status}`];
  });

  // ================================================================= AC3
  await check('AC3-member-reset-then-login', async () => {
    const before = await memberLogin(M1);
    const code = (await forgot('member', M1.email)).body.resetCode;
    const np = newPw();
    const r = await reset('member', M1.email, code, np);
    const newLogin = await memberLogin(M1, np);
    const oldLogin = await memberLogin(M1, PW);
    M1.pw = np;
    return [[200, 201].includes(before.status) && r.status === 200 && [200, 201].includes(newLogin.status) && !!newLogin.access && oldLogin.status === 401,
      `login before=${before.status}; reset -> ${r.status} ${r.text}; POST /auth/login new password -> ${newLogin.status}; old password -> ${oldLogin.status}`];
  });
  await check('AC3-admin-reset-then-login', async () => {
    const before = await adminLogin(A1);
    const code = (await forgot('admin', A1.email)).body.resetCode;
    const np = newPw();
    const r = await reset('admin', A1.email, code, np);
    const newLogin = await adminLogin(A1, np);
    const oldLogin = await adminLogin(A1, PW);
    A1.pw = np;
    return [[200, 201].includes(before.status) && r.status === 200 && [200, 201].includes(newLogin.status) && !!newLogin.access && oldLogin.status === 401,
      `login before=${before.status}; reset -> ${r.status} ${r.text}; POST /admin/login new password -> ${newLogin.status}; old password -> ${oldLogin.status}`];
  });
  await check('AC3-roles-do-not-cross', async () => {
    // an admin code cannot reset the member account of the same words and vice versa; a member cannot reset via the admin endpoint
    const u = await insertUser('user', 'cross');
    const code = (await forgot('member', u.email)).body.resetCode;
    const viaAdmin = await reset('admin', u.email, code, newPw());
    const stillOk = await reset('member', u.email, code, newPw());
    return [isInvalid(viaAdmin) && stillOk.status === 200, `member code on admin endpoint -> ${viaAdmin.status} ${viaAdmin.body?.code}; same code on member endpoint -> ${stillOk.status}`];
  });

  // ================================================================= AC4
  await check('AC4-identical-invalid-bodies', async () => {
    const live = await insertUser('user', 'live');
    const codeLive = (await forgot('member', live.email)).body.resetCode;
    const wrong = await reset('member', live.email, wrongOf(codeLive), newPw());
    const expU = await insertUser('user', 'exp4');
    const codeExp = (await forgot('member', expU.email)).body.resetCode;
    await db(`update "PasswordResetCodes" set "expiresAt"=now()-interval '1 minute' where "userId"=$1`, [expU.id]);
    const expired = await reset('member', expU.email, codeExp, newPw());
    const usedU = await insertUser('user', 'used4');
    const codeUsed = (await forgot('member', usedU.email)).body.resetCode;
    await reset('member', usedU.email, codeUsed, newPw());
    const used = await reset('member', usedU.email, codeUsed, newPw());
    const unknown = await reset('member', uniqEmail('ghost'), '123456', newPw());
    const A4 = await insertUser('admin', 'adm4');
    const adminCode = (await forgot('admin', A4.email)).body.resetCode;
    const wrongRole = await reset('member', A4.email, adminCode, newPw()); // admin email + its own valid code on the member endpoint
    const adminWrongRole = await reset('admin', live.email, codeLive, newPw()); // member email + valid code on admin endpoint
    const noCodeYet = await insertUser('user', 'nocode');
    const none = await reset('member', noCodeYet.email, '000000', newPw());
    const malformed = await reset('member', live.email, 'abc', newPw());
    const all = [wrong, expired, used, unknown, wrongRole, adminWrongRole, none, malformed];
    const texts = new Set(all.map((r) => noReqId(r.text)));
    const adminStillOk = (await reset('admin', A4.email, adminCode, newPw())).status;
    return [all.every(isInvalid) && texts.size === 1 && adminStillOk === 200 && all.every((r) => !r.text.includes(codeLive)),
      `statuses=${all.map((r) => r.status)}; codes=${[...new Set(all.map((r) => r.body?.code))]}; distinct bodies=${texts.size} -> ${[...texts][0]}; causes: wrong, expired, used, unknown email, admin email+valid code on member endpoint, member email+valid code on admin endpoint, no code, malformed code; the admin's own code afterwards still works (${adminStillOk})`];
  });
  await check('AC4-fifth-wrong-attempt-invalidates', async () => {
    const u = await insertUser('user', 'five');
    const code = (await forgot('member', u.email)).body.resetCode;
    const wr = wrongOf(code);
    const statuses = [];
    const attempts = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await reset('member', u.email, wr, newPw())).status);
      attempts.push((await lastCode(u.id)).attempts);
    }
    const c = await lastCode(u.id);
    const right = await reset('member', u.email, code, newPw());
    const pwSame = await bcrypt.compare(PW, (await row(`select "passwordHash" h from "Users" where id=$1`, [u.id])).h);
    return [statuses.every((s) => s === 400) && attempts.join() === '1,2,3,4,5' && c.usedAt !== null && isInvalid(right) && pwSame,
      `5 wrong -> ${statuses}; attempts per row after each=${attempts}; row usedAt set=${c.usedAt !== null}; correct code afterwards -> ${right.status} ${right.body?.code}; password unchanged=${pwSame}`];
  });
  await check('AC4-correct-after-four-wrong-works', async () => {
    const u = await insertUser('user', 'four');
    const code = (await forgot('member', u.email)).body.resetCode;
    for (let i = 0; i < 4; i++) await reset('member', u.email, wrongOf(code), newPw());
    const mid = await lastCode(u.id);
    const np = newPw();
    const right = await reset('member', u.email, code, np);
    const ok = await bcrypt.compare(np, (await row(`select "passwordHash" h from "Users" where id=$1`, [u.id])).h);
    return [mid.attempts === 4 && mid.usedAt === null && right.status === 200 && ok, `after 4 wrong attempts=${mid.attempts} usedAt=${mid.usedAt}; correct -> ${right.status}; password now the new one=${ok}`];
  });
  await check('AC4-new-code-after-lockout-works', async () => {
    const u = await insertUser('user', 'relock');
    const code = (await forgot('member', u.email)).body.resetCode;
    for (let i = 0; i < 5; i++) await reset('member', u.email, wrongOf(code), newPw());
    const c2 = (await forgot('member', u.email)).body.resetCode;
    const r = await reset('member', u.email, c2, newPw());
    return [r.status === 200, `fresh code after a lockout -> ${r.status}`];
  });

  // ================================================================= AC5
  await check('AC5-member-sessions-end-others-unaffected', async () => {
    const s1 = await memberLogin(M1, M1.pw ?? PW);
    const s2 = await memberLogin(M2);
    const pre = await D('GET', '/account/settings', { token: s1.access });
    const preRef = await D('POST', '/auth/refresh', { body: { refreshToken: s1.refresh } });
    const s1b = await memberLogin(M1, M1.pw ?? PW); // fresh pair, since a refresh may rotate
    const svBefore = (await row(`select "sessionVersion" v from "Users" where id=$1`, [M1.id])).v;
    const sessionRowsBefore = (await row(`select count(*)::int n from "UserSessions" where "userId"=$1`, [M1.id])).n;
    const code = (await forgot('member', M1.email)).body.resetCode;
    const np = newPw();
    const r = await reset('member', M1.email, code, np);
    const svAfter = (await row(`select "sessionVersion" v from "Users" where id=$1`, [M1.id])).v;
    const sessionRowsAfter = (await row(`select count(*)::int n from "UserSessions" where "userId"=$1`, [M1.id])).n;
    const oldAccess = await D('GET', '/account/settings', { token: s1b.access });
    const oldAccess1 = await D('GET', '/account/settings', { token: s1.access });
    const oldRefresh = await D('POST', '/auth/refresh', { body: { refreshToken: s1b.refresh } });
    const otherAccess = await D('GET', '/account/settings', { token: s2.access });
    const otherRefresh = await D('POST', '/auth/refresh', { body: { refreshToken: s2.refresh } });
    const fresh = await memberLogin(M1, np);
    const freshUse = await D('GET', '/account/settings', { token: fresh.access });
    M1.pw = np;
    return [pre.status === 200 && [200, 201].includes(preRef.status) && sessionRowsBefore === 1 && r.status === 200 && svAfter === svBefore + 1 && sessionRowsAfter === 0
      && oldAccess.status === 401 && oldAccess1.status === 401 && oldRefresh.status === 401 && otherAccess.status === 200 && [200, 201].includes(otherRefresh.status) && freshUse.status === 200,
      `before reset: access ${pre.status}, refresh ${preRef.status}, UserSessions rows=${sessionRowsBefore}, sv=${svBefore}; reset ${r.status}; sv=${svAfter}, UserSessions rows=${sessionRowsAfter}; old access ${oldAccess.status}/${oldAccess1.status}, old POST /auth/refresh ${oldRefresh.status}; second member M2 access ${otherAccess.status}, refresh ${otherRefresh.status}; fresh login after reset -> access ${freshUse.status}`];
  });
  await check('AC5-admin-sessions-end-others-unaffected-and-no-sv-token', async () => {
    const A = '/admin/profiles/pending';
    const t1 = await adminLogin(A1, A1.pw ?? PW);
    const t2 = await adminLogin(A2, PW);
    const claims = JSON.parse(Buffer.from(t1.access.split('.')[1], 'base64url').toString());
    const noSvToken = jwt.sign({ sub: A3.id, email: A3.email, role: 'admin' }, SECRETS.ADMIN_JWT_SECRET, { expiresIn: 600 });
    const wrongSvToken = jwt.sign({ sub: A2.id, email: A2.email, role: 'admin', sv: 99 }, SECRETS.ADMIN_JWT_SECRET, { expiresIn: 600 });
    const unknownSub = jwt.sign({ sub: randomUUID(), email: 'x@example.test', role: 'admin', sv: 0 }, SECRETS.ADMIN_JWT_SECRET, { expiresIn: 600 });
    const pre = { t1: (await D('GET', A, { token: t1.access })).status, t2: (await D('GET', A, { token: t2.access })).status, noSv: (await D('GET', A, { token: noSvToken })).status, wrongSv: (await D('GET', A, { token: wrongSvToken })).status, unknownSub: (await D('GET', A, { token: unknownSub })).status };
    const code = (await forgot('admin', A1.email)).body.resetCode;
    const np = newPw();
    const r = await reset('admin', A1.email, code, np);
    const post = { t1: (await D('GET', A, { token: t1.access })).status, t2: (await D('GET', A, { token: t2.access })).status, noSv: (await D('GET', A, { token: noSvToken })).status };
    A1.pw = np;
    const fresh = await adminLogin(A1, np);
    const freshUse = (await D('GET', A, { token: fresh.access })).status;
    // the no-sv token keeps working until ITS account resets
    const codeA3 = (await forgot('admin', A3.email)).body.resetCode;
    const rA3 = await reset('admin', A3.email, codeA3, newPw());
    const noSvAfterOwnReset = (await D('GET', A, { token: noSvToken })).status;
    const sv = (await row(`select "sessionVersion" v from "Users" where id=$1`, [A3.id])).v;
    const dbSv = (await row(`select "sessionVersion" v from "Users" where id=$1`, [A1.id])).v;
    return [claims.sv === dbSv - 1 && pre.t1 === 200 && pre.t2 === 200 && pre.noSv === 200 && pre.wrongSv === 401 && pre.unknownSub === 401 && r.status === 200 && post.t1 === 401 && post.t2 === 200 && post.noSv === 200 && freshUse === 200 && rA3.status === 200 && noSvAfterOwnReset === 401 && sv === 1,
      `login token carries sv=${claims.sv}; before reset: A1 ${pre.t1}, A2 ${pre.t2}, token WITHOUT sv for A3 ${pre.noSv}, sv=99 mismatch ${pre.wrongSv}, token for non-existent admin id ${pre.unknownSub}; A1 reset ${r.status}; after: A1 old token ${post.t1}, A2 token ${post.t2}, A3 no-sv token ${post.noSv}, A1 fresh login token ${freshUse}; then A3 resets (${rA3.status}, sv=${sv}) -> its no-sv token ${noSvAfterOwnReset}`];
  });

  // ================================================================= AC6
  await check('AC6-sixth-request-per-email-429-same-shape-restart-safe', async () => {
    const real = await insertUser('user', 'rate');
    const ghost = uniqEmail('rateghost');
    const results = {};
    for (const [label, email] of [['existing', real.email], ['unknown', ghost]]) {
      const five = [];
      for (let i = 0; i < 5; i++) five.push((await forgot('member', email)).status);
      results[label] = { five, key: emailKeyOf('member', email) };
    }
    const rowsBefore = { existing: (await row(`select count(*)::int n from "PasswordResetRequests" where "emailKey"=$1`, [results.existing.key])).n, unknown: (await row(`select count(*)::int n from "PasswordResetRequests" where "emailKey"=$1`, [results.unknown.key])).n };
    const codesBefore = (await row(`select count(*)::int n from "PasswordResetCodes" where "userId"=$1`, [real.id])).n;
    const auditBefore = (await row(`select count(*)::int n from "AccountAuditLog" where "userId"=$1 and "eventType"='password_reset_requested'`, [real.id])).n;
    // restart the process: nothing in memory can be carrying the count
    await stopApp(dev);
    dev = startApp(3103, 'development', devLog);
    await waitUp(dev);
    const sixthReal = await forgot('member', real.email);
    const sixthGhost = await forgot('member', ghost);
    const codesAfter = (await row(`select count(*)::int n from "PasswordResetCodes" where "userId"=$1`, [real.id])).n;
    const auditAfter = (await row(`select count(*)::int n from "AccountAuditLog" where "userId"=$1 and "eventType"='password_reset_requested'`, [real.id])).n;
    const rowsAfter = (await row(`select count(*)::int n from "PasswordResetRequests" where "emailKey"=$1`, [results.existing.key])).n;
    const ra = (r) => Number(r.headers.get('retry-after'));
    const shapesEqual = noReqId(sixthReal.text).replace(/\d+/g, 'N') === noReqId(sixthGhost.text).replace(/\d+/g, 'N') && shape(sixthReal.body) === shape(sixthGhost.body);
    return [results.existing.five.every((s) => s === 202) && results.unknown.five.every((s) => s === 202) && rowsBefore.existing === 5 && rowsBefore.unknown === 5
      && sixthReal.status === 429 && sixthGhost.status === 429 && sixthReal.body?.code === 'RATE_LIMITED' && sixthGhost.body?.code === 'RATE_LIMITED'
      && ra(sixthReal) > 3000 && ra(sixthReal) <= 3600 && ra(sixthGhost) > 3000 && ra(sixthGhost) <= 3600 && Math.abs(ra(sixthReal) - ra(sixthGhost)) <= 5
      && shapesEqual && !sixthReal.text.includes('resetCode') && codesAfter === codesBefore && auditAfter === auditBefore && rowsAfter === 5,
      `5 requests each -> ${results.existing.five}/${results.unknown.five}; PasswordResetRequests rows for the hashed email keys=${rowsBefore.existing}/${rowsBefore.unknown}; app process restarted; 6th existing -> ${sixthReal.status} ${sixthReal.text} Retry-After=${sixthReal.headers.get('retry-after')}; 6th unknown -> ${sixthGhost.status} ${sixthGhost.text} Retry-After=${sixthGhost.headers.get('retry-after')}; shapes equal=${shapesEqual}; the limited call made no code row (${codesBefore}->${codesAfter}), no audit row (${auditBefore}->${auditAfter}), no counter row (${rowsAfter})`];
  });
  await check('AC6-admin-endpoint-same-limit', async () => {
    const A = await insertUser('admin', 'adrate');
    const s = [];
    for (let i = 0; i < 5; i++) s.push((await forgot('admin', A.email)).status);
    const sixth = await forgot('admin', A.email);
    const sixthGhost = await forgot('admin', uniqEmail('adghost'), newIp());
    const kindRows = (await row(`select count(*)::int n from "PasswordResetRequests" where "kind"='admin' and "emailKey"=$1`, [emailKeyOf('admin', A.email)])).n;
    return [s.every((x) => x === 202) && sixth.status === 429 && sixth.body?.code === 'RATE_LIMITED' && Number(sixth.headers.get('retry-after')) > 0 && sixthGhost.status === 202 && kindRows === 5,
      `5 -> ${s}; 6th -> ${sixth.status} ${sixth.body?.code} Retry-After=${sixth.headers.get('retry-after')}; unrelated unknown admin email still 202=${sixthGhost.status === 202}; counter rows kind=admin=${kindRows}`];
  });
  await check('AC6-ip-limit-20-per-hour', async () => {
    const ip = newIp();
    const s = [];
    for (let i = 0; i < 20; i++) s.push((await forgot(i % 2 ? 'admin' : 'member', uniqEmail('ipn'), ip)).status);
    const rows20 = (await row(`select count(*)::int n from "PasswordResetRequests" where ip=$1`, [ip])).n;
    const real = await insertUser('user', 'iprl');
    const c1 = await forgot('member', real.email, ip);
    const c2 = await forgot('member', uniqEmail('ipghost'), ip);
    const rowsAfter = (await row(`select count(*)::int n from "PasswordResetRequests" where ip=$1`, [ip])).n;
    const codeRows = (await row(`select count(*)::int n from "PasswordResetCodes" where "userId"=$1`, [real.id])).n;
    const other = await forgot('member', real.email, newIp());
    return [s.every((x) => x === 202) && rows20 === 20 && c1.status === 429 && c2.status === 429 && c1.body?.code === 'RATE_LIMITED' && noReqId(c1.text).replace(/\d+/g, 'N') === noReqId(c2.text).replace(/\d+/g, 'N') && Number(c1.headers.get('retry-after')) > 0 && rowsAfter === 20 && codeRows === 0 && other.status === 202,
      `20 requests from one ip (mixed member/admin endpoints, distinct unknown emails) -> all 202; counter rows for ip=${rows20}; 21st existing email -> ${c1.status} ${c1.body?.code} Retry-After=${c1.headers.get('retry-after')}; 21st unknown email -> ${c2.status}; counter rows still ${rowsAfter}; limited request created ${codeRows} codes; same email from another ip -> ${other.status}`];
  });

  // ================================================================= AC7
  await check('AC7-password-unchanged-and-code-kept', async () => {
    const u = await insertUser('user', 'same');
    const code = (await forgot('member', u.email)).body.resetCode;
    const same = await reset('member', u.email, code, PW);
    const c = await lastCode(u.id);
    const sv0 = (await row(`select "sessionVersion" v from "Users" where id=$1`, [u.id])).v;
    const ok = await reset('member', u.email, code, newPw());
    return [same.status === 400 && same.body?.code === 'PASSWORD_UNCHANGED' && c.usedAt === null && c.attempts === 0 && sv0 === 0 && ok.status === 200,
      `new==current -> ${same.status} ${same.text}; code row still open attempts=${c.attempts} usedAt=${c.usedAt}; sessionVersion=${sv0}; same code with a different password -> ${ok.status}`];
  });
  await check('AC7-password-rules-field-level-and-unknown-keys', async () => {
    const u = await insertUser('user', 'rules');
    const code = (await forgot('member', u.email)).body.resetCode;
    const cases = [['short', { newPassword: 'Ab1' }], ['empty', { newPassword: '' }], ['21 chars', { newPassword: 'A1b'.repeat(7) }], ['not a string', { newPassword: 12345678 }], ['missing', {}]];
    const rs = [];
    for (const [label, extra] of cases) rs.push([label, await D('POST', '/auth/reset-password', { body: { email: u.email, code, ...extra }, ip: newIp() })]);
    const adminShort = await D('POST', '/admin/auth/reset-password', { body: { email: A2.email, code: '123456', newPassword: 'x' }, ip: newIp() });
    const unk = [];
    for (const extra of [{ role: 'admin' }, { userId: u.id }, { extra: 1 }]) unk.push(await D('POST', '/auth/reset-password', { body: { email: u.email, code, newPassword: newPw(), ...extra }, ip: newIp() }));
    const fieldIssue = (r) => (r.body?.details?.issues ?? []).some((i) => /^newPassword /.test(i));
    const c = await lastCode(u.id);
    const sv = (await row(`select "sessionVersion" v from "Users" where id=$1`, [u.id])).v;
    return [rs.every(([, r]) => r.status === 400 && r.body?.code === 'VALIDATION_ERROR' && fieldIssue(r)) && adminShort.status === 400 && fieldIssue(adminShort)
      && unk.every((r) => r.status === 400 && r.body?.code === 'VALIDATION_ERROR') && c.attempts === 0 && c.usedAt === null && sv === 0,
      `${rs.map(([l, r]) => `${l}: ${r.status} ${JSON.stringify(r.body?.details?.issues)}`).join('; ')}; admin endpoint short -> ${adminShort.status}; unknown keys role/userId/extra -> ${unk.map((r) => `${r.status} ${JSON.stringify(r.body?.details?.issues)}`).join(' | ')}; validation failures did not touch the code (attempts=${c.attempts}) or the account (sv=${sv})`];
  });
  await check('AC7-same-rule-as-registration-length-only', async () => {
    // registration's rule is Length(8,20) only: 8 and 20 chars accepted on reset, 7 and 21 refused
    const out8 = []; 
    for (const [label, pw, expect] of [['8 chars', 'abcdefgh', 200], ['20 chars', 'abcdefghij1234567890', 200], ['7 chars', 'abcdefg', 400], ['21 chars', 'abcdefghij12345678901', 400]]) {
      const u = await insertUser('user', 'len');
      const code = (await forgot('member', u.email)).body.resetCode;
      const r = await reset('member', u.email, code, pw);
      out8.push([label, r.status, expect]);
    }
    return [out8.every(([, s, e]) => s === e), out8.map(([l, s, e]) => `${l} -> ${s} (want ${e})`).join('; ')];
  });

  // ================================================================= AC8
  await check('AC8-audit-rows-member', async () => {
    const u = await insertUser('user', 'audm');
    const ip = newIp();
    const base = await counts();
    const ghost = await forgot('member', uniqEmail('audghost'), ip);
    const wrongRole = await forgot('member', A3.email, ip);
    const afterGhost = await counts();
    const r1 = await forgot('member', u.email, ip);
    const rows1 = (await db(`select "eventType", ip, "userAgent" from "AccountAuditLog" where "userId"=$1 order by "createdAt"`, [u.id])).rows;
    const reset1 = await D('POST', '/auth/reset-password', { body: { email: u.email, code: r1.body.resetCode, newPassword: newPw() }, ip, headers: { 'user-agent': 'e2e-ua/1.0' } });
    allPasswords.push('');
    const rows2 = (await db(`select "eventType", ip, "userAgent" from "AccountAuditLog" where "userId"=$1 order by "createdAt"`, [u.id])).rows;
    const admRows = (await row(`select count(*)::int n from "AdminAuditLog" where "targetId"=$1`, [u.id])).n;
    return [ghost.status === 202 && wrongRole.status === 202 && afterGhost.acct === base.acct && afterGhost.adm === base.adm && rows1.length === 1 && rows1[0].eventType === 'password_reset_requested' && rows1[0].ip === ip
      && reset1.status === 200 && rows2.map((r) => r.eventType).join() === 'password_reset_requested,password_reset_completed' && rows2[1].ip === ip && rows2[1].userAgent === 'e2e-ua/1.0' && admRows === 0,
      `unknown + wrong-role (admin email) requests wrote no audit rows (member ${base.acct}->${afterGhost.acct}, admin ${base.adm}->${afterGhost.adm}); after forgot: ${JSON.stringify(rows1)}; after reset: ${rows2.map((r) => r.eventType)} ip=${rows2[1]?.ip === ip} ua=${rows2[1]?.userAgent}; AdminAuditLog rows about this member=${admRows}`];
  });
  await check('AC8-audit-rows-admin', async () => {
    const a = await insertUser('admin', 'auda');
    const ip = newIp();
    const base = await counts();
    await forgot('admin', uniqEmail('adghost2'), ip);
    await forgot('admin', M2.email, ip);
    const afterGhost = await counts();
    const r1 = await forgot('admin', a.email, ip);
    const reset1 = await reset('admin', a.email, r1.body.resetCode, newPw(), ip);
    const rows = (await db(`select action, "adminId", "targetId", "requestId", "ipAddress", "userAgent" from "AdminAuditLog" where "adminId"=$1 order by "createdAt"`, [a.id])).rows;
    const memberLeak = (await row(`select count(*)::int n from "AccountAuditLog" where "userId"=$1`, [a.id])).n;
    return [afterGhost.adm === base.adm && afterGhost.acct === base.acct && reset1.status === 200 && rows.map((r) => r.action).join() === 'password_reset_requested,password_reset_completed' && rows.every((r) => r.targetId === a.id && r.ipAddress === ip) && memberLeak === 0,
      `unknown/wrong-role (member email) requests wrote no rows (${base.adm}->${afterGhost.adm}); AdminAuditLog rows=${JSON.stringify(rows.map((r) => ({ a: r.action, self: r.adminId === a.id && r.targetId === a.id, ip: r.ipAddress === ip, reqId: r.requestId })))}; AccountAuditLog rows for the admin=${memberLeak}`];
  });
  await check('AC8-rate-limited-request-writes-no-audit', async () => {
    const u = await insertUser('user', 'audrl');
    for (let i = 0; i < 5; i++) await forgot('member', u.email);
    const n1 = (await row(`select count(*)::int n from "AccountAuditLog" where "userId"=$1 and "eventType"='password_reset_requested'`, [u.id])).n;
    const r = await forgot('member', u.email);
    const n2 = (await row(`select count(*)::int n from "AccountAuditLog" where "userId"=$1 and "eventType"='password_reset_requested'`, [u.id])).n;
    return [r.status === 429 && n1 === 5 && n2 === 5, `5 audited requests=${n1}; 6th -> ${r.status}; audit rows after=${n2}`];
  });
  await check('AC8-purge-anonymises-audit-and-removes-codes', async () => {
    const p = await insertUser('user', 'purge');
    const adminA = await insertUser('admin', 'purgeadm');
    const ip = newIp();
    const f = await forgot('member', p.email, ip);
    await reset('member', p.email, f.body.resetCode, newPw(), ip);
    await forgot('member', p.email, ip); // leave an open code too
    const codesBefore = (await row(`select count(*)::int n from "PasswordResetCodes" where "userId"=$1`, [p.id])).n;
    const auditBefore = (await db(`select id, "userId", ip, "userAgent", "eventType" from "AccountAuditLog" where "userId"=$1 and "eventType" like 'password_reset%'`, [p.id])).rows;
    const ids = auditBefore.map((r) => r.id);
    const adminRowBefore = (await row(`select count(*)::int n from "AdminAuditLog" where "adminId"=$1`, [adminA.id])).n;
    await db(`update "Users" set "deletionRequestedAt"=now()-interval '31 days', "deletionScheduledPurgeAt"=now()-interval '1 second' where id=$1`, [p.id]);
    let r;
    for (let i = 1; i <= 3; i++) {
      r = spawnSync('npm', ['run', 'account:purge'], { cwd: BACKEND_DIR, env: { ...process.env, DATABASE_URL: TEST_DB }, encoding: 'utf8', shell: true });
      if (r.status === 0 || !/connection timeout|initial ping failed/i.test(r.stdout + r.stderr)) break;
    }
    const codesAfter = (await row(`select count(*)::int n from "PasswordResetCodes" where "userId"=$1`, [p.id])).n;
    const userAfter = (await row(`select count(*)::int n from "Users" where id=$1`, [p.id])).n;
    const auditAfter = (await db(`select id, "userId", ip, "userAgent", "eventType" from "AccountAuditLog" where id = any($1::uuid[])`, [ids])).rows;
    return [r.status === 0 && /Account purge finished: [1-9]\d* purged, 0 failed/.test(r.stdout) && codesBefore === 2 && codesAfter === 0 && userAfter === 0 && auditBefore.length === 3 && auditAfter.length === 3
      && auditAfter.every((a) => a.userId === null && a.ip === '' && a.userAgent === '') && auditAfter.map((a) => a.eventType).sort().join() === auditBefore.map((a) => a.eventType).sort().join(),
      `purge exit ${r.status} ${r.stdout.trim().split('\n').pop()}; PasswordResetCodes rows ${codesBefore}->${codesAfter}; Users row gone=${userAfter === 0}; AccountAuditLog password_reset rows ${auditBefore.length} before, ${auditAfter.length} after, all userId NULL / ip '' / userAgent ''=${auditAfter.every((a) => a.userId === null && a.ip === '' && a.userAgent === '')}; stderr=${r.stderr.slice(-150)}`];
  });
  await check('AC8-append-only-still-enforced-for-new-events', async () => {
    const row1 = await row(`select id from "AccountAuditLog" where "eventType"='password_reset_completed' limit 1`);
    const tries = {};
    for (const [k, sql] of Object.entries({ update: `update "AccountAuditLog" set "eventType"='logout_all' where id='${row1.id}'`, delete: `delete from "AccountAuditLog" where id='${row1.id}'` })) {
      try { await db(sql); tries[k] = 'ALLOWED'; } catch (e) { tries[k] = e.message.slice(0, 80); }
    }
    return [Object.values(tries).every((v) => v !== 'ALLOWED'), JSON.stringify(tries)];
  });

  // ================================================================= AC9
  await check('AC9-timing-existing-vs-unknown', async () => {
    const N = 15;
    const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
    const res = {};
    for (const kind of ['member', 'admin']) {
      const pool = [];
      for (let i = 0; i < N + 2; i++) pool.push(await insertUser(kind === 'admin' ? 'admin' : 'user', `tm${kind[0]}`));
      for (let i = 0; i < 2; i++) { await forgot(kind, pool[N + i].email); await forgot(kind, uniqEmail('warm')); } // warm up
      const ex = []; const un = [];
      for (let i = 0; i < N; i++) {
        const a = await D('POST', forgotPath(kind), { body: { email: pool[i].email }, ip: newIp() });
        if (a.body?.resetCode) allCodes.push(a.body.resetCode);
        const b = await D('POST', forgotPath(kind), { body: { email: uniqEmail('tmghost') }, ip: newIp() });
        ex.push(a.ms); un.push(b.ms);
      }
      res[kind] = { ex: med(ex), un: med(un), diff: med(ex) - med(un), exMin: Math.min(...ex), unMin: Math.min(...un), exMax: Math.max(...ex), unMax: Math.max(...un) };
    }
    const f = (n) => n.toFixed(1);
    const TOL = 75;
    return [['member', 'admin'].every((k) => Math.abs(res[k].diff) < TOL),
      `15 interleaved samples each over HTTP, tolerance ${TOL} ms on the median difference: ` + ['member', 'admin'].map((k) => `${k}: median existing ${f(res[k].ex)} ms, median unknown ${f(res[k].un)} ms, difference ${f(res[k].diff)} ms (existing min/max ${f(res[k].exMin)}/${f(res[k].exMax)}, unknown ${f(res[k].unMin)}/${f(res[k].unMax)})`).join('; ')];
  });

  // ================================================================= AC11
  await check('AC11-openapi-four-endpoints', async () => {
    if (!yaml) return [false, 'js-yaml not resolvable from Backend'];
    const doc = yaml(readFileSync(path.join(BACKEND_DIR, 'openapi.yaml'), 'utf8'));
    const resolve = (o) => { let x = o; while (x?.$ref) x = x.$ref.replace('#/', '').split('/').reduce((a, k) => a[k], doc); return x; };
    const problems = [];
    const env = resolve({ $ref: '#/components/schemas/ErrorEnvelope' });
    const specs = {
      '/auth/forgot-password': { st: ['202', '400', '429', '503'], req: ['email'], props: ['email'] },
      '/admin/auth/forgot-password': { st: ['202', '400', '429', '503'], req: ['email'], props: ['email'] },
      '/auth/reset-password': { st: ['200', '400', '503'], req: ['email', 'code', 'newPassword'], props: ['email', 'code', 'newPassword'] },
      '/admin/auth/reset-password': { st: ['200', '400', '503'], req: ['email', 'code', 'newPassword'], props: ['email', 'code', 'newPassword'] },
    };
    const summary = [];
    for (const [p, s] of Object.entries(specs)) {
      const op = doc.paths?.[p]?.post;
      if (!op) { problems.push(`${p} missing`); continue; }
      const st = Object.keys(op.responses).sort();
      if (st.join() !== s.st.join()) problems.push(`${p} statuses ${st} want ${s.st}`);
      if (JSON.stringify(op.security) !== '[]') problems.push(`${p} security should be [] (public)`);
      const schema = resolve(op.requestBody?.content?.['application/json']?.schema);
      if (!op.requestBody?.required) problems.push(`${p} requestBody not required`);
      if (schema?.additionalProperties !== false) problems.push(`${p} additionalProperties not false`);
      if ([...(schema?.required ?? [])].sort().join() !== [...s.req].sort().join()) problems.push(`${p} required ${schema?.required}`);
      if (Object.keys(schema?.properties ?? {}).sort().join() !== [...s.props].sort().join()) problems.push(`${p} props ${Object.keys(schema?.properties ?? {})}`);
      if (schema?.properties?.email?.format !== 'email' || schema.properties.email.maxLength !== 254) problems.push(`${p} email format/maxLength`);
      if (s.props.includes('newPassword') && !(schema.properties.newPassword.minLength === 8 && schema.properties.newPassword.maxLength === 20)) problems.push(`${p} newPassword 8..20`);
      if (s.props.includes('code') && !(schema.properties.code.minLength === 1 && schema.properties.code.maxLength === 32)) problems.push(`${p} code 1..32`);
      for (const code of Object.keys(op.responses)) {
        const resp = resolve(op.responses[code]);
        const body = resp?.content?.['application/json']?.schema;
        if (['400', '429', '503'].includes(code) && body?.$ref !== '#/components/schemas/ErrorEnvelope') problems.push(`${p} ${code} body is not the ErrorEnvelope (${JSON.stringify(body)})`);
        if (!resp?.description) problems.push(`${p} ${code} no description`);
        if (code === '429' && resp.headers?.['Retry-After']?.schema?.type !== 'integer') problems.push(`${p} 429 Retry-After header not documented`);
        if (code === '202' && !(body?.required?.includes('message') && body.properties?.resetCode?.pattern)) problems.push(`${p} 202 body message/resetCode`);
        if (code === '200' && !body?.required?.includes('message')) problems.push(`${p} 200 body message`);
      }
      const text = JSON.stringify(op.responses) + JSON.stringify(Object.values(op.responses).map(resolve));
      const wantCodes = { '/auth/forgot-password': ['RATE_LIMITED', 'PASSWORD_RESET_UNAVAILABLE'], '/admin/auth/forgot-password': ['RATE_LIMITED', 'PASSWORD_RESET_UNAVAILABLE'], '/auth/reset-password': ['INVALID_RESET_CODE', 'PASSWORD_UNCHANGED', 'PASSWORD_RESET_UNAVAILABLE'], '/admin/auth/reset-password': ['INVALID_RESET_CODE', 'PASSWORD_UNCHANGED', 'PASSWORD_RESET_UNAVAILABLE'] }[p];
      for (const c of wantCodes) if (!text.includes(c)) problems.push(`${p} does not mention ${c}`);
      summary.push(`${p}: ${st}`);
    }
    // ErrorEnvelope fields vs a real response
    const live = await D('POST', '/auth/reset-password', { body: { email: M1.email, code: '000000', newPassword: newPw() }, ip: newIp() });
    const envKeys = Object.keys(env?.properties ?? {});
    const extraKeys = Object.keys(live.body ?? {}).filter((k) => !envKeys.includes(k));
    if (extraKeys.length) problems.push(`real error body has keys not in ErrorEnvelope: ${extraKeys}`);
    return [problems.length === 0, `${summary.join('; ')}; ErrorEnvelope props=${envKeys}; real INVALID_RESET_CODE body=${live.text}; problems=${JSON.stringify(problems)}`];
  });

  // ================================================================= secret scan of the captured app log (last: it needs everything above)
  await sleep(800);
  await check('AC2-app-log-contains-no-code-no-password-no-body', async () => {
    const log = devLog.text;
    const codes = [...new Set(allCodes)];
    const hits = codes.filter((c) => new RegExp(`(?<![0-9A-Za-z-])${c}(?![0-9A-Za-z-])`).test(log));
    const pwHits = [...new Set(allPasswords)].filter((p) => p && log.includes(p));
    const lines = log.split('\n');
    const devLines = lines.filter((l) => /member\)|admin\)/.test(l) && /reset/i.test(l));
    const bodyEcho = /newPassword|"code"|resetCode/.test(log);
    const unmasked = devLines.filter((l) => /[A-Za-z0-9]{2,}@/.test(l)); // the sender masks the local part ("m***@domain")
    const errBodies = [];
    writeFileSync(path.join(ART, 'forgot-password-dev-app.log'), log);
    writeFileSync(path.join(ART, 'forgot-password-staging-app.log'), stgLog.text);
    writeFileSync(path.join(ART, 'forgot-password-production-app.log'), prodLog.text);
    return [log.length > 500 && codes.length > 50 && hits.length === 0 && pwHits.length === 0 && !bodyEcho && devLines.length > 0 && unmasked.length === 0 && errBodies.length === 0,
      `app log ${log.length} bytes, ${lines.length} lines (saved .loop/artifacts/forgot-password-dev-app.log); scanned ${codes.length} distinct reset codes and ${[...new Set(allPasswords)].filter(Boolean).length} new passwords: code hits=${hits.length}, password hits=${pwHits.length}; log mentions newPassword/code/resetCode keys=${bodyEcho}; dev sender lines found=${devLines.length} sample="${(devLines[0] ?? '').slice(0, 160)}"; dev lines showing a full address=${unmasked.length}`];
  });

  await check('AC12-down-migration-rolled-back-transaction', async () => {
    const sql = readFileSync(path.join(BACKEND_DIR, 'migrations', '1789661400000_password-reset.sql'), 'utf8');
    const [upPart, downPart] = sql.split('-- Down Migration');
    const upSql = upPart.replace('-- Up Migration', '');
    const tableExists = async (t) => (await row(`select to_regclass($1) is not null as e`, [`public."${t}"`])).e;
    const checkDef = async () => (await row(`select pg_get_constraintdef(oid) d from pg_constraint where conname='account_audit_log_event_check'`)).d;
    const seeded = (await row(`select count(*)::int n from "AccountAuditLog" where "eventType" like 'password_reset%'`)).n;
    const notes = [];
    let ok = true;
    // Downs run newest first: undo the later migrations that widened the same check (SEC-36 contact changes, phase 3 ownership events) before
    // this one, inside the same rolled-back transaction.
    const laterDowns = ['1789663900000_contact-change-revert.sql', '1789663300000_ownership-audit-events.sql'].map(
      (f) => readFileSync(path.join(BACKEND_DIR, 'migrations', f), 'utf8').split('-- Down Migration')[1],
    );
    await db('BEGIN');
    try {
      for (const later of laterDowns) await db(later);
      await db(downPart);
      const gone = !(await tableExists('PasswordResetCodes')) && !(await tableExists('PasswordResetRequests'));
      const def = await checkDef();
      const rowsLeft = (await row(`select count(*)::int n from "AccountAuditLog" where "eventType" like 'password_reset%'`)).n;
      let newEventBlocked = false;
      await db('SAVEPOINT s1');
      try { await db(`insert into "AccountAuditLog"("userId","eventType") values(null,'password_reset_requested')`); } catch { newEventBlocked = true; }
      await db('ROLLBACK TO SAVEPOINT s1');
      const triggerOn = (await row(`select tgenabled from pg_trigger where tgname='trg_account_audit_log_append_only'`)).tgenabled;
      notes.push(`down: tables dropped=${gone}; check no longer lists the new events=${!def.includes('password_reset')}; ${rowsLeft} password_reset audit rows left (was ${seeded}); new event rejected=${newEventBlocked}; append-only trigger re-enabled (tgenabled=${triggerOn})`);
      ok = gone && !def.includes('password_reset') && rowsLeft === 0 && newEventBlocked && triggerOn === 'O';
      await db(upSql); // up again on the downgraded schema
      const back = (await tableExists('PasswordResetCodes')) && (await tableExists('PasswordResetRequests')) && (await checkDef()).includes('password_reset_completed');
      notes.push(`up re-applied after down: tables back and check widened=${back}`);
      ok = ok && back;
    } catch (e) {
      ok = false;
      notes.push(`threw ${e.message}`);
    } finally {
      await db('ROLLBACK');
    }
    const after = (await row(`select count(*)::int n from "AccountAuditLog" where "eventType" like 'password_reset%'`)).n;
    const intact = (await tableExists('PasswordResetCodes')) && after === seeded;
    return [ok && intact, `${notes.join('; ')}; after ROLLBACK the real schema and data are intact=${intact} (audit rows ${after}/${seeded})`];
  });

  await stopApp(dev);
  return out;
}
