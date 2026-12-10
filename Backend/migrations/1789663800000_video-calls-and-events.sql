-- Up Migration

-- Phase 3 stories 6 and 7: video calls between mutual matches and moderated live events. Nothing is recorded; only call
-- metadata (who, when, how long) is kept for safety. Both features are off until their switches are turned on and an
-- Agora account is configured (H3).
CREATE TABLE "VideoCalls" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "conversationId" UUID NOT NULL REFERENCES "Conversations"("id") ON DELETE CASCADE,
  "callerId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "calleeId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "mode" VARCHAR(5) NOT NULL DEFAULT 'video' CHECK ("mode" IN ('video', 'audio')),
  "status" VARCHAR(10) NOT NULL DEFAULT 'ringing' CHECK ("status" IN ('ringing', 'active', 'declined', 'missed', 'cancelled', 'ended')),
  "channel" VARCHAR(64) NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "answeredAt" TIMESTAMPTZ NULL,
  "endedAt" TIMESTAMPTZ NULL,
  "endedBy" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "endReason" VARCHAR(16) NULL CHECK ("endReason" IN ('hangup', 'declined', 'missed', 'cancelled', 'reported', 'blocked')),
  CONSTRAINT "video_calls_not_self" CHECK ("callerId" <> "calleeId")
);
-- One live call (ringing or active) per conversation.
CREATE UNIQUE INDEX "uq_video_calls_live" ON "VideoCalls" ("conversationId") WHERE "status" IN ('ringing', 'active');
CREATE INDEX "idx_video_calls_callee" ON "VideoCalls" ("calleeId", "status");
CREATE INDEX "idx_video_calls_caller" ON "VideoCalls" ("callerId", "createdAt" DESC);

CREATE TABLE "LiveEvents" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "title" VARCHAR(120) NOT NULL CHECK (char_length(btrim("title")) >= 3),
  "description" VARCHAR(1000) NOT NULL DEFAULT '',
  "startsAt" TIMESTAMPTZ NOT NULL,
  "durationMinutes" SMALLINT NOT NULL DEFAULT 60 CHECK ("durationMinutes" BETWEEN 15 AND 240),
  "capacity" SMALLINT NOT NULL DEFAULT 20 CHECK ("capacity" BETWEEN 2 AND 20),
  "hostId" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "status" VARCHAR(10) NOT NULL DEFAULT 'scheduled' CHECK ("status" IN ('scheduled', 'cancelled', 'ended')),
  "channel" VARCHAR(64) NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_live_events_starts" ON "LiveEvents" ("status", "startsAt");

CREATE TABLE "LiveEventRegistrations" (
  "eventId" UUID NOT NULL REFERENCES "LiveEvents"("id") ON DELETE CASCADE,
  "userId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "status" VARCHAR(10) NOT NULL DEFAULT 'registered' CHECK ("status" IN ('registered', 'withdrawn', 'removed')),
  -- A muted participant is only ever given a listen-only token.
  "muted" BOOLEAN NOT NULL DEFAULT false,
  "removedBy" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY ("eventId", "userId")
);
CREATE INDEX "idx_live_event_regs_user" ON "LiveEventRegistrations" ("userId", "status");

INSERT INTO "AppSettings" ("key", "value") VALUES ('video.calls.enabled', 'false'::jsonb), ('events.enabled', 'false'::jsonb)
  ON CONFLICT ("key") DO NOTHING;

-- Down Migration
DELETE FROM "AppSettings" WHERE "key" IN ('video.calls.enabled', 'events.enabled');
DROP TABLE IF EXISTS "LiveEventRegistrations";
DROP TABLE IF EXISTS "LiveEvents";
DROP TABLE IF EXISTS "VideoCalls";
