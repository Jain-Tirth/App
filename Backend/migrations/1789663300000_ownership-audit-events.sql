-- Up Migration

-- Phase 3 story 5: a profile manager hands the account over to the member.
-- Both steps go in the member's own account audit trail.
ALTER TABLE "AccountAuditLog" DROP CONSTRAINT IF EXISTS "account_audit_log_event_check";
ALTER TABLE "AccountAuditLog"
    ADD CONSTRAINT "account_audit_log_event_check" CHECK ("eventType" IN (
        'export_requested', 'export_downloaded', 'deletion_requested',
        'deletion_cancelled', 'purge_executed', 'logout_all',
        'password_reset_requested', 'password_reset_completed',
        'ownership_transfer_started', 'ownership_transfer_completed'
    ));

-- Down Migration

-- The log is append-only; the trigger is paused only for this delete, exactly
-- as the password reset migration does for its own events.
ALTER TABLE "AccountAuditLog" DISABLE TRIGGER trg_account_audit_log_append_only;
DELETE FROM "AccountAuditLog"
    WHERE "eventType" IN ('ownership_transfer_started', 'ownership_transfer_completed');
ALTER TABLE "AccountAuditLog" ENABLE TRIGGER trg_account_audit_log_append_only;

ALTER TABLE "AccountAuditLog" DROP CONSTRAINT IF EXISTS "account_audit_log_event_check";
ALTER TABLE "AccountAuditLog"
    ADD CONSTRAINT "account_audit_log_event_check" CHECK ("eventType" IN (
        'export_requested', 'export_downloaded', 'deletion_requested',
        'deletion_cancelled', 'purge_executed', 'logout_all',
        'password_reset_requested', 'password_reset_completed'
    ));
