-- Up Migration

-- Phase 3 story 10: email verification and mobile+OTP login (switch-on waits for an SMS provider with a DLT template).
-- "LoginCodes" holds only a keyed hash of each one-time code. "requestKey" is a keyed hash of the mobile or email the
-- code was asked for, so request limits also count unknown numbers without storing them. A row with no "userId" is
-- such an unknown-number request: it can never be redeemed.
CREATE TABLE "LoginCodes" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId" UUID NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "purpose" VARCHAR(16) NOT NULL CHECK ("purpose" IN ('mobile_login', 'email_verify')),
  "requestKey" CHAR(64) NOT NULL,
  "codeHash" CHAR(64) NOT NULL,
  "attempts" SMALLINT NOT NULL DEFAULT 0 CHECK ("attempts" >= 0),
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "usedAt" TIMESTAMPTZ NULL,
  "requestIp" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_login_codes_request" ON "LoginCodes" ("purpose", "requestKey", "createdAt" DESC);
CREATE INDEX "idx_login_codes_ip" ON "LoginCodes" ("purpose", "requestIp", "createdAt" DESC);
CREATE INDEX "idx_login_codes_user" ON "LoginCodes" ("userId");

-- Phase 1 hardening: the registration code is checked against a signed token, so wrong guesses are counted here per
-- token (a hash of it, never the token) and the token stops working after five.
CREATE TABLE "OtpVerifyFailures" (
  "tokenKey" CHAR(64) PRIMARY KEY,
  "failures" SMALLINT NOT NULL DEFAULT 0,
  "lastAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Each registration code sent, so resends can be limited per member (a fresh token would otherwise reset the count).
CREATE TABLE "OtpSendLog" (
  "id" BIGSERIAL PRIMARY KEY,
  "userId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_otp_send_log_user" ON "OtpSendLog" ("userId", "createdAt" DESC);

INSERT INTO "AppSettings" ("key", "value") VALUES ('auth.mobileOtpLogin.enabled', 'false'::jsonb)
  ON CONFLICT ("key") DO NOTHING;

-- Down Migration
DELETE FROM "AppSettings" WHERE "key" = 'auth.mobileOtpLogin.enabled';
DROP TABLE IF EXISTS "OtpSendLog";
DROP TABLE IF EXISTS "OtpVerifyFailures";
DROP TABLE IF EXISTS "LoginCodes";
