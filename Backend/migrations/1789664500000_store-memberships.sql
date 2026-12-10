-- Up Migration
-- Phase 4 story 3: plans bought in the App Store or Google Play (reported by RevenueCat) become Memberships like any other.
-- "source" gains apple, google and revenuecat; the store's own subscription id (providerSubscriptionId) identifies the row,
-- and providerEventAt keeps an old, late-delivered event from undoing a newer one.

ALTER TABLE "Memberships" DROP CONSTRAINT IF EXISTS "Memberships_source_check";
ALTER TABLE "Memberships" ADD CONSTRAINT "Memberships_source_check"
  CHECK ("source" IN ('razorpay', 'adminGrant', 'promo', 'apple', 'google', 'revenuecat'));
ALTER TABLE "Memberships" ADD COLUMN "providerEventAt" TIMESTAMPTZ NULL;
CREATE UNIQUE INDEX uq_memberships_store_subscription ON "Memberships"("source", "providerSubscriptionId")
  WHERE "source" IN ('apple', 'google', 'revenuecat') AND "providerSubscriptionId" IS NOT NULL;

-- Down Migration
DROP INDEX IF EXISTS uq_memberships_store_subscription;
ALTER TABLE "Memberships" DROP COLUMN IF EXISTS "providerEventAt";
DELETE FROM "Memberships" WHERE "source" IN ('apple', 'google', 'revenuecat');
ALTER TABLE "Memberships" DROP CONSTRAINT IF EXISTS "Memberships_source_check";
ALTER TABLE "Memberships" ADD CONSTRAINT "Memberships_source_check" CHECK ("source" IN ('razorpay', 'adminGrant', 'promo'));
