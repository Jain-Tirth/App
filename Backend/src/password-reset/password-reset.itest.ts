import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { Pool } from 'pg';
import { AdminJwtStrategy } from '../admin/admin-jwt.strategy';
import { ApiException } from '../common/api-error';
import { PostgresPurgeRepository } from '../account/postgres-purge.repository';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { DevPasswordResetSender } from './dev-password-reset.sender';
import { PasswordResetService } from './password-reset.service';
import type { PasswordResetMessage, PasswordResetSender } from './password-reset.types';
import { PostgresPasswordResetRepository } from './postgres-password-reset.repository';

/** Real database: the migration, the hashing, the counters, the audit and the purge. */
const TEST_DATABASE_URL =
  'postgresql://postgres:postgres@localhost:5428/dhobi_matrimony_test';
const pool = new Pool({ connectionString: TEST_DATABASE_URL });
const db = {
  query: (sql: string, params?: any[]) => pool.query(sql, params),
  transaction: async (callback: (client: any) => Promise<any>) => {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },
};

const CONFIG = {
  codeMinutes: 15,
  maxAttempts: 5,
  requestsPerEmailPerHour: 5,
  requestsPerIpPerHour: 20,
  hashKey: 'itest-hash-key',
};
const OLD_PASSWORD = 'Old-password-1';
const NEW_PASSWORD = 'New-password-2';
const OLD_HASH = bcrypt.hashSync(OLD_PASSWORD, 4);

const tag = randomBytes(4).toString('hex');
const tagDigits = String(parseInt(randomBytes(4).toString('hex'), 16) % 1e9).padStart(9, '0');
let sequence = 0;
let now = new Date();
const sent: PasswordResetMessage[] = [];
const sender: PasswordResetSender = {
  send: async (message) => void sent.push(message),
};
const service = new PasswordResetService(
  new PostgresPasswordResetRepository(db as any),
  CONFIG,
  () => now,
  true,
  sender,
);

function context(ip: string) {
  return { ip, userAgent: 'itest-agent', requestId: `req-${tag}` };
}

/** A fresh client IP per test keeps the per-IP counter independent between tests. */
function freshIp(): string {
  sequence += 1;
  return `10.${parseInt(tag.slice(0, 2), 16)}.${parseInt(tag.slice(2, 4), 16)}.${sequence}`;
}

async function seed(role: 'user' | 'admin') {
  sequence += 1;
  const email = `${role}-${tag}${sequence}@itest.example`;
  const result = await pool.query(
    `INSERT INTO "Users" ("name", "email", "passwordHash", "mobile", "mobileVerified",
                          "role", "accountStatus", "profileReviewStatus")
     VALUES ($1, $2, $3, $4, true, $5, 'active', 'approved') RETURNING "id"`,
    [`Person${sequence} Name`, email, OLD_HASH, `8${tagDigits}${String(sequence).padStart(3, '0')}`, role],
  );

  return { id: result.rows[0].id as string, email };
}

async function rejection(promise: Promise<unknown>): Promise<ApiException> {
  try {
    await promise;
  } catch (error) {
    return error as ApiException;
  }
  throw new Error('expected a rejection');
}

async function codeRows(userId: string) {
  const result = await pool.query(
    `SELECT * FROM "PasswordResetCodes" WHERE "userId" = $1 ORDER BY "createdAt", "usedAt" NULLS LAST, "id"`,
    [userId],
  );

  return result.rows;
}

async function lastCode(email: string): Promise<string> {
  return sent.filter((m) => m.email === email).at(-1)!.code;
}

beforeEach(() => {
  now = new Date();
  sent.length = 0;
});

afterAll(async () => {
  await pool.end();
});

