-- Up Migration

-- Failed password sign-ins, so guessing is slowed down (review finding: no throttle on /auth/login and /admin/login).
-- scope: 'member' | 'admin' | 'adminIp'. key: the lower-cased email (or the client address for adminIp).
-- Rows older than a day are deleted as new ones are written.
CREATE TABLE "LoginFailures" (
  "id" BIGSERIAL PRIMARY KEY,
  "scope" VARCHAR(10) NOT NULL CHECK ("scope" IN ('member', 'admin', 'adminIp')),
  "key" VARCHAR(320) NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_login_failures_lookup" ON "LoginFailures" ("scope", "key", "createdAt" DESC);

-- Down Migration

DROP TABLE IF EXISTS "LoginFailures";
