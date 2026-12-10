import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import type { PushTarget } from '../push/push.types';
import type { NativePushTarget } from '../push/native-push';
import type { DatabaseClient } from '../database/database.types';
import { TEMPLATE_LOCALE, type Channel, type NotificationCode } from './notification-catalogue';
import type { QuietHours } from './notification-delivery';
import type {
  ClaimedDelivery,
  DeliveryOutcome,
  DeliveryRepository,
} from './notification-delivery.worker';
import type {
  NewNotification,
  NotificationTemplate,
  NotificationsRepository,
  PreferenceInput,
  RecipientSettings,
  StoredPreference,
} from './notifications.service';
import {
  NOTIFICATIONS_LIST_LIMIT,
  TRACKED_PROFILE_FIELDS,
  type NotificationView,
  type ProfileSnapshot,
  type TrackedProfileField,
} from './notifications.types';

type Db = Pick<DatabaseService, 'query' | 'transaction'>;

interface SnapshotRow extends Record<TrackedProfileField, string | null> {
  firstName: string;
  profileRef: string;
  reviewStatus: string;
}

interface NotificationRow {
  id: string;
  code: string;
  type: NotificationView['type'];
  title: string;
  body: string;
  data: Record<string, unknown> | null;
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
}

const QUIET_HOURS_COLUMNS = `to_char("quietHoursStart", 'HH24:MI') AS "start",
              to_char("quietHoursEnd", 'HH24:MI') AS "end",
              "timeZone"`;

