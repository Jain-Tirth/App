-- Up Migration

-- Phase 3 story 8: Elite / assisted service. A relationship manager (an admin) looks after enrolled members, proposes
-- curated introductions that both members must accept, and schedules meetings with private notes. Members only see
-- any of it while "elite.enabled" is on; switch-on waits for pricing and RM staffing (H6).
CREATE TABLE "EliteClients" (
  "userId" UUID PRIMARY KEY REFERENCES "Users"("id") ON DELETE CASCADE,
  "rmId" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "status" VARCHAR(8) NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'paused', 'ended')),
  "startedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "endedAt" TIMESTAMPTZ NULL,
  "createdBy" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "elite_clients_ended_check" CHECK (("status" = 'ended') = ("endedAt" IS NOT NULL))
);
CREATE INDEX "idx_elite_clients_rm" ON "EliteClients" ("rmId", "status");

-- The client accepts first, then the candidate; only then are they connected (an accepted interest).
CREATE TABLE "EliteIntroductions" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clientId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "candidateId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "rmId" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "note" VARCHAR(500) NOT NULL CHECK (char_length(btrim("note")) >= 10),
  "status" VARCHAR(18) NOT NULL DEFAULT 'awaitingClient'
    CHECK ("status" IN ('awaitingClient', 'awaitingCandidate', 'introduced', 'declined', 'withdrawn')),
  "declinedBy" VARCHAR(10) NULL CHECK ("declinedBy" IN ('client', 'candidate')),
  "clientRespondedAt" TIMESTAMPTZ NULL,
  "candidateRespondedAt" TIMESTAMPTZ NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "elite_intro_not_self" CHECK ("clientId" <> "candidateId"),
  CONSTRAINT "elite_intro_declined_by" CHECK (("status" = 'declined') = ("declinedBy" IS NOT NULL))
);
CREATE UNIQUE INDEX "uq_elite_intro_open_pair" ON "EliteIntroductions" ("clientId", "candidateId")
  WHERE "status" IN ('awaitingClient', 'awaitingCandidate', 'introduced');
CREATE INDEX "idx_elite_intro_candidate" ON "EliteIntroductions" ("candidateId", "status");

CREATE TABLE "EliteMeetings" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clientId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "rmId" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "scheduledAt" TIMESTAMPTZ NOT NULL,
  "durationMinutes" SMALLINT NOT NULL DEFAULT 30 CHECK ("durationMinutes" BETWEEN 15 AND 180),
  "mode" VARCHAR(10) NOT NULL CHECK ("mode" IN ('phone', 'video', 'in_person')),
  "agenda" VARCHAR(300) NOT NULL DEFAULT '',
  -- The RM's private notes: never shown to the member.
  "notes" TEXT NOT NULL DEFAULT '' CHECK (char_length("notes") <= 4000),
  "status" VARCHAR(10) NOT NULL DEFAULT 'scheduled' CHECK ("status" IN ('scheduled', 'done', 'cancelled')),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_elite_meetings_client" ON "EliteMeetings" ("clientId", "scheduledAt");

INSERT INTO "AppSettings" ("key", "value") VALUES ('elite.enabled', 'false'::jsonb) ON CONFLICT ("key") DO NOTHING;

-- Down Migration
DELETE FROM "AppSettings" WHERE "key" = 'elite.enabled';
DROP TABLE IF EXISTS "EliteMeetings";
DROP TABLE IF EXISTS "EliteIntroductions";
DROP TABLE IF EXISTS "EliteClients";
