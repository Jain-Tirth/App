import { HttpStatus, Injectable } from '@nestjs/common';
import { detectContact } from '../chat/chat-rules';
import { ApiException } from '../common/api-error';
import { DatabaseService } from '../database/database.service';
import type { SubmitSuccessStoryDto } from './dto/success-story.dto';

const bad = (code: string, message: string) => new ApiException(HttpStatus.BAD_REQUEST, code, message, null);
const notFound = () => new ApiException(HttpStatus.NOT_FOUND, 'STORY_NOT_FOUND', 'That story does not exist.', null);
const conflict = (code: string, message: string) => new ApiException(HttpStatus.CONFLICT, code, message, null);

const MEMBER_COLUMNS = `s.id, s."displayNames", s.story, s."weddingMonth", s.city, s.status, s."rejectReason",
  s."createdAt", s."publishedAt", (s."submittedBy" = $1) AS "isSubmitter", s."partnerConsentAt" IS NOT NULL AS "partnerConsented"`;

/**
 * Success stories (spec/13 section 6): a member submits, the partner consents, an admin approves, and only then is it
 * public, with first names only. Either partner can withdraw at any time, which takes it down.
 */
@Injectable()
export class SuccessStoriesService {
  constructor(private readonly db: DatabaseService) {}

  async submit(userId: string, dto: SubmitSuccessStoryDto) {
    const displayNames = dto.displayNames.trim();
    const story = dto.story.trim();
    const city = dto.city?.trim() || null;
    for (const [field, value] of [['displayNames', displayNames], ['story', story], ['city', city ?? '']] as const) {
      if (value && detectContact(value).length > 0) {
        throw bad('STORY_CONTACT_DETAILS', `${field} cannot contain phone numbers, emails or links.`);
      }
    }
    const partner = (
      await this.db.query<{ id: string }>(
        `SELECT u.id FROM "Profiles" p JOIN "Users" u ON u.id = p."userId"
          WHERE p."profileRef" = $1 AND u.id <> $2 AND u."deletionRequestedAt" IS NULL`,
        [dto.partnerProfileRef.trim(), userId],
      )
    ).rows[0];
    if (!partner) throw bad('STORY_PARTNER_NOT_FOUND', 'We could not find that profile ID.');
    // Only people who matched here: an accepted interest in either direction.
    const matched = await this.db.query(
      `SELECT 1 FROM "Interests" WHERE status = 'accepted'
          AND (("senderId" = $1 AND "receiverId" = $2) OR ("senderId" = $2 AND "receiverId" = $1)) LIMIT 1`,
      [userId, partner.id],
    );
    if (!matched.rows[0]) throw bad('STORY_NOT_A_MATCH', 'A story can be shared with someone you matched with here (an accepted interest).');
    try {
      const created = await this.db.query<{ id: string }>(
        `INSERT INTO "SuccessStories"("submittedBy", "partnerId", "displayNames", story, "weddingMonth", city)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [userId, partner.id, displayNames, story, dto.weddingMonth ?? null, city],
      );
      return { id: created.rows[0].id, status: 'awaitingPartner' as const };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw conflict('STORY_EXISTS', 'You already have a story with this member.');
      throw error;
    }
  }

  /** Stories the member submitted or is asked to consent to. */
  async mine(userId: string) {
    const result = await this.db.query(
      `SELECT ${MEMBER_COLUMNS} FROM "SuccessStories" s
        WHERE (s."submittedBy" = $1 OR s."partnerId" = $1) ORDER BY s."createdAt" DESC LIMIT 20`,
      [userId],
    );
    return { items: result.rows };
  }

  async consent(userId: string, storyId: string, agree: boolean) {
    const updated = await this.db.query<{ status: string }>(
      agree
        ? `UPDATE "SuccessStories" SET "partnerConsentAt" = now(), status = 'pendingReview', "updatedAt" = now()
            WHERE id = $1 AND "partnerId" = $2 AND status = 'awaitingPartner' RETURNING status`
        : `UPDATE "SuccessStories" SET status = 'declined', "updatedAt" = now()
            WHERE id = $1 AND "partnerId" = $2 AND status = 'awaitingPartner' RETURNING status`,
      [storyId, userId],
    );
    if (!updated.rows[0]) await this.explainMissing(userId, storyId);
    return { id: storyId, status: updated.rows[0].status };
  }

  /** Either partner withdraws consent; a published story comes down at once. */
  async withdraw(userId: string, storyId: string) {
    const updated = await this.db.query<{ status: string }>(
      `UPDATE "SuccessStories" SET status = 'withdrawn', "withdrawnAt" = now(), "updatedAt" = now()
        WHERE id = $1 AND ("submittedBy" = $2 OR "partnerId" = $2) AND status IN ('awaitingPartner', 'pendingReview', 'published')
        RETURNING status`,
      [storyId, userId],
    );
    if (!updated.rows[0]) await this.explainMissing(userId, storyId);
    return { id: storyId, status: 'withdrawn' as const };
  }

  private async explainMissing(userId: string, storyId: string): Promise<never> {
    const found = await this.db.query(`SELECT 1 FROM "SuccessStories" WHERE id = $1 AND ("submittedBy" = $2 OR "partnerId" = $2)`, [storyId, userId]);
    if (!found.rows[0]) throw notFound();
    throw conflict('STORY_STATE_CHANGED', 'This story has already moved on. Please refresh.');
  }

  /** Public: published stories, first names only. */
  async published(limit = 30) {
    const result = await this.db.query(
      `SELECT s.id, s."displayNames", s.story, s."weddingMonth", s.city, s."publishedAt" FROM "SuccessStories" s
        WHERE s.status = 'published'
          -- Hidden as soon as either partner asks to delete their account (the purge then withdraws it).
          AND NOT EXISTS (SELECT 1 FROM "Users" u WHERE u.id IN (s."submittedBy", s."partnerId") AND u."deletionRequestedAt" IS NOT NULL)
        ORDER BY s."publishedAt" DESC LIMIT $1`,
      [Math.min(Math.max(limit, 1), 50)],
    );
    return { items: result.rows };
  }

  async adminList(status: string) {
    const result = await this.db.query(
      `SELECT s.id, s."displayNames", s.story, s."weddingMonth", s.city, s.status, s."createdAt", s."publishedAt", s."rejectReason",
              ps."profileRef" AS "submitterProfileRef", pp."profileRef" AS "partnerProfileRef"
         FROM "SuccessStories" s
         LEFT JOIN "Profiles" ps ON ps."userId" = s."submittedBy"
         LEFT JOIN "Profiles" pp ON pp."userId" = s."partnerId"
        WHERE s.status = $1 ORDER BY s."createdAt" ASC LIMIT 100`,
      [status],
    );
    return { items: result.rows };
  }

  async review(adminId: string, storyId: string, decision: { approve: true } | { approve: false; reason: string }, audit: { requestId: string; ip: string; userAgent: string }) {
    return this.db.transaction(async (client) => {
      const updated = await client.query(
        decision.approve
          ? `UPDATE "SuccessStories" SET status = 'published', "reviewedBy" = $2, "reviewedAt" = now(), "publishedAt" = now(), "updatedAt" = now()
              WHERE id = $1 AND status = 'pendingReview' RETURNING id`
          : `UPDATE "SuccessStories" SET status = 'rejected', "reviewedBy" = $2, "reviewedAt" = now(), "rejectReason" = $3, "updatedAt" = now()
              WHERE id = $1 AND status = 'pendingReview' RETURNING id`,
        decision.approve ? [storyId, adminId] : [storyId, adminId, decision.reason.trim()],
      );
      if (!updated.rows[0]) {
        const exists = await client.query(`SELECT 1 FROM "SuccessStories" WHERE id = $1`, [storyId]);
        if (!exists.rows[0]) throw notFound();
        throw conflict('STORY_STATE_CHANGED', 'This story is not waiting for review.');
      }
      await client.query(
        `INSERT INTO "AdminAuditLog"("adminId", action, "targetId", notes, "requestId", "ipAddress", "userAgent", "createdAt")
         VALUES ($1,$2,NULL,$3,$4,$5,$6,now())`,
        [adminId, decision.approve ? 'SUCCESS_STORY_PUBLISHED' : 'SUCCESS_STORY_REJECTED', `story=${storyId}${decision.approve ? '' : ` reason=${decision.reason}`}`,
         audit.requestId, audit.ip, audit.userAgent],
      );
      return { id: storyId, status: decision.approve ? 'published' : 'rejected' };
    });
  }
}
