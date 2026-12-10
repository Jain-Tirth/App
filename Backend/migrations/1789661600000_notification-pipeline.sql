-- Up Migration

-- Phase 2 story 1: the notification pipeline (spec/06 section 6).
-- Every notification now carries a catalogue code and an idempotency key; email
-- (and later push and SMS) is delivered from a Postgres outbox by a worker.

-- 1. Notifications: catalogue code, idempotency key, in-app visibility.
ALTER TABLE "Notifications"
    ADD COLUMN IF NOT EXISTS "code" VARCHAR(64),
    ADD COLUMN IF NOT EXISTS "idempotencyKey" VARCHAR(200),
    -- false when the member switched the in-app channel off for this code: the
    -- row still anchors the other channels' deliveries and the idempotency key.
    ADD COLUMN IF NOT EXISTS "inApp" BOOLEAN NOT NULL DEFAULT true;

UPDATE "Notifications" SET "code" = CASE "type"
        WHEN 'interestReceived' THEN 'interest.received'
        WHEN 'interestAccepted' THEN 'interest.accepted'
        WHEN 'profileApproved' THEN 'profile.approved'
        WHEN 'newMessage' THEN 'message.new'
        WHEN 'profileViewed' THEN 'profile.viewed'
        WHEN 'profileUpdated' THEN 'profile.updated'
    END
WHERE "code" IS NULL;

UPDATE "Notifications" SET "idempotencyKey" = 'legacy:' || "id"::text
WHERE "idempotencyKey" IS NULL;

ALTER TABLE "Notifications"
    ALTER COLUMN "code" SET NOT NULL,
    ALTER COLUMN "idempotencyKey" SET NOT NULL,
    -- Codes with no legacy enum value are stored with a null type.
    ALTER COLUMN "type" DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_notifications_user_idempotency"
    ON "Notifications" ("userId", "idempotencyKey");

-- 2. Templates: every title, body and email text, keyed by code and locale, so a
-- translation is a data change. Placeholders are {name}; {link} is filled by the
-- delivery worker with the absolute deep link.
CREATE TABLE IF NOT EXISTS "NotificationTemplates" (
    "code" VARCHAR(64) NOT NULL,
    "locale" VARCHAR(2) NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "emailSubject" TEXT NOT NULL,
    "emailText" TEXT NOT NULL,
    PRIMARY KEY ("code", "locale"),
    CONSTRAINT "notification_templates_locale_check" CHECK ("locale" IN ('en', 'hi', 'gu'))
);

INSERT INTO "NotificationTemplates" ("code", "locale", "title", "body", "emailSubject", "emailText") VALUES
('profile.submitted', 'en',
 'Profile submitted for review',
 'Thank you. Our team will review your profile soon.',
 'Your profile was submitted for review',
 'We received your profile and our team will review it soon. Check its status here: {link}'),
('profile.approved', 'en',
 'Your profile is approved',
 'Members can now see your profile. Start exploring your matches.',
 'Your profile is approved',
 'Good news: your profile is approved and members can now see it. Start exploring: {link}'),
('profile.needs_changes', 'en',
 'Changes requested on your profile',
 'Please make the requested changes and submit your profile again.',
 'Changes requested on your profile',
 'Our team asked for a few changes to your profile. See what to change: {link}'),
('profile.rejected', 'en',
 'Your profile was not approved',
 'Open the app to see the reason and what you can do next.',
 'Your profile was not approved',
 'Your profile was not approved. See the reason and your next steps: {link}'),
('interest.received', 'en',
 'You received a new interest',
 'A member has sent you an interest. Open it to respond.',
 'You received a new interest',
 'A member has sent you an interest. Open it to respond: {link}'),
('interest.accepted', 'en',
 'Your interest was accepted',
 'A member accepted your interest.',
 'Your interest was accepted',
 'A member accepted your interest. See it here: {link}'),
('interest.declined', 'en',
 'Your interest was declined',
 'A member declined your interest. Keep exploring other profiles.',
 'Your interest was declined',
 'A member declined your interest. Keep exploring other profiles: {link}'),
('match.mutual', 'en',
 'It is a mutual match',
 'You and another member are both interested. View your match.',
 'You have a mutual match',
 'You and another member are both interested. View your match: {link}'),
('account.deletion_scheduled', 'en',
 'Account deletion scheduled',
 'Your account will be deleted on {purgeDate}. You can cancel before then in Settings.',
 'Your account deletion is scheduled',
 'Your account will be deleted on {purgeDate}. If you did not ask for this, or changed your mind, cancel it in Settings: {link}'),
('profile.updated', 'en',
 'A member updated their profile',
 'Updated: {changed}.',
 'A member updated their profile',
 'A member you have an interest with updated: {changed}. See the profile: {link}')
ON CONFLICT ("code", "locale") DO NOTHING;

