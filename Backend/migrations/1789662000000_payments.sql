-- Up Migration

-- One row per checkout. Amounts are fixed by the server from PlanPrices when the order is created.
CREATE TABLE "PaymentOrders" (
  "id"               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId"           UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "planId"           UUID NOT NULL REFERENCES "Plans"(id) ON DELETE RESTRICT,
  "planPriceId"      UUID NOT NULL REFERENCES "PlanPrices"(id) ON DELETE RESTRICT,
  "provider"         VARCHAR(16) NOT NULL CHECK ("provider" IN ('razorpay', 'fake')),
  "providerOrderId"  VARCHAR(128) NOT NULL,
  "status"           VARCHAR(16) NOT NULL DEFAULT 'created' CHECK ("status" IN ('created', 'paid', 'failed', 'expired')),
  "currency"         CHAR(3) NOT NULL,
  "baseMinor"        INTEGER NOT NULL CHECK ("baseMinor" >= 0),
  "taxMinor"         INTEGER NOT NULL CHECK ("taxMinor" >= 0),
  "amountMinor"      INTEGER NOT NULL CHECK ("amountMinor" = "baseMinor" + "taxMinor"),
  "receipt"          VARCHAR(40) NOT NULL,
  "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT now(),
  "paidAt"           TIMESTAMPTZ NULL,
  "updatedAt"        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE ("provider", "providerOrderId")
);
CREATE INDEX idx_payment_orders_user ON "PaymentOrders"("userId", "createdAt" DESC);
CREATE INDEX idx_payment_orders_status ON "PaymentOrders"("status", "createdAt");
CREATE INDEX idx_payment_orders_plan ON "PaymentOrders"("planId");
CREATE INDEX idx_payment_orders_price ON "PaymentOrders"("planPriceId");

-- Money movements reported by the provider (a captured payment, a failure, later a refund).
CREATE TABLE "Payments" (
  "id"                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orderId"            UUID NOT NULL REFERENCES "PaymentOrders"(id) ON DELETE CASCADE,
  "providerPaymentId"  VARCHAR(128) NOT NULL,
  "status"             VARCHAR(16) NOT NULL CHECK ("status" IN ('captured', 'failed', 'refunded')),
  "amountMinor"        INTEGER NOT NULL CHECK ("amountMinor" >= 0),
  "method"             VARCHAR(32) NULL,
  "createdAt"          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE ("providerPaymentId")
);
CREATE INDEX idx_payments_order ON "Payments"("orderId");

-- Every webhook delivery once, so a provider retry or replay does nothing twice.
CREATE TABLE "PaymentWebhookEvents" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "provider"    VARCHAR(16) NOT NULL,
  "eventId"     VARCHAR(128) NOT NULL,
  "eventType"   VARCHAR(64) NOT NULL,
  "outcome"     VARCHAR(24) NOT NULL,
  "receivedAt"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE ("provider", "eventId")
);

-- A purchase activates at most one membership.
ALTER TABLE "Memberships" ADD COLUMN "paymentOrderId" UUID NULL REFERENCES "PaymentOrders"(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX uq_memberships_payment_order ON "Memberships"("paymentOrderId") WHERE "paymentOrderId" IS NOT NULL;

-- Down Migration

DROP INDEX IF EXISTS uq_memberships_payment_order;
ALTER TABLE "Memberships" DROP COLUMN IF EXISTS "paymentOrderId";
DROP TABLE IF EXISTS "PaymentWebhookEvents";
DROP TABLE IF EXISTS "Payments";
DROP TABLE IF EXISTS "PaymentOrders";
