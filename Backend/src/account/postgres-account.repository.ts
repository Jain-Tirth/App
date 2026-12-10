import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { notificationEvents } from '../notifications/notification-events';
import {
  NotificationsService,
  type NotificationEmitter,
} from '../notifications/notifications.service';
import {
  NOTIFICATION_KEY_CODES,
  NOTIFICATION_KEYS,
  type AccountRepository,
  type AccountSettings,
  type AuditContext,
  type CreateExportResult,
  type DeletionState,
  type ExportArchive,
  type ExportRequestRecord,
  type NotificationKey,
  type NotificationPrefs,
  type SettingsPatch,
} from './account.types';
import { recordAccountAudit } from './postgres-account-audit';

type Db = Pick<DatabaseService, 'query' | 'transaction'>;

/**
 * The phase 1 in-app toggles, now stored as in-app channel choices in
 * "NotificationPreferences" (no row means the default, on).
 */
const SETTINGS_COLUMNS = `u."language", u."profileVisibility",
  (SELECT jsonb_object_agg(np."code", np."enabled") FROM "NotificationPreferences" np
   WHERE np."userId" = u."id" AND np."channel" = 'in_app') AS "inApp"`;
const EXPORT_COLUMNS = `"id", "status", "requestedAt", "expiresAt", "archive"`;

function toSettings(row: any): AccountSettings {
  const inApp = (row.inApp ?? {}) as Record<string, boolean>;
  const notifications = {} as NotificationPrefs;

  for (const key of NOTIFICATION_KEYS) {
    notifications[key] = inApp[NOTIFICATION_KEY_CODES[key]] ?? true;
  }

  return {
    language: row.language,
    notifications,
    profileVisibility: row.profileVisibility,
  };
}

function toExportRequest(row: any): ExportRequestRecord {
  return {
    id: row.id,
    status: row.status,
    requestedAt: new Date(row.requestedAt),
    expiresAt: new Date(row.expiresAt),
    archive: row.archive ?? null,
  };
}

function toDeletion(row: any): DeletionState {
  return {
    requestedAt: new Date(row.deletionRequestedAt),
    scheduledPurgeAt: new Date(row.deletionScheduledPurgeAt),
  };
}

@Injectable()
export class PostgresAccountRepository implements AccountRepository {
  constructor(
    @Inject(DatabaseService) private readonly db: Db,
    @Inject(NotificationsService) private readonly notifications: NotificationEmitter,
  ) {}

  async getSettings(userId: string): Promise<AccountSettings | null> {
    const result = await this.db.query(
      `SELECT ${SETTINGS_COLUMNS} FROM "Users" u WHERE u."id" = $1`,
      [userId],
    );

    return result.rows[0] ? toSettings(result.rows[0]) : null;
  }

  async updateSettings(
    userId: string,
    patch: SettingsPatch,
  ): Promise<AccountSettings> {
    return this.db.transaction(async (client) => {
      await client.query(
        `UPDATE "Users"
         SET "language" = COALESCE($2::text, "language"),
             "profileVisibility" = COALESCE($3::text, "profileVisibility"),
             "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = $1`,
        [userId, patch.language ?? null, patch.profileVisibility ?? null],
      );

      for (const [key, enabled] of Object.entries(patch.notifications ?? {})) {
        await client.query(
          `INSERT INTO "NotificationPreferences" ("userId", "code", "channel", "enabled")
           VALUES ($1, $2, 'in_app', $3)
           ON CONFLICT ("userId", "code", "channel")
           DO UPDATE SET "enabled" = EXCLUDED."enabled", "updatedAt" = CURRENT_TIMESTAMP`,
          [userId, NOTIFICATION_KEY_CODES[key as NotificationKey], enabled],
        );
      }

      const result = await client.query(
        `SELECT ${SETTINGS_COLUMNS} FROM "Users" u WHERE u."id" = $1`,
        [userId],
      );

      return toSettings(result.rows[0]);
    });
  }

