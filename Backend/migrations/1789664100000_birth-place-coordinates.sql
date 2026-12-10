-- Up Migration

-- Computed charts (phase 3 story 2) need the birth place as coordinates and an IANA time zone,
-- not only a city name. All three are optional and private to the member (never shown to others).
ALTER TABLE "ProfileHoroscope"
  ADD COLUMN "birthLatitude" NUMERIC(8, 5) CHECK ("birthLatitude" BETWEEN -90 AND 90),
  ADD COLUMN "birthLongitude" NUMERIC(9, 5) CHECK ("birthLongitude" BETWEEN -180 AND 180),
  ADD COLUMN "birthTimezone" VARCHAR(64),
  -- A place is either complete (both coordinates) or absent.
  ADD CONSTRAINT "profile_horoscope_birth_coordinates_pair"
    CHECK (("birthLatitude" IS NULL) = ("birthLongitude" IS NULL));

-- Down Migration

ALTER TABLE "ProfileHoroscope"
  DROP CONSTRAINT IF EXISTS "profile_horoscope_birth_coordinates_pair",
  DROP COLUMN IF EXISTS "birthTimezone",
  DROP COLUMN IF EXISTS "birthLongitude",
  DROP COLUMN IF EXISTS "birthLatitude";
