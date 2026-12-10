-- Up Migration
-- Phase 4 story 3: a member signed in on the phone app and on the website at the same time. "UserSessions" holds one
-- refresh token per member (the website), so the native app gets its own row; neither signs the other out.
-- A refresh token says which client it belongs to (claim "client"), so a website token can never refresh a native session.

CREATE TABLE "NativeSessions" (
  "userId"                UUID PRIMARY KEY REFERENCES "Users"(id) ON DELETE CASCADE,
  "refreshTokenHash"      TEXT,
  "refreshTokenExpiresAt" TIMESTAMPTZ,
  "updatedAt"             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE IF EXISTS "NativeSessions";