  async revokeAllSessions(userId: string, audit: AuditContext): Promise<void> {
    await this.db.transaction(async (client) => {
      await client.query(
        `UPDATE "Users" SET "sessionVersion" = "sessionVersion" + 1,
                            "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = $1`,
        [userId],
      );
      await client.query(`DELETE FROM "UserSessions" WHERE "userId" = $1`, [userId]);
      await client.query(`DELETE FROM "NativeSessions" WHERE "userId" = $1`, [userId]);
      await recordAccountAudit(client, { userId, eventType: 'logout_all', context: audit });
    });
  }

  async createExportRequest(
    userId: string,
    now: Date,
    expiresAt: Date,
    audit: AuditContext,
  ): Promise<CreateExportResult> {
    return this.db.transaction(async (client) => {
      // The member row is the lock that serialises concurrent requests.
      await client.query(`SELECT "id" FROM "Users" WHERE "id" = $1 FOR UPDATE`, [
        userId,
      ]);

      const pending = await client.query(
        `SELECT 1 FROM "AccountExportRequests"
         WHERE "userId" = $1 AND "status" = 'pending' AND "expiresAt" > $2`,
        [userId, now],
      );

      if (pending.rows.length > 0) {
        return { kind: 'alreadyPending' } as const;
      }

      const created = await client.query(
        `INSERT INTO "AccountExportRequests" ("userId", "requestedAt", "expiresAt")
         VALUES ($1, $2, $3) RETURNING ${EXPORT_COLUMNS}`,
        [userId, now, expiresAt],
      );

      await recordAccountAudit(client, {
        userId,
        eventType: 'export_requested',
        requestId: created.rows[0].id,
        context: audit,
      });

      return { kind: 'created', request: toExportRequest(created.rows[0]) } as const;
    });
  }

  async recordExportDownload(
    userId: string,
    requestId: string,
    audit: AuditContext,
  ): Promise<void> {
    await recordAccountAudit(
      { query: (sql, params) => this.db.query(sql, params) },
      { userId, eventType: 'export_downloaded', requestId, context: audit },
    );
  }

  async findExportRequest(
    userId: string,
    requestId: string,
  ): Promise<ExportRequestRecord | null> {
    const result = await this.db.query(
      `SELECT ${EXPORT_COLUMNS} FROM "AccountExportRequests"
       WHERE "id" = $1 AND "userId" = $2`,
      [requestId, userId],
    );

    return result.rows[0] ? toExportRequest(result.rows[0]) : null;
  }

  async storeExportArchive(
    requestId: string,
    archive: ExportArchive,
    now: Date,
  ): Promise<ExportRequestRecord> {
    const result = await this.db.query(
      `UPDATE "AccountExportRequests"
       SET "archive" = COALESCE("archive", $2::jsonb),
           "status" = 'ready',
           "generatedAt" = COALESCE("generatedAt", $3)
       WHERE "id" = $1
       RETURNING ${EXPORT_COLUMNS}`,
      [requestId, JSON.stringify(archive), now],
    );

    return toExportRequest(result.rows[0]);
  }

