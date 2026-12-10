-- Up Migration
-- Phase 2 story 2: plans catalogue and entitlement engine (spec/08 sections 1 to 3 and 5).
-- Launch mode: billing.enabled is false, so every capability whose freeInLaunchMode is true
-- resolves to allowed. Prices are placeholders and inactive until a human sets real ones (D2).

CREATE TABLE "AppSettings" (
  "key"        VARCHAR(80) PRIMARY KEY,
  "value"      JSONB NOT NULL,
  "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedBy"  UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL
);
CREATE INDEX idx_app_settings_updated_by ON "AppSettings"("updatedBy");

INSERT INTO "AppSettings"("key", "value") VALUES ('billing.enabled', 'false'::jsonb);

CREATE TABLE "Entitlements" (
  "key"               VARCHAR(64) PRIMARY KEY,
  "description"       TEXT NOT NULL,
  "freeInLaunchMode"  BOOLEAN NOT NULL DEFAULT true,
  "updatedAt"         TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO "Entitlements"("key", "description") VALUES
  ('interest.note',             'Personalised note with an interest'),
  ('chat.start',                'Start a new conversation'),
  ('contact.reveal',            'Reveal contact details'),
  ('discovery.whoViewed',       'See who viewed my profile'),
  ('discovery.advancedFilters', 'Advanced search filters'),
  ('discovery.savedSearches',   'Saved searches'),
  ('discovery.boost',           'Profile visibility boost'),
  ('biodata.templates',         'Premium biodata templates'),
  ('horoscope.full',            'Full horoscope and Guna Milan detail'),
  ('video.call',                'Video calling'),
  ('events.live',               'Live events'),
  ('assisted.rm',               'Relationship manager'),
  ('support.priority',          'Priority support');

CREATE TABLE "Plans" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "code"          VARCHAR(32) NOT NULL UNIQUE,
  "name"          JSONB NOT NULL,
  "description"   JSONB NOT NULL,
  "entitlements"  JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof("entitlements") = 'array'),
  "limits"        JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof("limits") = 'object'),
  "rank"          INTEGER NOT NULL,
  "isActive"      BOOLEAN NOT NULL DEFAULT true,
  "sortOrder"     INTEGER NOT NULL DEFAULT 0,
  "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO "Plans"("code", "name", "description", "entitlements", "limits", "rank", "isActive", "sortOrder") VALUES
  ('free',
   '{"en":"Free","hi":"फ्री","gu":"ફ્રી"}',
   '{"en":"Complete profile, browse, search, interests and shortlists"}',
   '[]',
   '{"recommendations.daily":9,"shortlist.maxProfiles":200,"whoViewed.historyDays":0}',
   0, true, 0),
  ('prime',
   '{"en":"Prime","hi":"प्राइम","gu":"પ્રાઇમ"}',
   '{"en":"Contact reveal, chat, who viewed me and advanced discovery"}',
   '["interest.note","chat.start","contact.reveal","discovery.whoViewed","discovery.advancedFilters","discovery.boost","biodata.templates","horoscope.full","video.call","events.live","support.priority"]',
   '{"recommendations.daily":15,"shortlist.maxProfiles":1000,"whoViewed.historyDays":30}',
   10, true, 1),
  ('elite',
   '{"en":"Elite","hi":"एलीट","gu":"એલીટ"}',
   '{"en":"Prime plus a relationship manager and curated introductions"}',
   '["interest.note","chat.start","contact.reveal","discovery.whoViewed","discovery.advancedFilters","discovery.savedSearches","discovery.boost","biodata.templates","horoscope.full","video.call","events.live","assisted.rm","support.priority"]',
   '{"recommendations.daily":25,"shortlist.maxProfiles":2000,"whoViewed.historyDays":90}',
   20, false, 2);

