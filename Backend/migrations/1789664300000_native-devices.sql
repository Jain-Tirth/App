-- Up Migration
-- Phase 4 story 3: devices running the native app. One row per installed app instance (deviceId is generated
-- by the app and stays on the phone). pushToken is the FCM (android) or APNs (ios) token; it is optional because
-- a member may refuse notifications. The delivery channel itself is added once the FCM/APNs credentials exist.

CREATE TABLE "NativeDevices" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId"      UUID NOT NULL REFERENCES "Users"(id) ON DELETE CASCADE,
  "deviceId"    VARCHAR(128) NOT NULL UNIQUE,
  "platform"    VARCHAR(8) NOT NULL CHECK ("platform" IN ('ios','android')),
  "pushToken"   VARCHAR(4096) NULL,
  "appVersion"  VARCHAR(32) NULL,
  "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT now(),
  "lastSeenAt"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  "revokedAt"   TIMESTAMPTZ NULL
);
CREATE INDEX idx_native_devices_user_active ON "NativeDevices"("userId") WHERE "revokedAt" IS NULL;

-- Down Migration
DROP TABLE IF EXISTS "NativeDevices";
