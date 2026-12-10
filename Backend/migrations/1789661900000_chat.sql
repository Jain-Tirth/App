-- Up Migration
-- Phase 2 story 4: chat backend (spec/06 sections 7 and 10). Builds on the phase 0
-- Conversations and Messages tables. Message text is stored AES-256-GCM encrypted
-- ("contentEncrypted"); the legacy plaintext "content" column becomes nullable and unused.

ALTER TABLE "Conversations"
  ADD COLUMN "status" VARCHAR(16) NOT NULL DEFAULT 'active'
    CHECK ("status" IN ('active', 'frozen', 'closed')),
  ADD COLUMN "createdBy" UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  ADD COLUMN "frozenAt" TIMESTAMPTZ NULL,
  ADD COLUMN "closedAt" TIMESTAMPTZ NULL,
  ADD COLUMN "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now();
-- Ordered pair (spec/06 7.2). NOT VALID keeps any legacy row; every new row is checked.
ALTER TABLE "Conversations" ADD CONSTRAINT "conversations_ordered_pair" CHECK ("user1Id" < "user2Id") NOT VALID;
CREATE INDEX IF NOT EXISTS idx_conversations_user1_last ON "Conversations"("user1Id", "lastMessageAt" DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_conversations_user2_last ON "Conversations"("user2Id", "lastMessageAt" DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_conversations_created_by ON "Conversations"("createdBy", "createdAt");

ALTER TABLE "Messages"
  ALTER COLUMN "content" DROP NOT NULL,
  ADD COLUMN "type" VARCHAR(16) NOT NULL DEFAULT 'text' CHECK ("type" IN ('text', 'image', 'system')),
  ADD COLUMN "contentEncrypted" TEXT NULL,
  ADD COLUMN "clientMessageId" UUID NULL,
  ADD COLUMN "containsContact" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX uq_messages_sender_client_id ON "Messages"("senderId", "clientMessageId") WHERE "clientMessageId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON "Messages"("conversationId", "createdAt", "id");
CREATE INDEX IF NOT EXISTS idx_messages_sender_created ON "Messages"("senderId", "createdAt");
CREATE INDEX IF NOT EXISTS idx_messages_unread ON "Messages"("conversationId", "senderId") WHERE "readAt" IS NULL;

-- Blocks (spec/06 10.1): mutual exclusion; history kept, an unblock sets removedAt.
CREATE TABLE "MemberBlocks" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "blockerId"  UUID NOT NULL REFERENCES "Users"(id) ON DELETE CASCADE,
  "blockedId"  UUID NOT NULL REFERENCES "Users"(id) ON DELETE CASCADE,
  "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  "removedAt"  TIMESTAMPTZ NULL,
  CHECK ("blockerId" <> "blockedId")
);
CREATE UNIQUE INDEX uq_member_blocks_active ON "MemberBlocks"("blockerId", "blockedId") WHERE "removedAt" IS NULL;
CREATE INDEX idx_member_blocks_blocked ON "MemberBlocks"("blockedId") WHERE "removedAt" IS NULL;

-- Reports (spec/06 10.2). Chat reports freeze the conversation and snapshot the
-- reported messages (decrypted text) into evidence, kept even if the sender deletes them.
CREATE TABLE "Reports" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "reporterId"      UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "targetUserId"    UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "conversationId"  UUID NULL REFERENCES "Conversations"(id) ON DELETE SET NULL,
  "reasonCode"      VARCHAR(32) NOT NULL CHECK ("reasonCode" IN ('fakeProfile', 'harassment', 'inappropriatePhoto', 'spam', 'underage', 'scam', 'other')),
  "priority"        VARCHAR(16) NOT NULL CHECK ("priority" IN ('critical', 'high', 'medium')),
  "details"         VARCHAR(1000) NULL,
  "evidence"        JSONB NOT NULL DEFAULT '{}'::jsonb,
  "status"          VARCHAR(16) NOT NULL DEFAULT 'open' CHECK ("status" IN ('open', 'upheld', 'dismissed')),
  "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
  "resolvedAt"      TIMESTAMPTZ NULL,
  "resolvedBy"      UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "resolutionNote"  VARCHAR(1000) NULL
);
CREATE INDEX idx_reports_open ON "Reports"("status", "priority", "createdAt");
CREATE INDEX idx_reports_reporter ON "Reports"("reporterId");
CREATE INDEX idx_reports_target ON "Reports"("targetUserId");
CREATE INDEX idx_reports_conversation ON "Reports"("conversationId");
CREATE INDEX idx_reports_resolved_by ON "Reports"("resolvedBy");

-- message.new: generic text only; chat content never leaves in a notification (spec/06 7.5).
INSERT INTO "NotificationTemplates"("code", "locale", "title", "body", "emailSubject", "emailText") VALUES
  ('message.new', 'en', 'New message', 'You have a new message from a match.',
   'You have a new message', 'You have a new message from a match. Read it here: {link}')
ON CONFLICT ("code", "locale") DO NOTHING;

-- Down Migration
DELETE FROM "NotificationTemplates" WHERE "code" = 'message.new';
DROP TABLE IF EXISTS "Reports";
DROP TABLE IF EXISTS "MemberBlocks";
DROP INDEX IF EXISTS idx_messages_unread;
DROP INDEX IF EXISTS idx_messages_sender_created;
DROP INDEX IF EXISTS idx_messages_conversation_created;
DROP INDEX IF EXISTS uq_messages_sender_client_id;
UPDATE "Messages" SET "content" = '' WHERE "content" IS NULL;
ALTER TABLE "Messages"
  DROP COLUMN IF EXISTS "containsContact",
  DROP COLUMN IF EXISTS "clientMessageId",
  DROP COLUMN IF EXISTS "contentEncrypted",
  DROP COLUMN IF EXISTS "type",
  ALTER COLUMN "content" SET NOT NULL;
DROP INDEX IF EXISTS idx_conversations_created_by;
DROP INDEX IF EXISTS idx_conversations_user2_last;
DROP INDEX IF EXISTS idx_conversations_user1_last;
ALTER TABLE "Conversations" DROP CONSTRAINT IF EXISTS "conversations_ordered_pair";
ALTER TABLE "Conversations"
  DROP COLUMN IF EXISTS "updatedAt",
  DROP COLUMN IF EXISTS "closedAt",
  DROP COLUMN IF EXISTS "frozenAt",
  DROP COLUMN IF EXISTS "createdBy",
  DROP COLUMN IF EXISTS "status";