  /**
   * The member's own data only. Other members appear as a profile reference
   * and first name, the same card fields discovery shows; credentials, tokens
   * and the encrypted ID number are never selected.
   */
  async buildExportArchive(userId: string, now: Date): Promise<ExportArchive> {
    const profile = await this.db.query(
      `SELECT fn_get_profile_by_user_id($1) AS "profile"`,
      [userId],
    );
    const settings = await this.getSettings(userId);
    const kyc = await this.db.query(
      `SELECT "status", "documentType", "idNumberLast4", "createdAt", "updatedAt"
       FROM "KycVerifications" WHERE "userId" = $1`,
      [userId],
    );
    const photos = await this.db.query(
      `SELECT "id", "isPrimary", "sortOrder", "validationStatus", "uploadedAt"
       FROM "ProfilePhotos" WHERE "userId" = $1 ORDER BY "sortOrder", "uploadedAt"`,
      [userId],
    );
    const consents = await this.db.query(
      `SELECT "code", "version", "language", "textSnapshot", "grantedAt",
              "expiresAt", "revokedAt", "source"
       FROM "ConsentRecords" WHERE "userId" = $1 ORDER BY "grantedAt", "id"`,
      [userId],
    );
    const interests = await this.db.query(
      `SELECT i."id", i."status"::text AS "status", i."createdAt", i."respondedAt",
              CASE WHEN i."senderId" = $1 THEN 'sent' ELSE 'received' END AS "direction",
              p."profileRef" AS "profileRef",
              split_part(btrim(o."name"), ' ', 1) AS "firstName"
       FROM "Interests" i
         JOIN "Users" o
           ON o."id" = CASE WHEN i."senderId" = $1 THEN i."receiverId" ELSE i."senderId" END
         LEFT JOIN "Profiles" p ON p."userId" = o."id"
       WHERE i."senderId" = $1 OR i."receiverId" = $1
       ORDER BY i."createdAt", i."id"`,
      [userId],
    );
    const shortlists = await this.db.query(
      `SELECT l."id" AS "listId", l."name", l."isDefault", l."createdAt",
              sp."createdAt" AS "addedAt", p."profileRef" AS "profileRef"
       FROM "ShortlistLists" l
         LEFT JOIN "ShortlistProfiles" sp ON sp."listId" = l."id"
         LEFT JOIN "Profiles" p ON p."userId" = sp."targetId"
       WHERE l."userId" = $1
       ORDER BY l."createdAt", l."id", sp."createdAt"`,
      [userId],
    );

    // Phase 3 data about the member. Other members appear only by profile ID and first name, never by internal ID.
    const stories = await this.db.query(
      `SELECT s."displayNames", s.story, s."weddingMonth", s.city, s.status, s."createdAt", s."publishedAt",
              CASE WHEN s."submittedBy" = $1 THEN 'submitter' ELSE 'partner' END AS "yourRole"
       FROM "SuccessStories" s WHERE s."submittedBy" = $1 OR s."partnerId" = $1 ORDER BY s."createdAt"`,
      [userId],
    );
    const referral = await this.db.query(
      `SELECT (SELECT code FROM "ReferralCodes" WHERE "userId" = $1) AS "yourCode",
              (SELECT code FROM "Referrals" WHERE "referredUserId" = $1) AS "joinedWithCode",
              (SELECT count(*)::int FROM "Referrals" WHERE "referrerId" = $1) AS "membersInvited"`,
      [userId],
    );
    const experiments = await this.db.query(
      `SELECT e.key, e.surface, a.variant, a."assignedAt" FROM "ExperimentAssignments" a JOIN "Experiments" e ON e.id = a."experimentId"
       WHERE a."userId" = $1 ORDER BY a."assignedAt"`,
      [userId],
    );
    const events = await this.db.query(
      `SELECT name, props, "createdAt" FROM "AnalyticsEvents" WHERE "userId" = $1 ORDER BY "createdAt" DESC LIMIT 1000`,
      [userId],
    );
    const eliteClient = await this.db.query(`SELECT status, "startedAt", "endedAt" FROM "EliteClients" WHERE "userId" = $1`, [userId]);
    const eliteIntros = await this.db.query(
      `SELECT i.note, i.status, i."createdAt", CASE WHEN i."clientId" = $1 THEN 'client' ELSE 'candidate' END AS "yourRole",
              p."profileRef" AS "otherProfileRef", split_part(btrim(o.name), ' ', 1) AS "otherFirstName"
       FROM "EliteIntroductions" i
         JOIN "Users" o ON o.id = CASE WHEN i."clientId" = $1 THEN i."candidateId" ELSE i."clientId" END
         LEFT JOIN "Profiles" p ON p."userId" = o.id
       WHERE i."clientId" = $1 OR i."candidateId" = $1 ORDER BY i."createdAt"`,
      [userId],
    );
    const eliteMeetings = await this.db.query(
      `SELECT "scheduledAt", "durationMinutes", mode, agenda, status FROM "EliteMeetings" WHERE "clientId" = $1 ORDER BY "scheduledAt"`,
      [userId],
    );

    const lists = new Map<string, any>();

    for (const row of shortlists.rows) {
      if (!lists.has(row.listId)) {
        lists.set(row.listId, {
          id: row.listId,
          name: row.name,
          isDefault: row.isDefault,
          createdAt: row.createdAt,
          profiles: [],
        });
      }

      if (row.profileRef) {
        lists.get(row.listId).profiles.push({
          profileRef: row.profileRef,
          addedAt: row.addedAt,
        });
      }
    }

    const asRecord = (row: any) => {
      const { direction, ...rest } = row;

      return rest;
    };

    return {
      format: 'dhobi-matrimony-export',
      version: 1,
      exportedAt: now.toISOString(),
      account: profile.rows[0]?.profile ?? null,
      settings,
      verification: kyc.rows[0] ?? null,
      photos: photos.rows,
      consents: consents.rows,
      interests: {
        sent: interests.rows.filter((row) => row.direction === 'sent').map(asRecord),
        received: interests.rows
          .filter((row) => row.direction === 'received')
          .map(asRecord),
      },
      shortlists: [...lists.values()],
      successStories: stories.rows,
      referrals: referral.rows[0] ?? null,
      experiments: experiments.rows,
      analyticsEvents: events.rows,
      elite: {
        membership: eliteClient.rows[0] ?? null,
        introductions: eliteIntros.rows,
        meetings: eliteMeetings.rows,
      },
    };
  }

