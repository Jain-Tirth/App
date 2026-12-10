-- Up Migration

-- SEC-17: an admin signing in from a device (or, behind a trusted proxy, a country) not seen before must also enter a
-- code emailed to them. Off until "admin.newDeviceStepUp.enabled" is turned on; devices are remembered either way so
-- switching it on only challenges genuinely new devices. Device ids and codes are stored only as keyed hashes.
CREATE TABLE "AdminTrustedDevices" (
  "adminId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "deviceHash" CHAR(64) NOT NULL,
  "userAgent" VARCHAR(300) NOT NULL DEFAULT '',
  "country" VARCHAR(2) NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "lastSeenAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY ("adminId", "deviceHash")
);

CREATE TABLE "AdminLoginChallenges" (
  "id" UUID PRIMARY KEY,
  "adminId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "deviceHash" CHAR(64) NOT NULL,
  "codeHash" CHAR(64) NOT NULL,
  "country" VARCHAR(2) NULL,
  "attempts" SMALLINT NOT NULL DEFAULT 0,
  "status" VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'passed', 'locked', 'expired')),
  "reason" VARCHAR(16) NOT NULL CHECK ("reason" IN ('newDevice', 'newCountry')),
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_admin_login_challenges_admin" ON "AdminLoginChallenges" ("adminId", "createdAt" DESC);

INSERT INTO "AppSettings" ("key", "value") VALUES ('admin.newDeviceStepUp.enabled', 'false'::jsonb) ON CONFLICT ("key") DO NOTHING;

-- Down Migration
DELETE FROM "AppSettings" WHERE "key" = 'admin.newDeviceStepUp.enabled';
DROP TABLE IF EXISTS "AdminLoginChallenges";
DROP TABLE IF EXISTS "AdminTrustedDevices";
