-- Up Migration
-- Phase 3 story 4: success stories with both members' consent and admin approval.
CREATE TABLE "SuccessStories" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "submittedBy" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
  "partnerId" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
  -- First names only, e.g. "Riya & Amit": nothing that identifies the profiles.
  "displayNames" VARCHAR(80) NOT NULL,
  "story" TEXT NOT NULL CHECK (char_length("story") BETWEEN 30 AND 2000),
  "weddingMonth" CHAR(7) NULL CHECK ("weddingMonth" IS NULL OR "weddingMonth" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  "city" VARCHAR(80) NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'awaitingPartner'
    CHECK ("status" IN ('awaitingPartner', 'pendingReview', 'published', 'rejected', 'declined', 'withdrawn')),
  "submitterConsentAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "partnerConsentAt" TIMESTAMPTZ NULL,
  "reviewedBy" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "reviewedAt" TIMESTAMPTZ NULL,
  "rejectReason" VARCHAR(300) NULL,
  "publishedAt" TIMESTAMPTZ NULL,
  "withdrawnAt" TIMESTAMPTZ NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ("submittedBy" IS DISTINCT FROM "partnerId" OR "submittedBy" IS NULL),
  -- Published means both consented and an admin approved.
  CHECK ("status" <> 'published' OR ("partnerConsentAt" IS NOT NULL AND "reviewedAt" IS NOT NULL AND "publishedAt" IS NOT NULL))
);
CREATE INDEX "idx_success_stories_status" ON "SuccessStories" ("status", "publishedAt" DESC);
CREATE INDEX "idx_success_stories_submitter" ON "SuccessStories" ("submittedBy");
CREATE INDEX "idx_success_stories_partner" ON "SuccessStories" ("partnerId");
-- One live story per couple.
CREATE UNIQUE INDEX "uq_success_stories_live_couple" ON "SuccessStories"
  (LEAST("submittedBy", "partnerId"), GREATEST("submittedBy", "partnerId"))
  WHERE "status" IN ('awaitingPartner', 'pendingReview', 'published');

-- Phase 3 story 5: a parent-managed account is handed to the member it is about.
CREATE TABLE "OwnershipTransfers" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "newEmail" VARCHAR(255) NOT NULL,
  "newMobile" VARCHAR(20) NOT NULL,
  "codeHash" CHAR(64) NOT NULL,
  "attempts" SMALLINT NOT NULL DEFAULT 0 CHECK ("attempts" >= 0),
  "status" VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'completed', 'cancelled', 'expired', 'locked')),
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "completedAt" TIMESTAMPTZ NULL
);
CREATE UNIQUE INDEX "uq_ownership_transfer_pending" ON "OwnershipTransfers" ("userId") WHERE "status" = 'pending';

-- Down Migration
DROP TABLE IF EXISTS "OwnershipTransfers";
DROP TABLE IF EXISTS "SuccessStories";
