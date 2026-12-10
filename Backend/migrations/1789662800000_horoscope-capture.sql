-- Up Migration

-- Phase 3 story 1: the horoscope fields of spec/03 section 11 that phase 1 never captured.
-- Rashi and nakshatra are stable codes (labels are translated in the clients and the biodata),
-- so matching can rely on them. The older free-text "raasi" and "star" columns stay for the
-- biodata until members re-enter their details; nothing writes them any more.
ALTER TABLE "ProfileHoroscope"
  ADD COLUMN "birthState" VARCHAR(100),
  ADD COLUMN "birthCity" VARCHAR(100),
  ADD COLUMN "birthTimeAccuracy" VARCHAR(12)
    CHECK ("birthTimeAccuracy" IN ('exact', 'approximate', 'unknown')),
  ADD COLUMN "rashi" VARCHAR(12)
    CHECK ("rashi" IN ('mesha', 'vrishabha', 'mithuna', 'karka', 'simha', 'kanya',
                       'tula', 'vrishchika', 'dhanu', 'makara', 'kumbha', 'meena')),
  ADD COLUMN "nakshatra" VARCHAR(20)
    CHECK ("nakshatra" IN ('ashwini', 'bharani', 'krittika', 'rohini', 'mrigashira', 'ardra',
                           'punarvasu', 'pushya', 'ashlesha', 'magha', 'purvaPhalguni',
                           'uttaraPhalguni', 'hasta', 'chitra', 'swati', 'vishakha', 'anuradha',
                           'jyeshtha', 'mula', 'purvaAshadha', 'uttaraAshadha', 'shravana',
                           'dhanishta', 'shatabhisha', 'purvaBhadrapada', 'uttaraBhadrapada', 'revati')),
  ADD COLUMN "chartStyle" VARCHAR(12) NOT NULL DEFAULT 'northIndian'
    CHECK ("chartStyle" IN ('northIndian', 'southIndian')),
  ADD COLUMN "matchMust" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "visibility" VARCHAR(10) NOT NULL DEFAULT 'premium'
    CHECK ("visibility" IN ('premium', 'public')),
  ADD COLUMN "source" VARCHAR(10)
    CHECK ("source" IN ('manual', 'uploaded', 'computed')),
  ADD COLUMN "janampatriKey" TEXT,
  ADD COLUMN "janampatriContentType" VARCHAR(40),
  ADD COLUMN "janampatriUploadedAt" TIMESTAMPTZ,
  -- An unknown birth time never carries a time.
  ADD CONSTRAINT "chk_horoscope_unknown_time"
    CHECK ("birthTimeAccuracy" IS DISTINCT FROM 'unknown' OR "birthTime" IS NULL),
  ADD CONSTRAINT "chk_horoscope_janampatri"
    CHECK (("janampatriKey" IS NULL) = ("janampatriContentType" IS NULL));

-- Down Migration
ALTER TABLE "ProfileHoroscope"
  DROP CONSTRAINT IF EXISTS "chk_horoscope_janampatri",
  DROP CONSTRAINT IF EXISTS "chk_horoscope_unknown_time",
  DROP COLUMN IF EXISTS "janampatriUploadedAt",
  DROP COLUMN IF EXISTS "janampatriContentType",
  DROP COLUMN IF EXISTS "janampatriKey",
  DROP COLUMN IF EXISTS "source",
  DROP COLUMN IF EXISTS "visibility",
  DROP COLUMN IF EXISTS "matchMust",
  DROP COLUMN IF EXISTS "chartStyle",
  DROP COLUMN IF EXISTS "nakshatra",
  DROP COLUMN IF EXISTS "rashi",
  DROP COLUMN IF EXISTS "birthTimeAccuracy",
  DROP COLUMN IF EXISTS "birthCity",
  DROP COLUMN IF EXISTS "birthState";
