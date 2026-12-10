import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import type { DatabaseClient } from '../database/database.types';
import type { DatabaseService } from '../database/database.service';

export type FlagSurface = 'bio' | 'chat';
export type FlagKind = 'payment' | 'contact';

/** More flagged attempts than this in an hour and the member is slowed down (SEC-35: scam probing). */
export const CONTENT_FLAGS_PER_HOUR = 5;

/**
 * Records a blocked attempt for moderators (ModerationActions 'contentFlagged', shown in the member's moderation
 * history) and slows down a member who keeps trying. Only where and what kind are stored, never the text itself.
 * Call it outside any transaction that is about to roll back, or the record is lost.
 */
export async function recordContentFlag(db: DatabaseService | DatabaseClient, userId: string, surface: FlagSurface, kind: FlagKind): Promise<void> {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM "ModerationActions" WHERE "targetUserId" = $1 AND action = 'contentFlagged' AND "createdAt" > now() - interval '1 hour'`,
    [userId],
  );
  await db.query(
    `INSERT INTO "ModerationActions"("targetUserId", action, "actorId", "reportId", note, "createdAt") VALUES ($1, 'contentFlagged', NULL, NULL, $2, now())`,
    [userId, `surface=${surface} kind=${kind}`],
  );
  if ((rows[0].n as number) + 1 > CONTENT_FLAGS_PER_HOUR) {
    throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, 'CONTENT_FLAG_RATE_LIMITED', 'Too many blocked attempts. Please try again later.', null, { 'Retry-After': '3600' });
  }
}

export const bioPaymentSolicitation = () =>
  new ApiException(HttpStatus.BAD_REQUEST, 'BIO_PAYMENT_SOLICITATION', 'Your profile text cannot ask for money or share payment details.', null);

export const bioContactDetails = () =>
  new ApiException(HttpStatus.BAD_REQUEST, 'BIO_CONTACT_DETAILS', 'Your profile text cannot include phone numbers, email addresses or links. Members share contact details through the app.', null);

export const messagePaymentBlocked = () =>
  new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'MESSAGE_PAYMENT_BLOCKED', 'Messages cannot ask for money or share payment details, so this was not sent. Never send money to someone you met online.', null);