describe('PasswordResetCodes storage', () => {
  it('stores only a keyed hash, with the configured expiry, and never the plain code', async () => {
    const member = await seed('user');
    const ip = freshIp();

    await service.requestReset('member', member.email, context(ip));

    const [row] = await codeRows(member.id);
    const code = await lastCode(member.email);

    expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(code);
    expect(row.attempts).toBe(0);
    expect(row.usedAt).toBeNull();
    expect(row.requestIp).toBe(ip);
    expect(new Date(row.expiresAt).getTime() - new Date(row.createdAt).getTime()).toBe(15 * 60_000);
  });

  it('expires a code at the stored expiresAt and treats it as an invalid code', async () => {
    const member = await seed('user');
    await service.requestReset('member', member.email, context(freshIp()));
    const code = await lastCode(member.email);

    await pool.query(
      `UPDATE "PasswordResetCodes" SET "expiresAt" = $2 WHERE "userId" = $1`,
      [member.id, new Date(now.getTime() - 1000)],
    );

    const error = await rejection(
      service.resetPassword('member', member.email, code, NEW_PASSWORD, context(freshIp())),
    );

    expect(error.code).toBe('INVALID_RESET_CODE');
  });

  it('invalidates the earlier code when a new one is requested', async () => {
    const member = await seed('user');
    await service.requestReset('member', member.email, context(freshIp()));
    now = new Date(now.getTime() + 2000);
    await service.requestReset('member', member.email, context(freshIp()));

    const rows = await codeRows(member.id);

    expect(rows).toHaveLength(2);
    expect(rows[0].usedAt).not.toBeNull();
    expect(rows[1].usedAt).toBeNull();
  });

  it('counts wrong attempts in the row and kills the code on the fifth', async () => {
    const member = await seed('user');
    await service.requestReset('member', member.email, context(freshIp()));
    const code = await lastCode(member.email);
    const wrong = code === '000000' ? '000001' : '000000';

    for (let i = 0; i < 5; i += 1) {
      await rejection(service.resetPassword('member', member.email, wrong, NEW_PASSWORD, context(freshIp())));
    }

    const [row] = await codeRows(member.id);

    expect(row.attempts).toBe(5);
    expect(row.usedAt).not.toBeNull();
    expect(
      (await rejection(service.resetPassword('member', member.email, code, NEW_PASSWORD, context(freshIp())))).code,
    ).toBe('INVALID_RESET_CODE');
  });
});

describe('reset ends sessions', () => {
  it('bumps the session version, deletes the refresh session and invalidates old member tokens only', async () => {
    const member = await seed('user');
    const other = await seed('user');
    await pool.query(
      `INSERT INTO "UserSessions" ("userId", "refreshTokenHash", "refreshTokenExpiresAt")
       VALUES ($1, 'h', now() + interval '1 day'), ($2, 'h', now() + interval '1 day')`,
      [member.id, other.id],
    );
    const strategy = new JwtStrategy(db as any);
    const payload = (id: string, email: string) => ({ sub: id, email, role: 'user' as const, sv: 0 });

    await expect(strategy.validate(payload(member.id, member.email))).resolves.toBeDefined();

    await service.requestReset('member', member.email, context(freshIp()));
    await service.resetPassword('member', member.email, await lastCode(member.email), NEW_PASSWORD, context(freshIp()));

    await expect(strategy.validate(payload(member.id, member.email))).rejects.toMatchObject({
      status: 401,
    });
    await expect(strategy.validate(payload(other.id, other.email))).resolves.toBeDefined();

    const sessions = await pool.query(
      `SELECT "userId" FROM "UserSessions" WHERE "userId" = ANY($1)`,
      [[member.id, other.id]],
    );
    const stored = await pool.query(`SELECT "passwordHash" FROM "Users" WHERE "id" = $1`, [member.id]);

    expect(sessions.rows.map((r) => r.userId)).toEqual([other.id]);
    expect(await bcrypt.compare(NEW_PASSWORD, stored.rows[0].passwordHash)).toBe(true);
    expect(await bcrypt.compare(OLD_PASSWORD, stored.rows[0].passwordHash)).toBe(false);
  });

  it('refuses admin tokens issued before an admin reset and leaves another admin alone', async () => {
    const admin = await seed('admin');
    const otherAdmin = await seed('admin');
    const strategy = new AdminJwtStrategy(db as any);
    const payload = (id: string, email: string, sv?: number) => ({
      sub: id,
      email,
      role: 'admin' as const,
      ...(sv === undefined ? {} : { sv }),
    });

    // A token with no sv claim counts as 0.
    await expect(strategy.validate(payload(admin.id, admin.email))).resolves.toBeDefined();

    await service.requestReset('admin', admin.email, context(freshIp()));
    await service.resetPassword('admin', admin.email, await lastCode(admin.email), NEW_PASSWORD, context(freshIp()));

    await expect(strategy.validate(payload(admin.id, admin.email, 0))).rejects.toMatchObject({ status: 401 });
    await expect(strategy.validate(payload(admin.id, admin.email, 1))).resolves.toBeDefined();
    await expect(strategy.validate(payload(otherAdmin.id, otherAdmin.email, 0))).resolves.toBeDefined();
  });

  it('does not let the member endpoints touch an admin and the reverse', async () => {
    const admin = await seed('admin');
    const member = await seed('user');

    await service.requestReset('member', admin.email, context(freshIp()));
    await service.requestReset('admin', member.email, context(freshIp()));

    expect(sent).toHaveLength(0);
    expect(await codeRows(admin.id)).toHaveLength(0);
    expect(await codeRows(member.id)).toHaveLength(0);
  });
});

