-- Up Migration

-- SEC-35: repeated reports hide a profile from other members until a moderator looks at it.
-- The member keeps their account; only other members stop seeing them (discovery, interests, biodata links).
ALTER TABLE "Users" ADD COLUMN "hiddenForReportsAt" TIMESTAMPTZ NULL;
CREATE INDEX "idx_users_hidden_for_reports" ON "Users"("hiddenForReportsAt") WHERE "hiddenForReportsAt" IS NOT NULL;

-- Counting distinct reporters against one member in a window.
CREATE INDEX "idx_reports_target_created" ON "Reports"("targetUserId", "createdAt" DESC);

-- Every enforcement step, automatic or by a moderator (actorId NULL = the system). Admin steps are also in AdminAuditLog.
CREATE TABLE "ModerationActions" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "targetUserId"  UUID NOT NULL REFERENCES "Users"(id) ON DELETE CASCADE,
  "action"        VARCHAR(24) NOT NULL CHECK ("action" IN ('autoHide', 'unhide', 'reportUpheld', 'reportDismissed')),
  "actorId"       UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "reportId"      UUID NULL REFERENCES "Reports"(id) ON DELETE SET NULL,
  "note"          VARCHAR(1000) NULL,
  "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_moderationActions_target" ON "ModerationActions"("targetUserId", "createdAt" DESC);
CREATE INDEX "idx_moderationActions_actor" ON "ModerationActions"("actorId");
CREATE INDEX "idx_moderationActions_report" ON "ModerationActions"("reportId");

-- Down Migration

DROP TABLE IF EXISTS "ModerationActions";
DROP INDEX IF EXISTS "idx_reports_target_created";
DROP INDEX IF EXISTS "idx_users_hidden_for_reports";
ALTER TABLE "Users" DROP COLUMN IF EXISTS "hiddenForReportsAt";
