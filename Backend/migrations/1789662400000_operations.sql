-- Up Migration

-- Feature flags: named on/off switches the apps read from GET /app/config.
CREATE TABLE "FeatureFlags" (
  "key"          VARCHAR(64) PRIMARY KEY CHECK ("key" ~ '^[a-z][a-z0-9._-]{1,63}$'),
  "description"  VARCHAR(200) NOT NULL DEFAULT '',
  "enabled"      BOOLEAN NOT NULL DEFAULT false,
  "updatedAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedBy"    UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL
);
CREATE INDEX "idx_featureFlags_updatedBy" ON "FeatureFlags"("updatedBy");

-- Maintenance mode and the minimum client versions live in AppSettings.
INSERT INTO "AppSettings"("key", "value") VALUES
  ('ops.maintenance', '{"enabled": false, "message": "", "until": null}'::jsonb),
  ('ops.minVersion',  '{"web": "0.0.0", "android": "0.0.0", "ios": "0.0.0"}'::jsonb)
ON CONFLICT ("key") DO NOTHING;

-- Support tickets: one thread per problem, members and the support team write to it.
CREATE TABLE "SupportTickets" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId"      UUID NOT NULL REFERENCES "Users"(id) ON DELETE CASCADE,
  "category"    VARCHAR(24) NOT NULL CHECK ("category" IN ('account', 'payment', 'profile', 'safety', 'technical', 'other')),
  "subject"     VARCHAR(120) NOT NULL CHECK (btrim("subject") <> ''),
  "status"      VARCHAR(12) NOT NULL DEFAULT 'open' CHECK ("status" IN ('open', 'pending', 'resolved', 'closed')),
  -- Set when the member had `support.priority` at the time they wrote in.
  "priority"    BOOLEAN NOT NULL DEFAULT false,
  "assignedTo"  UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_supportTickets_user" ON "SupportTickets"("userId", "createdAt" DESC);
CREATE INDEX "idx_supportTickets_queue" ON "SupportTickets"("status", "priority" DESC, "updatedAt");
CREATE INDEX "idx_supportTickets_assigned" ON "SupportTickets"("assignedTo");

CREATE TABLE "SupportMessages" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "ticketId"    UUID NOT NULL REFERENCES "SupportTickets"(id) ON DELETE CASCADE,
  "authorKind"  VARCHAR(8) NOT NULL CHECK ("authorKind" IN ('member', 'admin')),
  "authorId"    UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "body"        VARCHAR(4000) NOT NULL CHECK (btrim("body") <> ''),
  "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_supportMessages_ticket" ON "SupportMessages"("ticketId", "createdAt");
CREATE INDEX "idx_supportMessages_author" ON "SupportMessages"("authorId");

-- Taxonomy: the values behind the pick-lists (religion, community, education, ...), editable without a deploy.
CREATE TABLE "TaxonomyValues" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "kind"       VARCHAR(16) NOT NULL CHECK ("kind" IN ('religion', 'community', 'education', 'occupation', 'language')),
  "value"      VARCHAR(100) NOT NULL CHECK (btrim("value") <> ''),
  "labels"     JSONB NOT NULL DEFAULT '{}'::jsonb,
  "isActive"   BOOLEAN NOT NULL DEFAULT true,
  "sortOrder"  INTEGER NOT NULL DEFAULT 0,
  "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "uq_taxonomy_kind_value" ON "TaxonomyValues"("kind", lower("value"));

-- Broadcasts: an announcement from the team to a segment of members.
CREATE TABLE "Broadcasts" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "adminId"         UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "title"           VARCHAR(100) NOT NULL CHECK (btrim("title") <> ''),
  "message"         VARCHAR(1000) NOT NULL CHECK (btrim("message") <> ''),
  "segment"         VARCHAR(8) NOT NULL CHECK ("segment" IN ('all', 'prime', 'free')),
  "status"          VARCHAR(8) NOT NULL DEFAULT 'queued' CHECK ("status" IN ('queued', 'sending', 'sent', 'failed')),
  "recipientCount"  INTEGER NOT NULL DEFAULT 0,
  "sentCount"       INTEGER NOT NULL DEFAULT 0,
  "failedCount"     INTEGER NOT NULL DEFAULT 0,
  "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
  "finishedAt"      TIMESTAMPTZ NULL
);
CREATE INDEX "idx_broadcasts_admin" ON "Broadcasts"("adminId");
CREATE INDEX "idx_broadcasts_status" ON "Broadcasts"("status", "createdAt");

-- Templates for the two new notification codes.
INSERT INTO "NotificationTemplates"("code", "locale", "title", "body", "emailSubject", "emailText") VALUES
  ('system.broadcast', 'en', '{title}', '{message}', '{title}', '{message}'),
  ('support.reply', 'en',
   'We replied to your support request',
   'Our team replied to "{subject}".',
   'We replied to your support request',
   'Our team replied to "{subject}". Read the reply and answer here: {link}')
ON CONFLICT ("code", "locale") DO NOTHING;

-- Down Migration

DELETE FROM "NotificationTemplates" WHERE "code" IN ('system.broadcast', 'support.reply');
DROP TABLE IF EXISTS "Broadcasts";
DROP TABLE IF EXISTS "TaxonomyValues";
DROP TABLE IF EXISTS "SupportMessages";
DROP TABLE IF EXISTS "SupportTickets";
DELETE FROM "AppSettings" WHERE "key" IN ('ops.maintenance', 'ops.minVersion');
DROP TABLE IF EXISTS "FeatureFlags";