describe('rate limits are counted in the database', () => {
  it('blocks the sixth request for an email from the stored rows, even through a new service instance', async () => {
    const member = await seed('user');

    for (let i = 0; i < 5; i += 1) {
      await service.requestReset('member', member.email, context(freshIp()));
    }

    // A fresh service with no memory of the earlier calls: only the rows count.
    const restarted = new PasswordResetService(
      new PostgresPasswordResetRepository(db as any),
      CONFIG,
      () => now,
      true,
      sender,
    );
    const limited = await rejection(restarted.requestReset('member', member.email, context(freshIp())));
    const unknown = await rejection(
      (async () => {
        const email = `nobody-${tag}@itest.example`;
        for (let i = 0; i < 5; i += 1) {
          await restarted.requestReset('member', email, context(freshIp()));
        }
        return restarted.requestReset('member', email, context(freshIp()));
      })(),
    );
    const counted = await pool.query(
      `SELECT count(*)::int AS n FROM "PasswordResetRequests" WHERE "createdAt" > $1`,
      [new Date(now.getTime() - 60 * 60_000)],
    );

    expect(counted.rows[0].n).toBeGreaterThanOrEqual(10);
    expect(limited.status).toBe(429);
    expect(limited.code).toBe('RATE_LIMITED');
    expect(limited.headers['Retry-After']).toMatch(/^\d+$/);
    expect(unknown.status).toBe(limited.status);
    expect(unknown.code).toBe(limited.code);
    expect(unknown.message).toBe(limited.message);
    expect(Object.keys(unknown.headers)).toEqual(Object.keys(limited.headers));
  });

  it('stores no plain email in the counter rows', async () => {
    const member = await seed('user');
    await service.requestReset('member', member.email, context(freshIp()));

    const rows = await pool.query(
      `SELECT * FROM "PasswordResetRequests" WHERE "createdAt" >= $1`,
      [new Date(now.getTime() - 60_000)],
    );

    expect(rows.rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows.rows)).not.toContain(member.email);
  });

  it('limits twenty requests per client IP', async () => {
    const ip = freshIp();

    for (let i = 0; i < 20; i += 1) {
      await service.requestReset('member', `ip-${tag}-${i}@itest.example`, context(ip));
    }

    const limited = await rejection(
      service.requestReset('member', `ip-${tag}-extra@itest.example`, context(ip)),
    );

    expect(limited.code).toBe('RATE_LIMITED');
  });

  it('writes no audit row for an unknown email or a limited request', async () => {
    const ip = freshIp();
    const before = await pool.query(`SELECT count(*)::int AS n FROM "AccountAuditLog"`);

    await service.requestReset('member', `nobody-${tag}-a@itest.example`, context(ip));

    const unknownEmail = `nobody-${tag}-b@itest.example`;
    for (let i = 0; i < 5; i += 1) {
      await service.requestReset('member', unknownEmail, context(freshIp()));
    }
    await rejection(service.requestReset('member', unknownEmail, context(freshIp())));

    const after = await pool.query(`SELECT count(*)::int AS n FROM "AccountAuditLog"`);

    expect(after.rows[0].n).toBe(before.rows[0].n);
  });
});

