import type { DatabaseClient } from '../database/database.types';

export interface AutoHideRule {
  /** Distinct reporters within the window that hide the profile. */
  threshold: number;
  windowDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Distinct members whose reports against `targetUserId` in the window still stand (open or upheld). */
export async function standingReporters(client: DatabaseClient, targetUserId: string, rule: AutoHideRule, now: Date): Promise<number> {
  const result = await client.query(
    `SELECT count(DISTINCT "reporterId")::int AS n FROM "Reports"
      WHERE "targetUserId" = $1 AND "reporterId" IS NOT NULL AND "status" IN ('open', 'upheld') AND "createdAt" > $2`,
    [targetUserId, new Date(now.getTime() - rule.windowDays * DAY_MS)],
  );
  return (result.rows[0]?.n as number | undefined) ?? 0;
}

/** Serialises report handling for one member, so two reports filed together cannot both miss the threshold. */
export async function lockMember(client: DatabaseClient, targetUserId: string): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`reports:${targetUserId}`]);
}

/**
 * SEC-35: called in the transaction that files a report. When enough different members have reported the same
 * member, the profile is hidden from other members pending review, and the step is recorded. Returns true when
 * this report hid the profile.
 */
export async function applyReportThreshold(client: DatabaseClient, targetUserId: string, reportId: string, rule: AutoHideRule, now: Date): Promise<boolean> {
  await lockMember(client, targetUserId);
  const reporters = await standingReporters(client, targetUserId, rule, now);
  if (reporters < rule.threshold) return false;
  const hidden = await client.query(
    `UPDATE "Users" SET "hiddenForReportsAt" = $2 WHERE id = $1 AND "hiddenForReportsAt" IS NULL RETURNING id`,
    [targetUserId, now],
  );
  if (hidden.rows.length === 0) return false;
  await client.query(
    `INSERT INTO "ModerationActions"("targetUserId", "action", "actorId", "reportId", "note", "createdAt") VALUES ($1, 'autoHide', NULL, $2, $3, $4)`,
    [targetUserId, reportId, `${reporters} members reported this profile within ${rule.windowDays} days`, now],
  );
  return true;
}
