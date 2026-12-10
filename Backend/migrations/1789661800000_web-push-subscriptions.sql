-- Up Migration
-- Phase 2 story 3: Web Push subscriptions, one row per browser endpoint (spec/06 section 6.1).
-- Push and SMS deliveries reuse the NotificationDeliveries outbox; SMS is queued only for
-- critical events, either directly (no push subscription) or as the fallback when push dies.

CREATE TABLE "PushSubscriptions" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId"         UUID NOT NULL REFERENCES "Users"(id) ON DELETE CASCADE,
  "endpoint"       VARCHAR(1024) NOT NULL UNIQUE,
  "p256dh"         VARCHAR(128) NOT NULL,
  "auth"           VARCHAR(64) NOT NULL,
  "userAgent"      VARCHAR(255) NULL,
  "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  "lastSuccessAt"  TIMESTAMPTZ NULL,
  "revokedAt"      TIMESTAMPTZ NULL
);
CREATE INDEX idx_push_subscriptions_user_active ON "PushSubscriptions"("userId") WHERE "revokedAt" IS NULL;

-- Down Migration
DROP TABLE IF EXISTS "PushSubscriptions";
