import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../common/api-error';

export type ThrottleScope = 'member' | 'admin' | 'adminIp';

/** Wrong passwords allowed in the window before sign-in is refused (the right password does not help while locked). */
export const LOGIN_LIMITS: Record<ThrottleScope, number> = { member: 10, admin: 5, adminIp: 20 };
export const LOGIN_WINDOW_MINUTES = 15;

interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/** Throws 429 LOGIN_RATE_LIMITED when this account (or address) already failed too often in the window. */
export async function assertLoginAllowed(db: Queryable, scope: ThrottleScope, key: string): Promise<void> {
  const { rows } = await db.query(
    `SELECT count(*)::int AS failures,
            GREATEST(1, CEIL(EXTRACT(EPOCH FROM (min("createdAt") + make_interval(mins => $3) - now()))))::int AS wait
       FROM "LoginFailures"
      WHERE "scope" = $1 AND "key" = $2 AND "createdAt" > now() - make_interval(mins => $3)`,
    [scope, key, LOGIN_WINDOW_MINUTES],
  );
  const failures = Number(rows[0]?.failures ?? 0);
  if (failures >= LOGIN_LIMITS[scope]) {
    const wait = Math.min(Number(rows[0]?.wait ?? 60), LOGIN_WINDOW_MINUTES * 60);
    throw new ApiException(
      HttpStatus.TOO_MANY_REQUESTS,
      'LOGIN_RATE_LIMITED',
      'Too many failed sign-in attempts. Please wait a few minutes and try again.',
      null,
      { 'Retry-After': String(wait) },
    );
  }
}

export async function recordLoginFailure(db: Queryable, scope: ThrottleScope, key: string): Promise<void> {
  await db.query(`INSERT INTO "LoginFailures" ("scope", "key") VALUES ($1, $2)`, [scope, key]);
  await db.query(`DELETE FROM "LoginFailures" WHERE "createdAt" < now() - interval '1 day'`);
}

export async function clearLoginFailures(db: Queryable, scope: ThrottleScope, key: string): Promise<void> {
  await db.query(`DELETE FROM "LoginFailures" WHERE "scope" = $1 AND "key" = $2`, [scope, key]);
}
