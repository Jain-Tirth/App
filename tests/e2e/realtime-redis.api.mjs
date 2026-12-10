/**
 * Phase 2 leftover (decision D3) - real-time chat across two API instances sharing Redis.
 * The suite boots two instances of its own with REALTIME_REDIS=true against the test database and a real Redis
 * (REDIS_TEST_URL, default redis://127.0.0.1:6380). Member A connects to instance 1 and member B to instance 2:
 * presence, live messages and read receipts must cross between them. Also checks that an instance refuses to start
 * when Redis is switched on but unreachable. Without a reachable Redis the cross-instance rows are BLOCKED, not FAIL.
 */
import { spawn } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'Phase 2 - realtime across two instances (Redis)';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BACKEND_DIR = path.join(ROOT, 'Backend');
const { io } = createRequire(path.join(ROOT, 'UserWeb', 'package.json'))('socket.io-client');
const REDIS_URL = process.env.REDIS_TEST_URL ?? 'redis://127.0.0.1:6380';
const row = (ac, ok, evidence) => ({ ac, status: ok ? 'PASS' : 'FAIL', evidence });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function boot(port, databaseUrl, redisUrl) {
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: BACKEND_DIR,
    env: {
      ...process.env, DATABASE_URL: databaseUrl, PORT: String(port), NODE_ENV: 'development',
      STORAGE_PROVIDER: 'fake', KYC_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
      REALTIME_REDIS: 'true', REDIS_URL: redisUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (c) => (output += c));
  child.stderr.on('data', (c) => (output += c));
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, exited, out: () => output, url: `http://127.0.0.1:${port}/api/v1`, origin: `http://127.0.0.1:${port}` };
}

/** Resolves true when the instance answers, false when it exits first or never comes up. */
async function up(instance) {
  const deadline = Date.now() + 60000;
  let gone = false;
  instance.exited.then(() => (gone = true));
  while (Date.now() < deadline && !gone) {
    try {
      const r = await fetch(`${instance.url}/consents/current`);
      if (r.status === 401 || r.ok) return true;
    } catch { /* not yet */ }
    await sleep(400);
  }
  return false;
}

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

function connect(origin, token) {
  const socket = io(origin, { path: '/api/v1/socket.io', auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  const log = [];
  for (const type of ['message:new', 'message:read', 'presence']) socket.on(type, (payload) => log.push({ type, ...payload }));
  const ready = new Promise((resolve) => {
    socket.once('connect', () => setTimeout(() => resolve(true), 150));
    socket.once('connect_error', () => resolve(false));
  });
  return { socket, ready, of: (type) => log.filter((e) => e.type === type) };
}
const emit = (socket, event, body) => new Promise((resolve) => socket.timeout(5000).emit(event, body, (err, ack) => resolve(err ? { ok: false, code: 'TIMEOUT' } : ack)));
const waitFor = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(40); }
  return fn();
};

