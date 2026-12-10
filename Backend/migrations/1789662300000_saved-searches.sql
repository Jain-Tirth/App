-- Up Migration

-- A member's saved searches (spec/08: `discovery.savedSearches`). The filters are stored as the
-- validated JSON the search route accepts, so a saved search is just a search that was written down.
CREATE TABLE "SavedSearches" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId"     UUID NOT NULL REFERENCES "Users"(id) ON DELETE CASCADE,
  "name"       VARCHAR(60) NOT NULL CHECK (btrim("name") <> ''),
  "filters"    JSONB NOT NULL CHECK (jsonb_typeof("filters") = 'object' AND "filters" <> '{}'::jsonb),
  "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- When the member last ran it; "new" matches are the ones created after this.
  "lastRunAt"  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "uq_savedSearches_user_name" ON "SavedSearches" ("userId", lower("name"));

-- Who-viewed-me reads by the viewed member, newest first.
CREATE INDEX IF NOT EXISTS "idx_profileViews_viewed_at" ON "ProfileViews" ("viewedId", "viewedAt" DESC);

-- Down Migration

DROP INDEX IF EXISTS "idx_profileViews_viewed_at";
DROP TABLE IF EXISTS "SavedSearches";