@Injectable()
export class PostgresNotificationsRepository
  implements NotificationsRepository, DeliveryRepository
{
  constructor(@Inject(DatabaseService) private readonly db: Db) {}

  async inTransaction<T>(
    client: DatabaseClient | undefined,
    work: (client: DatabaseClient) => Promise<T>,
  ): Promise<T> {
    return client ? work(client) : this.db.transaction(work);
  }

  async recipientSettings(
    client: DatabaseClient,
    userId: string,
    code: NotificationCode,
  ): Promise<RecipientSettings | null> {
    const user = await client.query(
      `SELECT ${QUIET_HOURS_COLUMNS}, "mobile",
              (SELECT count(*)::int FROM "PushSubscriptions" p
                WHERE p."userId" = "Users"."id" AND p."revokedAt" IS NULL) AS "pushSubscriptions"
         FROM "Users" WHERE "id" = $1`,
      [userId],
    );

    if (!user.rows[0]) {
      return null;
    }

    const choices = await client.query(
      `SELECT "channel", "enabled" FROM "NotificationPreferences"
       WHERE "userId" = $1 AND "code" = $2`,
      [userId, code],
    );

    const { mobile, pushSubscriptions, ...quietHours } = user.rows[0];

    return {
      mobile: mobile as string | null,
      pushSubscriptions: pushSubscriptions as number,
      quietHours: quietHours as QuietHours,
      choices: Object.fromEntries(
        choices.rows.map((row) => [row.channel as Channel, row.enabled as boolean]),
      ),
    };
  }

  async template(
    client: DatabaseClient,
    code: NotificationCode,
    locale: string,
  ): Promise<NotificationTemplate | null> {
    const result = await client.query(
      `SELECT "title", "body", "emailSubject", "emailText" FROM "NotificationTemplates"
       WHERE "code" = $1 AND "locale" = $2`,
      [code, locale],
    );

    return result.rows[0] ?? null;
  }

  async insertNotification(
    client: DatabaseClient,
    notification: NewNotification,
  ): Promise<{ id: string; created: boolean }> {
    // The unique index is the idempotency guard: a concurrent identical emit
    // waits for the first to commit, then inserts nothing.
    const inserted = await client.query(
      `INSERT INTO "Notifications"
         ("userId", "code", "type", "title", "body", "data", "idempotencyKey", "inApp", "createdAt")
       VALUES ($1, $2, $3::"NotificationType", $4, $5, $6::jsonb, $7, $8, $9)
       ON CONFLICT ("userId", "idempotencyKey") DO NOTHING
       RETURNING "id"`,
      [
        notification.userId,
        notification.code,
        notification.type,
        notification.title,
        notification.body,
        JSON.stringify(notification.data),
        notification.idempotencyKey,
        notification.inApp,
        notification.createdAt,
      ],
    );

    if (inserted.rows[0]) {
      return { id: inserted.rows[0].id, created: true };
    }

    const existing = await client.query(
      `SELECT "id" FROM "Notifications" WHERE "userId" = $1 AND "idempotencyKey" = $2`,
      [notification.userId, notification.idempotencyKey],
    );

    return { id: existing.rows[0].id, created: false };
  }

  async queueDelivery(
    client: DatabaseClient,
    delivery: { notificationId: string; channel: Channel; nextAttemptAt: Date; now: Date },
  ): Promise<void> {
    // A savepoint, so a failed insert leaves the caller's transaction usable.
    await client.query('SAVEPOINT notification_delivery');

    try {
      await client.query(
        `INSERT INTO "NotificationDeliveries"
           ("notificationId", "channel", "status", "nextAttemptAt", "createdAt", "updatedAt")
         VALUES ($1, $2, 'queued', $3, $4, $4)`,
        [delivery.notificationId, delivery.channel, delivery.nextAttemptAt, delivery.now],
      );
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT notification_delivery');
      throw error;
    }

    await client.query('RELEASE SAVEPOINT notification_delivery');
  }

  /** The member's tracked fields as text, or null when no profile exists yet. */
  async snapshot(userId: string): Promise<ProfileSnapshot | null> {
    const result = await this.db.query<SnapshotRow>(
      `SELECT split_part(btrim(u."name"), ' ', 1) AS "firstName",
              p."profileRef", u."profileReviewStatus" AS "reviewStatus",
              to_char(pp."dateOfBirth", 'YYYY-MM-DD') AS "dateOfBirth",
              pp."maritalStatus"::text AS "maritalStatus",
              pp."heightCm"::text AS "heightCm",
              pr."religion", pr."caste", pr."subcaste",
              pl."country", pl."state", pl."city",
              pw."education", pw."occupation", pw."annualIncomeRange"
       FROM "Users" u
       JOIN "Profiles" p ON p."userId" = u."id"
       LEFT JOIN "ProfilePersonal" pp ON pp."profileId" = p."id"
       LEFT JOIN "ProfileReligious" pr ON pr."profileId" = p."id"
       LEFT JOIN "ProfileLocations" pl ON pl."profileId" = p."id"
       LEFT JOIN "ProfileProfessional" pw ON pw."profileId" = p."id"
       WHERE u."id" = $1`,
      [userId],
    );
    const row = result.rows[0];

    if (!row) {
      return null;
    }

    const values = Object.fromEntries(
      TRACKED_PROFILE_FIELDS.map((field) => [field, row[field] ?? null]),
    ) as Record<TrackedProfileField, string | null>;

    return {
      firstName: row.firstName,
      profileRef: row.profileRef,
      reviewStatus: row.reviewStatus,
      values,
    };
  }

  async interestCounterparts(subjectId: string): Promise<string[]> {
    const result = await this.db.query<{ id: string }>(
      `SELECT DISTINCT other."id"
       FROM "Interests" i
       JOIN "Users" other
         ON other."id" = CASE WHEN i."senderId" = $1 THEN i."receiverId" ELSE i."senderId" END
       WHERE ($1 IN (i."senderId", i."receiverId"))
         AND i."status" IN ('pending', 'accepted')
         AND other."accountStatus" = 'active'
         AND other."deletionScheduledPurgeAt" IS NULL
       ORDER BY other."id"`,
      [subjectId],
    );

    return result.rows.map((row) => row.id);
  }

  async list(userId: string): Promise<NotificationView[]> {
    const result = await this.db.query<NotificationRow>(
      `SELECT "id", "code", "type", "title", "body", "data", "isRead", "readAt", "createdAt"
       FROM "Notifications"
       WHERE "userId" = $1 AND "inApp"
       ORDER BY "createdAt" DESC, "id" DESC
       LIMIT ${NOTIFICATIONS_LIST_LIMIT}`,
      [userId],
    );

    return result.rows.map((row) => ({
      id: row.id,
      code: row.code,
      type: row.type,
      title: row.title,
      body: row.body,
      url: typeof row.data?.url === 'string' ? row.data.url : null,
      data: row.data,
      isRead: row.isRead,
      readAt: row.readAt ? new Date(row.readAt).toISOString() : null,
      createdAt: new Date(row.createdAt).toISOString(),
    }));
  }

  async unreadCount(userId: string): Promise<number> {
    const result = await this.db.query<{ count: string }>(
      `SELECT count(*) AS "count" FROM "Notifications"
       WHERE "userId" = $1 AND "isRead" = false AND "inApp"`,
      [userId],
    );

    return Number(result.rows[0].count);
  }

  /** False when the notification does not exist, is hidden or belongs to someone else. */
  async markRead(userId: string, notificationId: string, now: Date): Promise<boolean> {
    const result = await this.db.query(
      `UPDATE "Notifications"
       SET "isRead" = true, "readAt" = COALESCE("readAt", $3)
       WHERE "id" = $1 AND "userId" = $2 AND "inApp"`,
      [notificationId, userId, now],
    );

    return (result.rowCount ?? 0) > 0;
  }

  async markAllRead(userId: string, now: Date): Promise<number> {
    const result = await this.db.query(
      `UPDATE "Notifications" SET "isRead" = true, "readAt" = $2
       WHERE "userId" = $1 AND "isRead" = false AND "inApp"`,
      [userId, now],
    );

    return result.rowCount ?? 0;
  }

  async preferences(
    userId: string,
  ): Promise<{ choices: StoredPreference[]; quietHours: QuietHours }> {
    const user = await this.db.query(
      `SELECT ${QUIET_HOURS_COLUMNS} FROM "Users" WHERE "id" = $1`,
      [userId],
    );
    const choices = await this.db.query(
      `SELECT "code", "channel", "enabled" FROM "NotificationPreferences" WHERE "userId" = $1`,
      [userId],
    );

    return { choices: choices.rows, quietHours: user.rows[0] as QuietHours };
  }

  async savePreferences(
    userId: string,
    choices: readonly PreferenceInput[],
    quietHours: QuietHours | undefined,
    now: Date,
  ): Promise<void> {
    await this.db.transaction(async (client) => {
      for (const choice of choices) {
        await client.query(
          `INSERT INTO "NotificationPreferences" ("userId", "code", "channel", "enabled", "updatedAt")
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT ("userId", "code", "channel")
           DO UPDATE SET "enabled" = EXCLUDED."enabled", "updatedAt" = EXCLUDED."updatedAt"`,
          [userId, choice.code, choice.channel, choice.enabled, now],
        );
      }

      if (quietHours) {
        await client.query(
          `UPDATE "Users"
           SET "quietHoursStart" = $2::time, "quietHoursEnd" = $3::time, "timeZone" = $4,
               "updatedAt" = $5
           WHERE "id" = $1`,
          [userId, quietHours.start, quietHours.end, quietHours.timeZone, now],
        );
      }
    });
  }

  async claimDue(now: Date, leaseUntil: Date, limit: number): Promise<ClaimedDelivery[]> {
    // SKIP LOCKED: two workers never claim the same row; the lease hides a
    // claimed row from both until its outcome is written or the lease runs out.
    const claimed = await this.db.query(
      `WITH due AS (
         SELECT "id" FROM "NotificationDeliveries"
         WHERE "status" IN ('queued', 'failed') AND "nextAttemptAt" <= $1
         ORDER BY "nextAttemptAt", "id"
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       )
       UPDATE "NotificationDeliveries" d
       SET "nextAttemptAt" = $2, "updatedAt" = $1
       FROM due, "Notifications" n, "Users" u, "NotificationTemplates" t
       WHERE d."id" = due."id"
         AND n."id" = d."notificationId"
         AND u."id" = n."userId"
         AND t."code" = n."code" AND t."locale" = $4
       RETURNING d."id", d."notificationId", n."userId", n."code", d."channel", d."attempts",
                 u."email", u."mobile", n."title", n."body",
                 t."emailSubject", t."emailText", n."data"`,
      [now, leaseUntil, limit, TEMPLATE_LOCALE],
    );

    return claimed.rows.map((row) => ({
      id: row.id,
      notificationId: row.notificationId,
      userId: row.userId,
      code: row.code,
      channel: row.channel,
      attempts: row.attempts,
      email: row.email,
      mobile: row.mobile,
      title: row.title,
      body: row.body,
      emailSubject: row.emailSubject,
      emailText: row.emailText,
      data: row.data,
    }));
  }

  async pushTargets(userId: string): Promise<PushTarget[]> {
    const result = await this.db.query(
      `SELECT endpoint, p256dh, auth FROM "PushSubscriptions"
        WHERE "userId" = $1 AND "revokedAt" IS NULL ORDER BY "createdAt" DESC`,
      [userId],
    );
    return result.rows;
  }

  async nativePushTargets(userId: string): Promise<NativePushTarget[]> {
    const result = await this.db.query(
      `SELECT "deviceId", platform, "pushToken" FROM "NativeDevices"
        WHERE "userId" = $1 AND "revokedAt" IS NULL AND "pushToken" IS NOT NULL ORDER BY "lastSeenAt" DESC`,
      [userId],
    );
    return result.rows;
  }

  /** The push service says this token will never work again: forget it (the install stays, the app registers a new token). */
  async dropNativeToken(deviceId: string): Promise<void> {
    await this.db.query(`UPDATE "NativeDevices" SET "pushToken" = NULL WHERE "deviceId" = $1`, [deviceId]);
  }

  async revokePushEndpoint(endpoint: string, now: Date): Promise<void> {
    await this.db.query(
      `UPDATE "PushSubscriptions" SET "revokedAt" = $2 WHERE endpoint = $1 AND "revokedAt" IS NULL`,
      [endpoint, now],
    );
  }

  async markPushSuccess(endpoint: string, now: Date): Promise<void> {
    await this.db.query(`UPDATE "PushSubscriptions" SET "lastSuccessAt" = $2 WHERE endpoint = $1`, [endpoint, now]);
  }

  async queueFallback(notificationId: string, channel: Channel, now: Date): Promise<boolean> {
    const result = await this.db.query(
      `INSERT INTO "NotificationDeliveries"
         ("notificationId", "channel", "status", "nextAttemptAt", "createdAt", "updatedAt")
       VALUES ($1, $2, 'queued', $3, $3, $3)
       ON CONFLICT ("notificationId", "channel") DO NOTHING
       RETURNING "id"`,
      [notificationId, channel, now],
    );
    return result.rows.length > 0;
  }

  async recordOutcome(id: string, outcome: DeliveryOutcome): Promise<void> {
    await this.db.query(
      `UPDATE "NotificationDeliveries"
       SET "status" = $2::varchar, "attempts" = $3, "nextAttemptAt" = $4, "lastError" = $5,
           "sentAt" = CASE WHEN $2::varchar = 'sent' THEN $6::timestamptz ELSE "sentAt" END,
           "updatedAt" = $6
       WHERE "id" = $1`,
      [
        id,
        outcome.status,
        outcome.attempts,
        outcome.nextAttemptAt,
        outcome.lastError,
        outcome.now,
      ],
    );
  }
}
