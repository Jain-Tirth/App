-- Up Migration
-- Phase 3 story 1: Guna Milan on member-entered rashi/nakshatra.
-- The pada places the Moon in the first or second half of Dhanu and Makara (Vashya koota).
ALTER TABLE "ProfileHoroscope"
  ADD COLUMN "nakshatraPada" SMALLINT,
  ADD CONSTRAINT "chk_horoscope_pada" CHECK ("nakshatraPada" IS NULL OR "nakshatraPada" BETWEEN 1 AND 4),
  ADD CONSTRAINT "chk_horoscope_pada_needs_star" CHECK ("nakshatraPada" IS NULL OR "nakshatra" IS NOT NULL);

-- Results cached by the ordered pair of chart fingerprints plus engine version (spec/07 section 4.4).
-- The key already changes when either chart changes; rows older than 30 days are ignored and replaced.
CREATE TABLE "GunaMilanCache" (
  "cacheKey" CHAR(64) PRIMARY KEY,
  "engineVersion" VARCHAR(60) NOT NULL,
  "result" JSONB NOT NULL,
  "computedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_guna_milan_cache_computed" ON "GunaMilanCache" ("computedAt");

-- Off until the pandit signs the tables (see src/horoscope/guna-milan.tables.ts).
INSERT INTO "AppSettings" ("key", "value") VALUES ('horoscope.gunaMilan.enabled', 'false'::jsonb)
ON CONFLICT ("key") DO NOTHING;

-- Down Migration
DELETE FROM "AppSettings" WHERE "key" = 'horoscope.gunaMilan.enabled';
DROP TABLE IF EXISTS "GunaMilanCache";
ALTER TABLE "ProfileHoroscope"
  DROP CONSTRAINT IF EXISTS "chk_horoscope_pada_needs_star",
  DROP CONSTRAINT IF EXISTS "chk_horoscope_pada",
  DROP COLUMN IF EXISTS "nakshatraPada";
