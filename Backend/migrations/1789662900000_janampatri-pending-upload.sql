-- Up Migration
-- Phase 3 story 1: a janampatri upload in flight. The presigned PUT goes to "janampatriPendingKey";
-- /complete checks the stored bytes and only then moves it to "janampatriKey". Keeping the pending key
-- on the row means an abandoned upload is found and removed by the next request, the delete, or the purge.
ALTER TABLE "ProfileHoroscope"
  ADD COLUMN "janampatriPendingKey" TEXT,
  ADD COLUMN "janampatriPendingContentType" VARCHAR(40),
  ADD COLUMN "janampatriPendingSizeBytes" INTEGER,
  ADD CONSTRAINT "chk_horoscope_janampatri_pending"
    CHECK (("janampatriPendingKey" IS NULL) = ("janampatriPendingContentType" IS NULL)
       AND ("janampatriPendingKey" IS NULL) = ("janampatriPendingSizeBytes" IS NULL)),
  ADD CONSTRAINT "chk_horoscope_janampatri_pending_size"
    CHECK ("janampatriPendingSizeBytes" IS NULL OR "janampatriPendingSizeBytes" BETWEEN 1 AND 10485760);

-- Down Migration
ALTER TABLE "ProfileHoroscope"
  DROP CONSTRAINT IF EXISTS "chk_horoscope_janampatri_pending_size",
  DROP CONSTRAINT IF EXISTS "chk_horoscope_janampatri_pending",
  DROP COLUMN IF EXISTS "janampatriPendingSizeBytes",
  DROP COLUMN IF EXISTS "janampatriPendingContentType",
  DROP COLUMN IF EXISTS "janampatriPendingKey";
