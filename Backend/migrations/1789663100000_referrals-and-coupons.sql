-- Up Migration
-- Phase 3 story 3: referrals and invite tracking; promotions and coupons on the payments path.

-- One invite code per member, made the first time they open the invite screen.
CREATE TABLE "ReferralCodes" (
  "userId" UUID PRIMARY KEY REFERENCES "Users"("id") ON DELETE CASCADE,
  "code" VARCHAR(12) NOT NULL UNIQUE CHECK ("code" ~ '^[A-Z2-9]{8}$'),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Who joined through whose code. A member can be referred once; the referrer may later delete their account.
CREATE TABLE "Referrals" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "referrerId" UUID REFERENCES "Users"("id") ON DELETE SET NULL,
  "referredUserId" UUID NOT NULL UNIQUE REFERENCES "Users"("id") ON DELETE CASCADE,
  "code" VARCHAR(12) NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ("referrerId" IS DISTINCT FROM "referredUserId")
);
CREATE INDEX "idx_referrals_referrer" ON "Referrals" ("referrerId");

-- Invite link opens per code per day (measurable invites without storing who opened them).
CREATE TABLE "ReferralVisits" (
  "code" VARCHAR(12) NOT NULL,
  "day" DATE NOT NULL,
  "visits" INTEGER NOT NULL DEFAULT 0 CHECK ("visits" >= 0),
  PRIMARY KEY ("code", "day")
);

-- Coupons: discounts are records, never client-supplied amounts (spec/08 section 3.2).
CREATE TABLE "Coupons" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "code" VARCHAR(30) NOT NULL UNIQUE CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]{2,29}$'),
  "kind" VARCHAR(10) NOT NULL CHECK ("kind" IN ('percent', 'amount')),
  "value" INTEGER NOT NULL CHECK ("value" > 0),
  "planCodes" TEXT[] NULL,
  "validFrom" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "validUntil" TIMESTAMPTZ NULL,
  "maxRedemptions" INTEGER NULL CHECK ("maxRedemptions" IS NULL OR "maxRedemptions" > 0),
  "perUserLimit" INTEGER NOT NULL DEFAULT 1 CHECK ("perUserLimit" > 0),
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "description" TEXT NULL,
  "createdBy" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ("kind" <> 'percent' OR "value" <= 90),
  CHECK ("validUntil" IS NULL OR "validUntil" > "validFrom")
);

ALTER TABLE "PaymentOrders"
  ADD COLUMN "couponId" UUID NULL REFERENCES "Coupons"("id") ON DELETE RESTRICT,
  ADD COLUMN "listMinor" INTEGER NULL,
  ADD COLUMN "discountMinor" INTEGER NOT NULL DEFAULT 0 CHECK ("discountMinor" >= 0);
CREATE INDEX "idx_payment_orders_coupon" ON "PaymentOrders" ("couponId") WHERE "couponId" IS NOT NULL;

-- A redemption is written when the discounted order is paid.
CREATE TABLE "CouponRedemptions" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "couponId" UUID NOT NULL REFERENCES "Coupons"("id") ON DELETE RESTRICT,
  "userId" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "orderId" UUID NOT NULL UNIQUE REFERENCES "PaymentOrders"("id") ON DELETE CASCADE,
  "discountMinor" INTEGER NOT NULL CHECK ("discountMinor" >= 0),
  "redeemedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_coupon_redemptions_coupon" ON "CouponRedemptions" ("couponId");
CREATE INDEX "idx_coupon_redemptions_user" ON "CouponRedemptions" ("userId");

-- Down Migration
DROP TABLE IF EXISTS "CouponRedemptions";
DROP INDEX IF EXISTS "idx_payment_orders_coupon";
ALTER TABLE "PaymentOrders" DROP COLUMN IF EXISTS "discountMinor", DROP COLUMN IF EXISTS "listMinor", DROP COLUMN IF EXISTS "couponId";
DROP TABLE IF EXISTS "Coupons";
DROP TABLE IF EXISTS "ReferralVisits";
DROP TABLE IF EXISTS "Referrals";
DROP TABLE IF EXISTS "ReferralCodes";
