-- Up Migration

-- Story 11: forgot password for members and admins.
-- "PasswordResetCodes" holds only a keyed hash of each one-time code. It
-- cascades with the "Users" row, so the story 9 purge removes it.
-- "PasswordResetRequests" is the database-backed counter for the request rate
-- limits (so limits survive restarts and work across processes). It holds a
-- keyed hash of the email, never the address, and no member link.

CREATE TABLE IF NOT EXISTS "PasswordResetCodes" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "userId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "usedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestIp" TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS "idx_passwordResetCodes_user_open"
    ON "PasswordResetCodes" ("userId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "PasswordResetRequests" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "kind" VARCHAR(10) NOT NULL,
    "emailKey" TEXT NOT NULL,
    "ip" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "password_reset_requests_kind_check" CHECK ("kind" IN ('member', 'admin'))
);

CREATE INDEX IF NOT EXISTS "idx_passwordResetRequests_email_time"
    ON "PasswordResetRequests" ("emailKey", "createdAt");
CREATE INDEX IF NOT EXISTS "idx_passwordResetRequests_ip_time"
    ON "PasswordResetRequests" ("ip", "createdAt");

ALTER TABLE "AccountAuditLog" DROP CONSTRAINT IF EXISTS "account_audit_log_event_check";
ALTER TABLE "AccountAuditLog"
    ADD CONSTRAINT "account_audit_log_event_check" CHECK ("eventType" IN (
        'export_requested', 'export_downloaded', 'deletion_requested',
        'deletion_cancelled', 'purge_executed', 'logout_all',
        'password_reset_requested', 'password_reset_completed'
    ));

-- Down Migration

-- The audit table is append-only, so removing the two new event types (needed
-- to restore the narrower check) requires the trigger to be switched off for
-- the delete, exactly as the story 9 migration did for its own change.
ALTER TABLE "AccountAuditLog" DISABLE TRIGGER trg_account_audit_log_append_only;
DELETE FROM "AccountAuditLog"
    WHERE "eventType" IN ('password_reset_requested', 'password_reset_completed');
ALTER TABLE "AccountAuditLog" ENABLE TRIGGER trg_account_audit_log_append_only;

ALTER TABLE "AccountAuditLog" DROP CONSTRAINT IF EXISTS "account_audit_log_event_check";
ALTER TABLE "AccountAuditLog"
    ADD CONSTRAINT "account_audit_log_event_check" CHECK ("eventType" IN (
        'export_requested', 'export_downloaded', 'deletion_requested',
        'deletion_cancelled', 'purge_executed', 'logout_all'
    ));

DROP TABLE IF EXISTS "PasswordResetRequests";
DROP TABLE IF EXISTS "PasswordResetCodes";
