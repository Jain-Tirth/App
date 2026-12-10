/**
 * Phase 3 story 9 - A/B experiments (ranking, paywall), product events, funnel and cohorts. Real HTTP + PostgreSQL.
 * Any experiment left running on the test database is stopped first so the surfaces are free.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const req = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'Backend', 'package.json'));

export const name = 'Phase 3 story 9 - experiments and analytics';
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
  await db(`update "Experiments" set status='stopped', "stoppedAt"=now() where status='running'`);

  async function member() {
    const s = String(Date.now()).slice(-7) + randomInt(10, 99);
    const mobileNumber = `5${s.padStart(9, '0')}`.slice(0, 10);
    const { rows: docs } = await db('select code, version, "documentHash" from "ConsentDocuments" where "isActive" = true');
    const reg = await call(baseUrl, 'POST', '/auth/register', { body: {
      fullName: 'Exp Person', email: `exp${s}@example.test`, password: 'Secret123', countryCode: '+91', mobileNumber,
      profileCreatedBy: 'myself', gender: 'male', language: 'en',
      consents: docs.map((d) => ({ code: d.code, version: d.version, documentHash: d.documentHash })),
    } });
    const ver = await call(baseUrl, 'POST', '/auth/otp/verify', { body: { countryCode: '+91', mobileNumber, otpCode: reg.body?.otpCode, otpToken: reg.body?.otpToken } });
    const token = ver.body?.accessToken ?? ver.body?.tokens?.accessToken;
    if (!token) throw new Error(`no member token: ${reg.status} ${reg.text.slice(0, 200)}`);
    await db(`update "Users" set "accountStatus"='active' where id=$1`, [reg.body.userId]);
    return { token, userId: reg.body.userId };
  }

  const adminId = randomUUID();
  const adminEmail = `admin-exp${Date.now()}@example.test`;
  await db(`insert into "Users"(id,name,email,"passwordHash",mobile,role,"accountStatus") values($1,'Exp Admin',$2,$3,$4,'admin','active')`,
    [adminId, adminEmail, await req('bcrypt').hash('AdminPass123!', 10), `6${String(Date.now()).slice(-9)}`]);
  const A = (await call(baseUrl, 'POST', '/admin/login', { body: { email: adminEmail, password: 'AdminPass123!' } })).body?.accessToken;
  if (!A) throw new Error('no admin token');
  const tag = `${Date.now().toString(36)}${randomInt(100, 999)}`;
  const created = [];

  try {
    // AC1 admins create experiments only with variants the surface supports; keys are unique; members cannot.
    const M = await member();
    const bad = await call(baseUrl, 'POST', '/admin/experiments', { token: A, body: { key: `rank-bad-${tag}`, surface: 'ranking', variants: [{ name: 'random', weight: 50 }, { name: 'longest_first', weight: 50 }] } });
    const rank = await call(baseUrl, 'POST', '/admin/experiments', { token: A, body: { key: `rank-${tag}`, surface: 'ranking', description: 'newest vs random', variants: [{ name: 'random', weight: 50 }, { name: 'newest', weight: 50 }] } });
    if (rank.body?.id) created.push(rank.body.id);
    const dup = await call(baseUrl, 'POST', '/admin/experiments', { token: A, body: { key: `rank-${tag}`, surface: 'ranking', variants: [{ name: 'random', weight: 50 }, { name: 'newest', weight: 50 }] } });
    const asMember = await call(baseUrl, 'POST', '/admin/experiments', { token: M.token, body: { key: `m-${tag}`, surface: 'ranking', variants: [{ name: 'random', weight: 1 }, { name: 'newest', weight: 1 }] } });
    const audit = (await db(`select count(*)::int n from "AdminAuditLog" where "adminId"=$1 and action='EXPERIMENT_CREATED'`, [adminId])).rows[0].n;
    out.push(row('AC1-create-experiments', bad.body?.code === 'EXPERIMENT_INVALID' && rank.status === 201 && dup.body?.code === 'EXPERIMENT_EXISTS'
      && asMember.status === 403 && audit === 1, `bad=${bad.body?.code} rank=${rank.status} dup=${dup.body?.code} member=${asMember.status} audit=${audit}`));

    // AC2 drafts do nothing; once running, members get a stable variant, recorded once; one running test per surface.
    const draftMine = await call(baseUrl, 'GET', '/experiments/me', { token: M.token });
    const start = await call(baseUrl, 'POST', `/admin/experiments/${rank.body.id}/start`, { token: A });
    const rank2 = await call(baseUrl, 'POST', '/admin/experiments', { token: A, body: { key: `rank2-${tag}`, surface: 'ranking', variants: [{ name: 'random', weight: 1 }, { name: 'complete', weight: 1 }] } });
    if (rank2.body?.id) created.push(rank2.body.id);
    const busy = await call(baseUrl, 'POST', `/admin/experiments/${rank2.body.id}/start`, { token: A });
    const mine1 = await call(baseUrl, 'GET', '/experiments/me', { token: M.token });
    const mine2 = await call(baseUrl, 'GET', '/experiments/me', { token: M.token });
    const stored = (await db(`select variant from "ExperimentAssignments" where "experimentId"=$1 and "userId"=$2`, [rank.body.id, M.userId])).rows;
    out.push(row('AC2-run-and-assign', !draftMine.body?.assignments?.ranking && start.body?.status === 'running' && busy.body?.code === 'EXPERIMENT_SURFACE_BUSY'
      && ['random', 'newest'].includes(mine1.body?.assignments?.ranking) && mine2.body?.assignments?.ranking === mine1.body?.assignments?.ranking
      && stored.length === 1 && stored[0].variant === mine1.body.assignments.ranking,
    `draft=${JSON.stringify(draftMine.body)} start=${start.body?.status} busy=${busy.body?.code} v=${mine1.body?.assignments?.ranking}/${mine2.body?.assignments?.ranking} stored=${stored.length}`));

    // AC3 product events: only listed names; properties stripped to short scalars; results count members per variant.
    const ok = await call(baseUrl, 'POST', '/analytics/events', { token: M.token, body: { name: 'recommendation_opened', props: { position: 2, email: { a: 1 }, ref: 'x'.repeat(100) } } });
    const unknown = await call(baseUrl, 'POST', '/analytics/events', { token: M.token, body: { name: 'stole_data' } });
    const anon = await call(baseUrl, 'POST', '/analytics/events', { body: { name: 'app_open' } });
    const ev = (await db(`select props from "AnalyticsEvents" where "userId"=$1 and name='recommendation_opened'`, [M.userId])).rows[0];
    const list = await call(baseUrl, 'GET', '/admin/experiments', { token: A });
    const exp = list.body?.items?.find((e) => e.id === rank.body.id);
    const mineResult = exp?.results?.find((r) => r.variant === mine1.body.assignments.ranking);
    out.push(row('AC3-events-and-results', ok.status === 204 && unknown.status === 400 && anon.status === 401
      && Object.keys(ev?.props ?? {}).sort().join() === 'position,ref' && ev.props.position === 2 && ev.props.ref === 'x'.repeat(60) && mineResult?.assigned >= 1 && mineResult?.opened >= 1
      && exp.results.length === 2 && exp.results[0].paidZ === null,
    `ok=${ok.status} unknown=${unknown.status} anon=${anon.status} props=${JSON.stringify(ev?.props)} result=${JSON.stringify(mineResult)}`));

    // AC4 paywall experiment on its own surface; the member sees both assignments.
    const pay = await call(baseUrl, 'POST', '/admin/experiments', { token: A, body: { key: `pay-${tag}`, surface: 'paywall', variants: [{ name: 'control', weight: 1 }, { name: 'longest_first', weight: 1 }] } });
    if (pay.body?.id) created.push(pay.body.id);
    const payStart = await call(baseUrl, 'POST', `/admin/experiments/${pay.body.id}/start`, { token: A });
    const both = await call(baseUrl, 'GET', '/experiments/me', { token: M.token });
    out.push(row('AC4-paywall-surface', payStart.body?.status === 'running' && ['control', 'longest_first'].includes(both.body?.assignments?.paywall)
      && !!both.body?.assignments?.ranking, `assignments=${JSON.stringify(both.body?.assignments)}`));

    // AC5 funnel and weekly cohorts count the new members; members cannot read them.
    await call(baseUrl, 'POST', '/analytics/events', { token: M.token, body: { name: 'app_open' } });
    const funnel = await call(baseUrl, 'GET', '/admin/analytics/funnel?days=7', { token: A });
    const cohorts = await call(baseUrl, 'GET', '/admin/analytics/cohorts?weeks=4', { token: A });
    const funnelMember = await call(baseUrl, 'GET', '/admin/analytics/funnel', { token: M.token });
    const badWeeks = await call(baseUrl, 'GET', '/admin/analytics/cohorts?weeks=100', { token: A });
    out.push(row('AC5-funnel-and-cohorts', funnel.status === 200 && funnel.body.registered >= 1 && funnel.body.verified >= 1 && funnel.body.registered >= funnel.body.approved
      && cohorts.status === 200 && cohorts.body.items.length >= 1 && cohorts.body.items[0].size >= 1 && 'week1' in cohorts.body.items[0]
      && funnelMember.status === 403 && badWeeks.status === 400,
    `funnel=${JSON.stringify(funnel.body)} cohort0=${JSON.stringify(cohorts.body?.items?.[0])} member=${funnelMember.status} bad=${badWeeks.status}`));

    // AC6 stopping ends assignment; a stopped experiment cannot be restarted.
    const stop = await call(baseUrl, 'POST', `/admin/experiments/${rank.body.id}/stop`, { token: A });
    const restart = await call(baseUrl, 'POST', `/admin/experiments/${rank.body.id}/start`, { token: A });
    const after = await call(baseUrl, 'GET', '/experiments/me', { token: M.token });
    out.push(row('AC6-stop', stop.body?.status === 'stopped' && restart.body?.code === 'EXPERIMENT_STATE' && !after.body?.assignments?.ranking,
      `stop=${stop.body?.status} restart=${restart.body?.code} after=${JSON.stringify(after.body?.assignments)}`));
  } finally {
    await db(`update "Experiments" set status='stopped', "stoppedAt"=now() where id = any($1::uuid[]) and status='running'`, [created]);
    await db(`update "Experiments" set "createdBy"=null where "createdBy"=$1`, [adminId]);
    await db(`delete from "AdminAuditLog" where "adminId"=$1`, [adminId]);
    await db(`delete from "Users" where id=$1`, [adminId]);
  }
  return out;
}