-- 3. Preferences: one row per member, code and channel the member has set.
-- No row means the catalogue default (enabled).
CREATE TABLE IF NOT EXISTS "NotificationPreferences" (
    "userId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
    "code" VARCHAR(64) NOT NULL,
    "channel" VARCHAR(10) NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- The leading "userId" column indexes the foreign key.
    PRIMARY KEY ("userId", "code", "channel"),
    CONSTRAINT "notification_preferences_channel_check"
        CHECK ("channel" IN ('in_app', 'email', 'push', 'sms'))
);

-- The phase 1 in-app toggles move into the new model, keeping every choice.
INSERT INTO "NotificationPreferences" ("userId", "code", "channel", "enabled")
SELECT u."id", legacy."code", 'in_app', (u."notificationPrefs" ->> legacy."key")::boolean
FROM "Users" u
CROSS JOIN (VALUES
    ('interestReceived', 'interest.received'),
    ('interestAccepted', 'interest.accepted'),
    ('profileApproved', 'profile.approved'),
    ('newMessage', 'message.new'),
    ('profileViewed', 'profile.viewed')
) AS legacy("key", "code")
WHERE jsonb_typeof(u."notificationPrefs" -> legacy."key") = 'boolean'
ON CONFLICT DO NOTHING;

ALTER TABLE "Users" DROP COLUMN IF EXISTS "notificationPrefs";

-- Quiet hours delay non-critical email; in-app is never delayed.
ALTER TABLE "Users"
    ADD COLUMN IF NOT EXISTS "quietHoursStart" TIME NOT NULL DEFAULT '22:00',
    ADD COLUMN IF NOT EXISTS "quietHoursEnd" TIME NOT NULL DEFAULT '08:00',
    ADD COLUMN IF NOT EXISTS "timeZone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata';

-- 4. Delivery outbox: one row per notification and channel.
CREATE TABLE IF NOT EXISTS "NotificationDeliveries" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "notificationId" UUID NOT NULL REFERENCES "Notifications"("id") ON DELETE CASCADE,
    "channel" VARCHAR(10) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ NOT NULL,
    -- An error code only, never a provider message or an address.
    "lastError" VARCHAR(64),
    "sentAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notification_deliveries_channel_check"
        CHECK ("channel" IN ('in_app', 'email', 'push', 'sms')),
    CONSTRAINT "notification_deliveries_status_check"
        CHECK ("status" IN ('queued', 'sent', 'failed', 'dead')),
    CONSTRAINT "notification_deliveries_attempts_check" CHECK ("attempts" >= 0)
);

-- Also the index for the "notificationId" foreign key.
CREATE UNIQUE INDEX IF NOT EXISTS "uq_notification_deliveries_notification_channel"
    ON "NotificationDeliveries" ("notificationId", "channel");

CREATE INDEX IF NOT EXISTS "idx_notification_deliveries_due"
    ON "NotificationDeliveries" ("nextAttemptAt")
    WHERE "status" IN ('queued', 'failed');

-- Down Migration

DROP TABLE IF EXISTS "NotificationDeliveries";

ALTER TABLE "Users"
    DROP COLUMN IF EXISTS "timeZone",
    DROP COLUMN IF EXISTS "quietHoursEnd",
    DROP COLUMN IF EXISTS "quietHoursStart";

ALTER TABLE "Users"
    ADD COLUMN IF NOT EXISTS "notificationPrefs" JSONB NOT NULL DEFAULT
        '{"interestReceived":true,"interestAccepted":true,"profileApproved":true,"newMessage":true,"profileViewed":true}'::jsonb;

UPDATE "Users" u SET "notificationPrefs" = u."notificationPrefs" || chosen."prefs"
FROM (
    SELECT p."userId", jsonb_object_agg(legacy."key", p."enabled") AS "prefs"
    FROM "NotificationPreferences" p
    JOIN (VALUES
        ('interestReceived', 'interest.received'),
        ('interestAccepted', 'interest.accepted'),
        ('profileApproved', 'profile.approved'),
        ('newMessage', 'message.new'),
        ('profileViewed', 'profile.viewed')
    ) AS legacy("key", "code") ON legacy."code" = p."code"
    WHERE p."channel" = 'in_app'
    GROUP BY p."userId"
) AS chosen
WHERE chosen."userId" = u."id";

DROP TABLE IF EXISTS "NotificationPreferences";
DROP TABLE IF EXISTS "NotificationTemplates";

DROP INDEX IF EXISTS "uq_notifications_user_idempotency";

-- Rows of codes the old enum cannot name cannot survive the NOT NULL type.
DELETE FROM "Notifications" WHERE "type" IS NULL;

ALTER TABLE "Notifications"
    ALTER COLUMN "type" SET NOT NULL,
    DROP COLUMN IF EXISTS "inApp",
    DROP COLUMN IF EXISTS "idempotencyKey",
    DROP COLUMN IF EXISTS "code";
