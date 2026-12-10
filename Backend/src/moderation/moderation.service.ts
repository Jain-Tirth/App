import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import type { DatabaseClient } from '../database/database.types';
import type { AuditTrail } from '../entitlements/entitlement.types';
import { writeAudit } from '../operations/admin-audit';
import { lockMember, standingReporters, type AutoHideRule } from './report-threshold';

export const MODERATION_CLOCK = Symbol('MODERATION_CLOCK');
export const MODERATION_RULE = Symbol('MODERATION_RULE');

const notFound = (code: string, message: string) => new ApiException(HttpStatus.NOT_FOUND, code, message, null);

/**
 * SEC-35 moderation: the report queue, decisions on reports, and lifting an automatic hide. Every step is
 * written to ModerationActions and, being an admin action, to AdminAuditLog in the same transaction.
 */
@Injectable()
export class ModerationService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(MODERATION_CLOCK) private readonly clock: () => Date,
    @Inject(MODERATION_RULE) private readonly rule: AutoHideRule,
  ) {}

  /** Open reports first by priority, then oldest; each row says whether the reported member is hidden. */
  async queue(status: 'open' | 'upheld' | 'dismissed' = 'open') {
    const result = await this.db.query(
      `SELECT r.id, r."reasonCode", r.priority, r.status, r."createdAt", r."resolvedAt", r."targetUserId",
              split_part(btrim(t.name), ' ', 1) AS "targetFirstName", t."hiddenForReportsAt",
              (SELECT count(DISTINCT o."reporterId")::int FROM "Reports" o WHERE o."targetUserId" = r."targetUserId" AND o.status IN ('open', 'upheld')) AS "standingReporters"
         FROM "Reports" r LEFT JOIN "Users" t ON t.id = r."targetUserId"
        WHERE r.status = $1
        ORDER BY CASE r.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, r."createdAt" ASC
        LIMIT 100`,
      [status],
    );
    return { items: result.rows, threshold: this.rule.threshold, windowDays: this.rule.windowDays };
  }

  /** One report with its evidence (the message snapshot) and what has been done about the reported member. */
  async get(id: string) {
    const report = (
      await this.db.query(
        `SELECT r.id, r."reasonCode", r.priority, r.status, r.details, r.evidence, r."createdAt", r."resolvedAt", r."resolutionNote",
                r."targetUserId", r."reporterId", split_part(btrim(t.name), ' ', 1) AS "targetFirstName", t."hiddenForReportsAt"
           FROM "Reports" r LEFT JOIN "Users" t ON t.id = r."targetUserId" WHERE r.id = $1`,
        [id],
      )
    ).rows[0];
    if (!report) throw notFound('REPORT_NOT_FOUND', 'That report does not exist.');
    const history = report.targetUserId
      ? (
          await this.db.query(
            `SELECT action, "actorId", "reportId", note, "createdAt" FROM "ModerationActions" WHERE "targetUserId" = $1 ORDER BY "createdAt" DESC LIMIT 50`,
            [report.targetUserId],
          )
        ).rows
      : [];
    return { ...report, history };
  }

  /**
   * Upholding keeps any hide in place (the moderator then uses the profile tools); dismissing recounts, and a
   * member no longer over the threshold is shown again.
   */
  async resolve(adminId: string, id: string, outcome: 'upheld' | 'dismissed', note: string, audit: AuditTrail) {
    const now = this.clock();
    return this.db.transaction(async (client) => {
      const target = (await client.query(`SELECT "targetUserId" FROM "Reports" WHERE id = $1`, [id])).rows[0];
      if (!target) throw notFound('REPORT_NOT_FOUND', 'That report does not exist.');
      if (target.targetUserId) await lockMember(client, target.targetUserId);
      const updated = await client.query(
        `UPDATE "Reports" SET status = $2, "resolvedAt" = $3, "resolvedBy" = $4, "resolutionNote" = $5 WHERE id = $1 AND status = 'open' RETURNING id`,
        [id, outcome, now, adminId, note],
      );
      if (updated.rows.length === 0) throw new ApiException(HttpStatus.CONFLICT, 'REPORT_ALREADY_RESOLVED', 'That report was already decided.', null);
      let unhidden = false;
      if (target.targetUserId) {
        await client.query(
          `INSERT INTO "ModerationActions"("targetUserId", action, "actorId", "reportId", note, "createdAt") VALUES ($1, $2, $3, $4, $5, $6)`,
          [target.targetUserId, outcome === 'upheld' ? 'reportUpheld' : 'reportDismissed', adminId, id, note, now],
        );
        if (outcome === 'dismissed' && (await standingReporters(client, target.targetUserId, this.rule, now)) < this.rule.threshold) {
          unhidden = await this.lift(client, target.targetUserId, null, id, 'Reports dismissed: below the auto-hide threshold', now);
        }
      }
      await writeAudit(client, adminId, outcome === 'upheld' ? 'report.uphold' : 'report.dismiss', `report ${id}${unhidden ? ' (profile shown again)' : ''}: ${note}`, audit, now);
      return { id, status: outcome, unhidden };
    });
  }

  /** A moderator shows a hidden member again, whatever the count (for example after checking the reports were coordinated). */
  async unhide(adminId: string, userId: string, note: string, audit: AuditTrail) {
    const now = this.clock();
    return this.db.transaction(async (client) => {
      await lockMember(client, userId);
      const lifted = await this.lift(client, userId, adminId, null, note, now);
      if (!lifted) throw new ApiException(HttpStatus.CONFLICT, 'NOT_HIDDEN', 'That member is not hidden.', null);
      await writeAudit(client, adminId, 'member.unhide', `member ${userId}: ${note}`, audit, now);
      return { userId, hidden: false };
    });
  }

  private async lift(client: DatabaseClient, userId: string, actorId: string | null, reportId: string | null, note: string, now: Date): Promise<boolean> {
    const lifted = await client.query(`UPDATE "Users" SET "hiddenForReportsAt" = NULL WHERE id = $1 AND "hiddenForReportsAt" IS NOT NULL RETURNING id`, [userId]);
    if (lifted.rows.length === 0) return false;
    await client.query(
      `INSERT INTO "ModerationActions"("targetUserId", action, "actorId", "reportId", note, "createdAt") VALUES ($1, 'unhide', $2, $3, $4, $5)`,
      [userId, actorId, reportId, note, now],
    );
    return true;
  }
}

export const DEFAULT_MODERATION_RULE = (): AutoHideRule => env.security.reportAutoHide;
