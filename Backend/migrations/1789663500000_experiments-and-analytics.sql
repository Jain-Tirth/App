-- Up Migration

-- Phase 3 story 9: A/B tests for ranking and paywalls, and first-party product analytics.
-- An experiment has weighted variants; each member is assigned once (stable hash of experiment and member) when they
-- first meet the surface, and the assignment is stored so results count exposure, not just membership.
CREATE TABLE "Experiments" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "key" VARCHAR(60) NOT NULL UNIQUE CHECK ("key" ~ '^[a-z0-9][a-z0-9._-]{2,59}$'),
  "surface" VARCHAR(16) NOT NULL CHECK ("surface" IN ('ranking', 'paywall')),
  "description" VARCHAR(300) NOT NULL DEFAULT '',
  "variants" JSONB NOT NULL CHECK (jsonb_typeof("variants") = 'array' AND jsonb_array_length("variants") BETWEEN 2 AND 5),
  "status" VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK ("status" IN ('draft', 'running', 'stopped')),
  "startedAt" TIMESTAMPTZ NULL,
  "stoppedAt" TIMESTAMPTZ NULL,
  "createdBy" UUID NULL REFERENCES "Users"("id") ON DELETE SET NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- At most one running experiment per surface, so a member never gets two competing rankings or paywalls.
CREATE UNIQUE INDEX "uq_experiments_running_surface" ON "Experiments" ("surface") WHERE "status" = 'running';

CREATE TABLE "ExperimentAssignments" (
  "experimentId" UUID NOT NULL REFERENCES "Experiments"("id") ON DELETE CASCADE,
  "userId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "variant" VARCHAR(40) NOT NULL,
  "assignedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY ("experimentId", "userId")
);
CREATE INDEX "idx_experiment_assignments_user" ON "ExperimentAssignments" ("userId");

-- Product events from the member app. Only names on this list are accepted; properties are small and never hold
-- personal details (the API strips everything but short scalar values). Rows go with the member on purge.
CREATE TABLE "AnalyticsEvents" (
  "id" BIGSERIAL PRIMARY KEY,
  "userId" UUID NOT NULL REFERENCES "Users"("id") ON DELETE CASCADE,
  "name" VARCHAR(40) NOT NULL CHECK ("name" IN ('app_open', 'paywall_viewed', 'checkout_started', 'recommendation_opened')),
  "props" JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size("props") <= 1024),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "idx_analytics_events_name_time" ON "AnalyticsEvents" ("name", "createdAt");
CREATE INDEX "idx_analytics_events_user_time" ON "AnalyticsEvents" ("userId", "createdAt");

-- Down Migration
DROP TABLE IF EXISTS "AnalyticsEvents";
DROP TABLE IF EXISTS "ExperimentAssignments";
DROP TABLE IF EXISTS "Experiments";