describe('audit rows', () => {
  it('writes AccountAuditLog rows for a member request and reset, with no code in them', async () => {
    const member = await seed('user');
    const ip = freshIp();

    await service.requestReset('member', member.email, context(ip));
    const code = await lastCode(member.email);
    await service.resetPassword('member', member.email, code, NEW_PASSWORD, context(ip));

    const rows = await pool.query(
      `SELECT * FROM "AccountAuditLog" WHERE "userId" = $1 ORDER BY "createdAt", "eventType"`,
      [member.id],
    );

    expect(rows.rows.map((r) => r.eventType).sort()).toEqual([
      'password_reset_completed',
      'password_reset_requested',
    ]);
    expect(rows.rows.every((r) => r.ip === ip && r.userAgent === 'itest-agent')).toBe(true);
    expect(JSON.stringify(rows.rows)).not.toContain(code);
  });

  it('writes AdminAuditLog rows for an admin request and reset', async () => {
    const admin = await seed('admin');
    const ip = freshIp();

    await service.requestReset('admin', admin.email, context(ip));
    await service.resetPassword('admin', admin.email, await lastCode(admin.email), NEW_PASSWORD, context(ip));

    const rows = await pool.query(
      `SELECT "action", "targetId", "ipAddress" FROM "AdminAuditLog" WHERE "adminId" = $1`,
      [admin.id],
    );

    expect(rows.rows.map((r) => r.action).sort()).toEqual([
      'password_reset_completed',
      'password_reset_requested',
    ]);
    expect(rows.rows.every((r) => r.targetId === admin.id && r.ipAddress === ip)).toBe(true);
  });
});

describe('purge', () => {
  it('removes the member codes, keeps and anonymises the audit rows', async () => {
    const member = await seed('user');
    const ip = freshIp();
    await service.requestReset('member', member.email, context(ip));
    await pool.query(
      `UPDATE "Users" SET "deletionRequestedAt" = now() - interval '31 days',
                          "deletionScheduledPurgeAt" = now() - interval '1 day'
       WHERE "id" = $1`,
      [member.id],
    );

    const purged = await new PostgresPurgeRepository(db as any).purge(member.id, new Date());

    const codes = await pool.query(`SELECT 1 FROM "PasswordResetCodes" WHERE "userId" = $1`, [member.id]);
    const audit = await pool.query(
      `SELECT "userId", "ip", "userAgent" FROM "AccountAuditLog"
       WHERE "eventType" = 'password_reset_requested' AND "userId" IS NULL AND "ip" = '' AND "userAgent" = ''
         AND "createdAt" >= $1`,
      [new Date(now.getTime() - 60_000)],
    );

    expect(purged).toBe(true);
    expect(codes.rows).toHaveLength(0);
    expect(audit.rows.length).toBeGreaterThan(0);
  });
});

describe('timing (no existence oracle)', () => {
  /**
   * 15 sequential samples per case, each with its own email and IP so no rate
   * limit interferes. The bound is generous on purpose: the medians must be
   * within 40 ms of each other (the work is a few indexed statements).
   */
  it('keeps the median response time of an existing and an unknown email close', async () => {
    const samples = 15;
    const existing: number[] = [];
    const unknown: number[] = [];
    const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

    // Warm the pool and the plans before measuring.
    await service.requestReset('member', `warm-${tag}@itest.example`, context(freshIp()));

    for (let i = 0; i < samples; i += 1) {
      const member = await seed('user');
      let start = process.hrtime.bigint();
      await service.requestReset('member', member.email, context(freshIp()));
      existing.push(Number(process.hrtime.bigint() - start) / 1e6);

      start = process.hrtime.bigint();
      await service.requestReset('member', `ghost-${tag}-${i}@itest.example`, context(freshIp()));
      unknown.push(Number(process.hrtime.bigint() - start) / 1e6);
    }

    const difference = Math.abs(median(existing) - median(unknown));
    process.stderr.write(
      `forgot-password timing: existing median ${median(existing).toFixed(1)} ms, unknown median ${median(unknown).toFixed(1)} ms, difference ${difference.toFixed(1)} ms\n`,
    );

    expect(difference).toBeLessThan(40);
  });
});

describe('dev sender', () => {
  it('logs a masked line that never contains the code or the full address', async () => {
    const lines: string[] = [];
    const dev = new DevPasswordResetSender();
    jest.spyOn((dev as any).logger, 'log').mockImplementation((line: unknown) => void lines.push(String(line)));

    await dev.send({ email: 'jane.doe@example.com', kind: 'member', code: '493021' });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('j***@example.com');
    expect(lines[0]).not.toContain('493021');
    expect(lines[0]).not.toContain('jane.doe');
  });
});
