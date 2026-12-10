-- Up Migration

-- Lookups and purges by the hidden member ("who hid me", account deletion) scan HiddenProfiles by "hiddenId";
-- only "userId" was indexed (the unique constraint leads with "userId").
CREATE INDEX IF NOT EXISTS "idx_hiddenProfiles_hiddenId" ON "HiddenProfiles"("hiddenId");

-- Down Migration

DROP INDEX IF EXISTS "idx_hiddenProfiles_hiddenId";
