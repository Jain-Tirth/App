-- Up Migration

-- SEC-35: contact details and payment requests in bios and chat are blocked, counted and audited. Each block is one
-- "contentFlagged" action against the member who wrote it, so the report queue and the moderation history show it.
ALTER TABLE "ModerationActions" DROP CONSTRAINT IF EXISTS "ModerationActions_action_check";
ALTER TABLE "ModerationActions"
  ADD CONSTRAINT "ModerationActions_action_check"
  CHECK ("action" IN ('autoHide', 'unhide', 'reportUpheld', 'reportDismissed', 'contentFlagged'));
CREATE INDEX "idx_moderationActions_flags" ON "ModerationActions" ("targetUserId", "createdAt" DESC) WHERE "action" = 'contentFlagged';

-- Down Migration

DROP INDEX IF EXISTS "idx_moderationActions_flags";
DELETE FROM "ModerationActions" WHERE "action" = 'contentFlagged';
ALTER TABLE "ModerationActions" DROP CONSTRAINT IF EXISTS "ModerationActions_action_check";
ALTER TABLE "ModerationActions"
  ADD CONSTRAINT "ModerationActions_action_check"
  CHECK ("action" IN ('autoHide', 'unhide', 'reportUpheld', 'reportDismissed'));