CREATE TABLE "PlanPrices" (
  "id"               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "planId"           UUID NOT NULL REFERENCES "Plans"(id) ON DELETE RESTRICT,
  "currency"         CHAR(3) NOT NULL DEFAULT 'INR',
  "amountMinor"      INTEGER NOT NULL CHECK ("amountMinor" >= 0),
  "interval"         VARCHAR(16) NOT NULL CHECK ("interval" IN ('month', 'quarter', 'halfYear', 'year')),
  "durationDays"     INTEGER NOT NULL CHECK ("durationDays" > 0),
  "trialDays"        INTEGER NOT NULL DEFAULT 0 CHECK ("trialDays" >= 0),
  "taxIncluded"      BOOLEAN NOT NULL DEFAULT true,
  "taxRate"          NUMERIC(5, 2) NOT NULL DEFAULT 18.00 CHECK ("taxRate" >= 0 AND "taxRate" <= 100),
  "provider"         VARCHAR(16) NOT NULL DEFAULT 'razorpay' CHECK ("provider" IN ('razorpay', 'apple', 'google')),
  "providerPriceId"  VARCHAR(128) NULL,
  "isActive"         BOOLEAN NOT NULL DEFAULT false,
  "effectiveFrom"    TIMESTAMPTZ NOT NULL DEFAULT now(),
  "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_plan_prices_plan ON "PlanPrices"("planId");

-- Placeholder Prime prices (decision D2 open): inactive, so nothing can be sold until a human sets them.
INSERT INTO "PlanPrices"("planId", "amountMinor", "interval", "durationDays", "isActive")
SELECT p.id, v.amount, v.interval, v.days, false
FROM "Plans" p
CROSS JOIN (VALUES (49900, 'month', 30), (129900, 'quarter', 90), (229900, 'halfYear', 180)) AS v(amount, interval, days)
WHERE p.code = 'prime';

CREATE TABLE "Memberships" (
  "id"                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId"                  UUID NOT NULL REFERENCES "Users"(id) ON DELETE CASCADE,
  "planId"                  UUID NOT NULL REFERENCES "Plans"(id) ON DELETE RESTRICT,
  "planPriceId"             UUID NULL REFERENCES "PlanPrices"(id) ON DELETE RESTRICT,
  "source"                  VARCHAR(16) NOT NULL CHECK ("source" IN ('razorpay', 'adminGrant', 'promo')),
  "status"                  VARCHAR(16) NOT NULL CHECK ("status" IN ('active', 'grace', 'expired', 'cancelled', 'refunded')),
  "startsAt"                TIMESTAMPTZ NOT NULL,
  "endsAt"                  TIMESTAMPTZ NOT NULL,
  "autoRenew"               BOOLEAN NOT NULL DEFAULT false,
  "providerSubscriptionId"  VARCHAR(128) NULL,
  "createdAt"               TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"               TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ("endsAt" > "startsAt")
);
CREATE INDEX idx_memberships_user_ends ON "Memberships"("userId", "endsAt" DESC);
CREATE INDEX idx_memberships_plan ON "Memberships"("planId");
CREATE INDEX idx_memberships_plan_price ON "Memberships"("planPriceId");

CREATE TABLE "EntitlementOverrides" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId"          UUID NOT NULL REFERENCES "Users"(id) ON DELETE CASCADE,
  "entitlementKey"  VARCHAR(64) NOT NULL REFERENCES "Entitlements"("key") ON DELETE CASCADE,
  "granted"         BOOLEAN NOT NULL,
  "reason"          VARCHAR(500) NOT NULL,
  "expiresAt"       TIMESTAMPTZ NULL,
  "createdBy"       UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
  "revokedAt"       TIMESTAMPTZ NULL
);
CREATE INDEX idx_entitlement_overrides_user ON "EntitlementOverrides"("userId", "entitlementKey");
CREATE INDEX idx_entitlement_overrides_key ON "EntitlementOverrides"("entitlementKey");
CREATE INDEX idx_entitlement_overrides_created_by ON "EntitlementOverrides"("createdBy");

-- Down Migration
DROP TABLE IF EXISTS "EntitlementOverrides";
DROP TABLE IF EXISTS "Memberships";
DROP TABLE IF EXISTS "PlanPrices";
DROP TABLE IF EXISTS "Plans";
DROP TABLE IF EXISTS "Entitlements";
DROP TABLE IF EXISTS "AppSettings";
