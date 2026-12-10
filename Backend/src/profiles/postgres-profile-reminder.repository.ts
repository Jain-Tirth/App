import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import type {
  ProfileReminderConfig,
  ProfileReminderRepository,
  ReminderCandidate,
} from './profile-reminder.service';

const DAY_MS = 86_400_000;

@Injectable()
export class PostgresProfileReminderRepository implements ProfileReminderRepository {
  constructor(private readonly db: DatabaseService) {}

  async findDue(
    now: Date,
    config: ProfileReminderConfig,
    limit: number,
  ): Promise<ReminderCandidate[]> {
    const result = await this.db.query<ReminderCandidate>(
      `SELECT u."id" AS "userId", u."email", split_part(btrim(u."name"), ' ', 1) AS "firstName"
       FROM "Users" u
       WHERE u."role" = 'user'
         AND u."mobileVerified" = true
         AND u."profileReviewStatus" IN ('draft', 'needsChanges')
         AND u."accountStatus" <> 'blocked'
         AND u."deletionScheduledPurgeAt" IS NULL
         AND u."createdAt" <= $1
         AND u."profileReminderCount" < $2
         AND (u."profileReminderSentAt" IS NULL OR u."profileReminderSentAt" <= $3)
       ORDER BY u."createdAt", u."id"
       LIMIT $4`,
      [
        new Date(now.getTime() - config.afterDays * DAY_MS),
        config.maxCount,
        new Date(now.getTime() - config.everyDays * DAY_MS),
        limit,
      ],
    );

    return result.rows;
  }

  async markSent(userId: string, now: Date): Promise<void> {
    await this.db.query(
      `UPDATE "Users"
       SET "profileReminderCount" = "profileReminderCount" + 1, "profileReminderSentAt" = $2
       WHERE "id" = $1`,
      [userId, now],
    );
  }
}
