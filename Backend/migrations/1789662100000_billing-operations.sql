-- Up Migration

-- Invoice numbers run 1, 2, 3... per Indian financial year (April to March) with no gaps.
CREATE TABLE "InvoiceCounters" (
  "financialYear"  VARCHAR(7) PRIMARY KEY,
  "lastNumber"     INTEGER NOT NULL
);

CREATE TABLE "Invoices" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orderId"        UUID NOT NULL UNIQUE REFERENCES "PaymentOrders"(id) ON DELETE CASCADE,
  "userId"         UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "invoiceNumber"  VARCHAR(32) NOT NULL UNIQUE,
  "financialYear"  VARCHAR(7) NOT NULL,
  "issuedAt"       TIMESTAMPTZ NOT NULL,
  "currency"       CHAR(3) NOT NULL,
  "baseMinor"      INTEGER NOT NULL,
  "taxMinor"       INTEGER NOT NULL,
  "amountMinor"    INTEGER NOT NULL,
  "taxRate"        NUMERIC(5, 2) NOT NULL,
  "planCode"       VARCHAR(32) NOT NULL,
  "planName"       VARCHAR(120) NOT NULL,
  "periodStart"    TIMESTAMPTZ NOT NULL,
  "periodEnd"      TIMESTAMPTZ NOT NULL,
  "buyerName"      VARCHAR(160) NOT NULL,
  "buyerEmail"     VARCHAR(254) NOT NULL,
  "buyerGstin"     VARCHAR(15) NULL,
  "seller"         JSONB NOT NULL,
  "refundedMinor"  INTEGER NOT NULL DEFAULT 0 CHECK ("refundedMinor" >= 0)
);
CREATE INDEX idx_invoices_user ON "Invoices"("userId", "issuedAt" DESC);

CREATE TABLE "Refunds" (
  "id"                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orderId"           UUID NOT NULL REFERENCES "PaymentOrders"(id) ON DELETE CASCADE,
  "providerRefundId"  VARCHAR(128) NULL UNIQUE,
  "amountMinor"       INTEGER NOT NULL CHECK ("amountMinor" > 0),
  "status"            VARCHAR(12) NOT NULL CHECK ("status" IN ('pending', 'processed', 'failed')),
  "reason"            VARCHAR(500) NOT NULL,
  "createdBy"         UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "createdAt"         TIMESTAMPTZ NOT NULL DEFAULT now(),
  "processedAt"       TIMESTAMPTZ NULL
);
CREATE INDEX idx_refunds_order ON "Refunds"("orderId");
CREATE INDEX idx_refunds_created_by ON "Refunds"("createdBy");

ALTER TABLE "PaymentOrders" ADD COLUMN "buyerGstin" VARCHAR(15) NULL;
ALTER TABLE "Memberships" ADD COLUMN "cancelledAt" TIMESTAMPTZ NULL;

-- Seller details printed on every invoice. Placeholders until the business enters its own (admin configuration).
INSERT INTO "AppSettings"(key, value) VALUES
  ('billing.seller', '{"legalName":"","address":"","state":"","gstin":""}'::jsonb)
ON CONFLICT (key) DO NOTHING;

INSERT INTO "NotificationTemplates"("code", "locale", "title", "body", "emailSubject", "emailText") VALUES
  ('membership.renewed', 'en',
   'Your {planName} plan is active',
   'Thank you. Your plan is active until {endDate}. Your invoice is ready.',
   'Your {planName} plan is active',
   'Thank you for your payment. Your {planName} plan is active until {endDate}. See your plan and invoice: {link}'),
  ('membership.expiring', 'en',
   'Your {planName} plan {when}',
   'Your plan runs until {endDate}. Renew to keep your Prime features.',
   'Your {planName} plan {when}',
   'Your {planName} plan {when} (until {endDate}). Renew to keep your Prime features: {link}'),
  ('payment.failed', 'en',
   'Your payment did not go through',
   'We could not complete your payment. You can try again from your plan page.',
   'Your payment did not go through',
   'We could not complete your payment. If money was deducted it is returned by your bank. Try again here: {link}'),
  ('membership.refunded', 'en',
   'Your refund was issued',
   'We refunded {amount}. It reaches your account in 5 to 7 working days.',
   'Your refund was issued',
   'We refunded {amount}. It reaches your account in 5 to 7 working days. Details: {link}')
ON CONFLICT ("code", "locale") DO NOTHING;

-- Down Migration

DELETE FROM "NotificationTemplates" WHERE "code" IN ('membership.renewed', 'membership.expiring', 'payment.failed', 'membership.refunded');
DELETE FROM "AppSettings" WHERE key = 'billing.seller';
ALTER TABLE "Memberships" DROP COLUMN IF EXISTS "cancelledAt";
ALTER TABLE "PaymentOrders" DROP COLUMN IF EXISTS "buyerGstin";
DROP TABLE IF EXISTS "Refunds";
DROP TABLE IF EXISTS "Invoices";
DROP TABLE IF EXISTS "InvoiceCounters";
