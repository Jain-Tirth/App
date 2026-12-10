import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import type { DatabaseClient } from '../database/database.types';
import {
  ROLE_BY_KIND,
  type PasswordResetRepository,
  type RequestTx,
  type ResetRequestContext,
  type ResetTx,
} from './password-reset.types';
import { NIL_ACCOUNT_ID } from './reset-code';

type Db = Pick<DatabaseService, 'transaction'>;

const REQUEST_RETENTION_DAYS = 1;

async function findAccount(client: DatabaseClient, kind: keyof typeof ROLE_BY_KIND, email: string) {
  const result = await client.query(
    `SELECT "id" FROM "Users" WHERE "email" = $1 AND "role" = $2 LIMIT 1`,
    [email, ROLE_BY_KIND[kind]],
  );

  return result.rows[0] ? { id: result.rows[0].id as string } : null;
}

/**
 * Member events go to "AccountAuditLog", admin events to "AdminAuditLog" (the
 * admin's own id is both the actor and the target). The request id is
 * client-supplied, so it is only stored on the admin table, truncated.
 */
async function writeAudit(
  client: DatabaseClient,
  kind: keyof typeof ROLE_BY_KIND,
  action: 'password_reset_requested' | 'password_reset_completed',
  userId: string,
  context: ResetRequestContext,
): Promise<void> {
  if (kind === 'member') {
    await client.query(
      `INSERT INTO "AccountAuditLog" ("userId", "eventType", "ip", "userAgent")
       VALUES ($1, $2, $3, $4)`,
      [userId, action, context.ip, context.userAgent],
    );
    return;
  }

  await client.query(
    `INSERT INTO "AdminAuditLog" ("adminId", "action", "targetId", "requestId", "ipAddress", "userAgent")
     VALUES ($1, $2, $1, $3, $4, $5)`,
    [
      userId,
      action,
      context.requestId.slice(0, 100),
      context.ip.slice(0, 64),
      context.userAgent,
    ],
  );
}

async function acquireLocks(client: DatabaseClient, lockKeys: string[]): Promise<void> {
  // Sorted, so two requests sharing keys always lock in the same order.
  for (const key of [...lockKeys].sort()) {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`pwreset:${key}`]);
  }
}

function requestTx(client: DatabaseClient): RequestTx {
  return {
    async countRequestsSince(emailKey, ip, since) {
      const result = await client.query(
        `SELECT
           count(*) FILTER (WHERE "emailKey" = $1)::int AS "byEmail",
           count(*) FILTER (WHERE "ip" = $2)::int AS "byIp",
           min("createdAt") FILTER (WHERE "emailKey" = $1) AS "oldestEmailAt",
           min("createdAt") FILTER (WHERE "ip" = $2) AS "oldestIpAt"
         FROM "PasswordResetRequests"
         WHERE "createdAt" > $3 AND ("emailKey" = $1 OR "ip" = $2)`,
        [emailKey, ip, since],
      );
      const row = result.rows[0];

      return {
        byEmail: row.byEmail,
        byIp: row.byIp,
        oldestEmailAt: row.oldestEmailAt ? new Date(row.oldestEmailAt) : null,
        oldestIpAt: row.oldestIpAt ? new Date(row.oldestIpAt) : null,
      };
    },

    async recordRequest(kind, emailKey, ip, now) {
      await client.query(
        `DELETE FROM "PasswordResetRequests"
         WHERE "createdAt" < $1::timestamptz - make_interval(days => ${REQUEST_RETENTION_DAYS})`,
        [now],
      );
      await client.query(
        `INSERT INTO "PasswordResetRequests" ("kind", "emailKey", "ip", "createdAt")
         VALUES ($1, $2, $3, $4)`,
        [kind, emailKey, ip, now],
      );
    },

    findAccount: (kind, email) => findAccount(client, kind, email),

    async invalidateOpenCodes(userId, now) {
      await client.query(
        `UPDATE "PasswordResetCodes" SET "usedAt" = $2
         WHERE "userId" = $1 AND "usedAt" IS NULL`,
        [userId, now],
      );
    },

    async insertCode({ userId, codeHash, expiresAt, requestIp, now }) {
      await client.query(
        `INSERT INTO "PasswordResetCodes" ("userId", "codeHash", "expiresAt", "requestIp", "createdAt")
         VALUES ($1, $2, $3, $4, $5)`,
        [userId, codeHash, expiresAt, requestIp, now],
      );
    },

    recordAudit: (kind, action, userId, context) =>
      writeAudit(client, kind, action, userId, context),

    async simulateIssue() {
      await client.query(
        `UPDATE "PasswordResetCodes" SET "usedAt" = CURRENT_TIMESTAMP
         WHERE "userId" = $1 AND "usedAt" IS NULL`,
        [NIL_ACCOUNT_ID],
      );
      await client.query(
        `INSERT INTO "PasswordResetCodes" ("userId", "codeHash", "expiresAt", "requestIp")
         SELECT $1::uuid, '', CURRENT_TIMESTAMP, '' WHERE false`,
        [NIL_ACCOUNT_ID],
      );
      await client.query(
        `INSERT INTO "AccountAuditLog" ("userId", "eventType", "ip", "userAgent")
         SELECT $1::uuid, 'password_reset_requested', '', '' WHERE false`,
        [NIL_ACCOUNT_ID],
      );
    },
  };
}

