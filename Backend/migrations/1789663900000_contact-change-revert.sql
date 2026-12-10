-- Up Migration

-- SEC-36 (account takeover recovery): every change of a member's login email or mobile keeps the old values for a short
-- window and sends the old contact a one-time undo link. Support can change contact details only with recorded proof of
-- identity. The undo token is stored only as a keyed hash.
CREATE TABLE "ContactChanges" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "source" VARCHAR(20) NOT NULL CHECK ("source" IN ('ownershipTransfer', 'supportRecovery')),
  "oldEmail" VARCHAR(255) NOT NULL,
  "oldMobile" VARCHAR(20) NULL,
  "newEmail" VARCHAR(255) NOT NULL,
  "newMobile" VARCHAR(20) NULL,
  "tokenHash" CHAR(64) NOT NULL,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "revertedAt" TIMESTAMPTZ NULL,
  "createdBy" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "identityProof" VARCHAR(24) NULL CHECK ("identityProof" IN ('kycDocument', 'videoCall', 'registeredMobileCall', 'inPerson')),
  "proofNote" VARCHAR(500) NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "contact_changes_support_needs_proof" CHECK ("source" <> 'supportRecovery' OR ("identityProof" IS NOT NULL AND "createdBy" IS NOT NULL AND char_length(btrim("proofNote")) >= 10))
);
CREATE INDEX "idx_contact_changes_user" ON "ContactChanges" ("userId", "createdAt" DESC);

ALTER TABLE "AccountAuditLog" DROP CONSTRAINT IF EXISTS "account_audit_log_event_check";
ALTER TABLE "AccountAuditLog"
    ADD CONSTRAINT "account_audit_log_event_check" CHECK ("eventType" IN (
        'export_requested', 'export_downloaded', 'deletion_requested',
        'deletion_cancelled', 'purge_executed', 'logout_all',
        'password_reset_requested', 'password_reset_completed',
        'ownership_transfer_started', 'ownership_transfer_completed',
        'contact_recovered_by_support', 'contact_change_reverted'
    ));

-- Down Migration

ALTER TABLE "AccountAuditLog" DISABLE TRIGGER trg_account_audit_log_append_only;
DELETE FROM "AccountAuditLog" WHERE "eventType" IN ('contact_recovered_by_support', 'contact_change_reverted');
ALTER TABLE "AccountAuditLog" ENABLE TRIGGER trg_account_audit_log_append_only;

ALTER TABLE "AccountAuditLog" DROP CONSTRAINT IF EXISTS "account_audit_log_event_check";
ALTER TABLE "AccountAuditLog"
    ADD CONSTRAINT "account_audit_log_event_check" CHECK ("eventType" IN (
        'export_requested', 'export_downloaded', 'deletion_requested',
        'deletion_cancelled', 'purge_executed', 'logout_all',
        'password_reset_requested', 'password_reset_completed',
        'ownership_transfer_started', 'ownership_transfer_completed'
    ));

DROP TABLE IF EXISTS "ContactChanges";
