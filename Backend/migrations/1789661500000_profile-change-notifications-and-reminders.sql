-- Up Migration

-- Members who have an interest (pending or accepted) with someone are told when
-- that person changes a key profile field (date of birth, marital status,
-- location, education and similar). Only the field names are stored, never the
-- old or new values.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'profileUpdated';

-- Per-notification read time; "isRead" stays for the existing unread index.
ALTER TABLE "Notifications" ADD COLUMN IF NOT EXISTS "readAt" TIMESTAMPTZ;

-- Incomplete-profile reminder emails: how many were sent and when the last one
-- went out, so the scheduled job never repeats itself too often.
ALTER TABLE "Users"
    ADD COLUMN IF NOT EXISTS "profileReminderCount" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "profileReminderSentAt" TIMESTAMPTZ;

ALTER TABLE "Users"
    ADD CONSTRAINT "users_profile_reminder_count_check" CHECK ("profileReminderCount" >= 0);

-- Down Migration

ALTER TABLE "Users" DROP CONSTRAINT IF EXISTS "users_profile_reminder_count_check";
ALTER TABLE "Users"
    DROP COLUMN IF EXISTS "profileReminderSentAt",
    DROP COLUMN IF EXISTS "profileReminderCount";

ALTER TABLE "Notifications" DROP COLUMN IF EXISTS "readAt";

-- Postgres cannot drop an enum value; the rows that use it are removed instead.
DELETE FROM "Notifications" WHERE "type" = 'profileUpdated';