  async scheduleDeletion(
    userId: string,
    requestedAt: Date,
    purgeAt: Date,
    audit: AuditContext,
  ): Promise<DeletionState> {
    return this.db.transaction(async (client) => {
      const current = await client.query(
        `SELECT "deletionRequestedAt", "deletionScheduledPurgeAt" FROM "Users"
         WHERE "id" = $1 FOR UPDATE`,
        [userId],
      );

      if (current.rows.length === 0) {
        throw new Error(`Member ${userId} not found while scheduling deletion.`);
      }

      // Two parallel requests: the second finds the schedule the first made.
      if (current.rows[0].deletionRequestedAt) {
        return toDeletion(current.rows[0]);
      }

      const updated = await client.query(
        `UPDATE "Users"
         SET "deletionRequestedAt" = $2, "deletionScheduledPurgeAt" = $3,
             "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = $1
         RETURNING "deletionRequestedAt", "deletionScheduledPurgeAt"`,
        [userId, requestedAt, purgeAt],
      );

      await recordAccountAudit(client, {
        userId,
        eventType: 'deletion_requested',
        context: audit,
      });
      await this.notifications.emit(
        notificationEvents.deletionScheduled(userId, requestedAt, purgeAt),
        client,
      );

      return toDeletion(updated.rows[0]);
    });
  }

  async findDeletion(userId: string): Promise<DeletionState | null> {
    const result = await this.db.query(
      `SELECT "deletionRequestedAt", "deletionScheduledPurgeAt" FROM "Users"
       WHERE "id" = $1 AND "deletionRequestedAt" IS NOT NULL`,
      [userId],
    );

    return result.rows[0] ? toDeletion(result.rows[0]) : null;
  }

  async cancelDeletion(userId: string, audit: AuditContext): Promise<void> {
    await this.db.transaction(async (client) => {
      const cleared = await client.query(
        `UPDATE "Users"
         SET "deletionRequestedAt" = NULL, "deletionScheduledPurgeAt" = NULL,
             "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = $1 AND "deletionRequestedAt" IS NOT NULL
         RETURNING "id"`,
        [userId],
      );

      if (cleared.rows.length > 0) {
        await recordAccountAudit(client, {
          userId,
          eventType: 'deletion_cancelled',
          context: audit,
        });
      }
    });
  }
}
