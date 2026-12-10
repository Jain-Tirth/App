-- Up Migration

-- The member's stored biodata choices (spec/07 5.4: the template choice is stored).
CREATE TABLE "BiodataPreferences" (
  "userId"          UUID PRIMARY KEY REFERENCES "Users"(id) ON DELETE CASCADE,
  "template"        VARCHAR(16) NOT NULL DEFAULT 'classic' CHECK ("template" IN ('classic', 'modern', 'minimal')),
  "language"        VARCHAR(2) NOT NULL DEFAULT 'en' CHECK ("language" IN ('en', 'hi', 'gu')),
  -- Contact details stay out of the PDF unless the member turns this on.
  "includeContact"  BOOLEAN NOT NULL DEFAULT false,
  "updatedAt"       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per generation: the audit trail and the source of volume, failure rate and latency figures.
CREATE TABLE "BiodataGenerations" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId"          UUID NOT NULL REFERENCES "Users"(id) ON DELETE CASCADE,
  "channel"         VARCHAR(10) NOT NULL CHECK ("channel" IN ('download', 'share')),
  "template"        VARCHAR(16) NOT NULL,
  "language"        VARCHAR(2) NOT NULL,
  "includeContact"  BOOLEAN NOT NULL,
  "status"          VARCHAR(8) NOT NULL CHECK ("status" IN ('ok', 'failed')),
  "durationMs"      INTEGER NOT NULL CHECK ("durationMs" >= 0),
  "bytes"           INTEGER NULL,
  "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_biodata_generations_user ON "BiodataGenerations"("userId", "createdAt" DESC);
CREATE INDEX idx_biodata_generations_created ON "BiodataGenerations"("createdAt");

-- Down Migration

DROP TABLE IF EXISTS "BiodataGenerations";
DROP TABLE IF EXISTS "BiodataPreferences";