function resetTx(client: DatabaseClient): ResetTx {
  return {
    findAccount: (kind, email) => findAccount(client, kind, email),

    async lockLiveCode(userId, now) {
      const result = await client.query(
        `SELECT "id", "codeHash", "attempts" FROM "PasswordResetCodes"
         WHERE "userId" = $1 AND "usedAt" IS NULL AND "expiresAt" > $2
         ORDER BY "createdAt" DESC LIMIT 1
         FOR UPDATE`,
        [userId, now],
      );

      return result.rows[0] ?? null;
    },

    async recordWrongAttempt(codeId, maxAttempts, now) {
      await client.query(
        `UPDATE "PasswordResetCodes"
         SET "attempts" = "attempts" + 1,
             "usedAt" = CASE WHEN "attempts" + 1 >= $2 THEN $3::timestamptz ELSE "usedAt" END
         WHERE "id" = $1`,
        [codeId, maxAttempts, now],
      );
    },

    async findPasswordHash(userId) {
      const result = await client.query(
        `SELECT "passwordHash" FROM "Users" WHERE "id" = $1`,
        [userId],
      );

      return result.rows[0]?.passwordHash ?? null;
    },

    async completeReset({ kind, userId, codeId, passwordHash, now, context }) {
      await client.query(
        `UPDATE "Users"
         SET "passwordHash" = $2, "sessionVersion" = "sessionVersion" + 1
         WHERE "id" = $1`,
        [userId, passwordHash],
      );
      await client.query(`DELETE FROM "UserSessions" WHERE "userId" = $1`, [userId]);
      await client.query(`DELETE FROM "NativeSessions" WHERE "userId" = $1`, [userId]);
      await client.query(
        `UPDATE "PasswordResetCodes" SET "usedAt" = $2 WHERE "id" = $1`,
        [codeId, now],
      );
      await client.query(
        `UPDATE "PasswordResetCodes" SET "usedAt" = $2
         WHERE "userId" = $1 AND "usedAt" IS NULL`,
        [userId, now],
      );
      await writeAudit(client, kind, 'password_reset_completed', userId, context);
    },
  };
}

@Injectable()
export class PostgresPasswordResetRepository implements PasswordResetRepository {
  constructor(@Inject(DatabaseService) private readonly db: Db) {}

  runRequest<T>(lockKeys: string[], work: (tx: RequestTx) => Promise<T>): Promise<T> {
    return this.db.transaction(async (client) => {
      await acquireLocks(client, lockKeys);
      return work(requestTx(client));
    });
  }

  runReset<T>(work: (tx: ResetTx) => Promise<T>): Promise<T> {
    return this.db.transaction((client) => work(resetTx(client)));
  }
}