export async function run({ databaseUrl, database }) {
  const out = [];
  const db = (s, p) => database.query(s, p);

  // AC1 an instance with REALTIME_REDIS on and no reachable Redis refuses to start.
  const broken = boot(3114, databaseUrl, 'redis://127.0.0.1:6399');
  const brokenUp = await up(broken);
  const brokenCode = await Promise.race([broken.exited, sleep(5000).then(() => 'still-running')]);
  if (brokenCode === 'still-running') broken.child.kill();
  out.push(row('AC1-redis-unreachable-refuses-to-start', !brokenUp && brokenCode !== 0 && brokenCode !== 'still-running' && /REALTIME_REDIS is on but Redis at REDIS_URL is unreachable/.test(broken.out()),
    `answered ${brokenUp}, exit code ${brokenCode}`));

  const one = boot(3112, databaseUrl, REDIS_URL);
  const two = boot(3113, databaseUrl, REDIS_URL);
  const sockets = [];
  try {
    const [oneUp, twoUp] = await Promise.all([up(one), up(two)]);
    if (!oneUp || !twoUp) {
      const why = /unreachable/.test(one.out() + two.out()) ? `Redis not reachable at ${REDIS_URL} (set REDIS_TEST_URL)` : `instances up ${oneUp}/${twoUp}`;
      out.push({ ac: 'AC2-AC4-cross-instance', status: 'BLOCKED', evidence: why });
      return out;
    }

    async function member(gender) {
      const s = String(Date.now()).slice(-7) + randomInt(10, 99);
      const mobileNumber = `9${s.padStart(9, '0')}`.slice(0, 10);
      const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
      const reg = await call(one.url, 'POST', '/auth/register', { body: {
        fullName: `Redis ${gender} Person`, email: `rr${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
        profileCreatedBy: 'myself', gender, language: 'en',
        consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
      } });
      const ver = await call(one.url, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
      const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
      if (!token) throw new Error(`no member token: ${reg.text.slice(0, 200)}`);
      const userId = reg.body.userId;
      await db(`update "Users" set "profileReviewStatus"='approved',"accountStatus"='active' where id=$1`, [userId]);
      let p = await db(`select id, "profileRef" from "Profiles" where "userId"=$1`, [userId]);
      if (!p.rows[0]) p = await db(`insert into "Profiles"("userId","profileUid") values($1,$2) returning id, "profileRef"`, [userId, `R${randomInt(100000000, 999999999)}${randomInt(10, 99)}`]);
      return { token, userId, profileRef: p.rows[0].profileRef };
    }

    const A = await member('male');
    const B = await member('female');
    await db(`insert into "Interests"("senderId","receiverId",status,"respondedAt") values($1,$2,'accepted',now())`, [A.userId, B.userId]);
    const conv = (await call(one.url, 'POST', '/chat/conversations', { token: A.token, body: { profileRef: B.profileRef } })).body.id;

    // AC2 presence crosses instances: A (instance 1) sees B (instance 2) online, and B hears A go offline.
    const a = connect(one.origin, A.token);
    const b = connect(two.origin, B.token);
    sockets.push(a.socket, b.socket);
    await Promise.all([a.ready, b.ready]);
    const aSeesB = await emit(a.socket, 'presence:get', { conversationId: conv });
    const onlineEvent = await waitFor(() => a.of('presence').find((e) => e.online === true));

    // AC3 a message sent on instance 1 reaches B on instance 2, and B's read receipt reaches A on instance 1.
    const ack = await emit(a.socket, 'message:send', { conversationId: conv, clientMessageId: randomUUID(), content: 'Across instances' });
    const gotB = await waitFor(() => b.of('message:new').find((e) => e.message?.id === ack.message?.id));
    const read = await emit(b.socket, 'message:read', { conversationId: conv, upToMessageId: ack.message?.id });
    const gotRead = await waitFor(() => a.of('message:read')[0]);
    out.push(row('AC3-message-and-receipt-cross-instances', ack.ok === true && !!gotB && gotB.message.mine === false && read?.ok === true && !!gotRead,
      `send ${ack.ok}, B on other instance got it ${!!gotB}, read ${read?.ok ?? read?.code}, A got receipt ${!!gotRead}`));

    a.socket.disconnect();
    const offline = await waitFor(() => b.of('presence').find((e) => e.online === false));
    const bSeesA = await emit(b.socket, 'presence:get', { conversationId: conv });
    out.push(row('AC2-presence-cross-instances', aSeesB.ok === true && aSeesB.online === true && !!offline && bSeesA.ok === true && bSeesA.online === false,
      `A sees B online ${aSeesB.online}${onlineEvent ? ' (event seen)' : ''}, B got offline event ${!!offline}, B then sees A online ${bSeesA.online}`));

    // AC4 a REST send handled by instance 2 is pushed live to A's socket on instance 1.
    const a2 = connect(one.origin, A.token);
    sockets.push(a2.socket);
    await a2.ready;
    await call(two.url, 'POST', `/chat/conversations/${conv}/messages`, { token: B.token, body: { clientMessageId: randomUUID(), content: 'Via REST on instance 2' } });
    const live = await waitFor(() => a2.of('message:new').find((e) => e.message?.content === 'Via REST on instance 2'));
    out.push(row('AC4-rest-send-pushed-across-instances', !!live, `delivered ${!!live}`));
  } finally {
    for (const socket of sockets) socket.disconnect();
    one.child.kill();
    two.child.kill();
    await Promise.race([Promise.all([one.exited, two.exited]), sleep(5000)]);
  }
  return out;
}
