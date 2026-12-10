-- Up Migration

-- Security signals counted per minute: one row per (minute, kind), so recording one is a cheap upsert.
CREATE TABLE "SecurityEvents" (
  "bucket"  TIMESTAMPTZ NOT NULL,
  "type"    VARCHAR(48) NOT NULL,
  "count"   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("bucket", "type")
);
CREATE INDEX "idx_securityEvents_type_bucket" ON "SecurityEvents"("type", "bucket" DESC);

-- An alert is raised once per rule per window; the unique key makes a second evaluation a no-op.
CREATE TABLE "SecurityAlerts" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "type"            VARCHAR(48) NOT NULL,
  "windowStart"     TIMESTAMPTZ NOT NULL,
  "windowMinutes"   INTEGER NOT NULL,
  "count"           INTEGER NOT NULL,
  "threshold"       INTEGER NOT NULL,
  "status"          VARCHAR(12) NOT NULL DEFAULT 'open' CHECK ("status" IN ('open', 'acknowledged')),
  "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
  "acknowledgedBy"  UUID NULL REFERENCES "Users"(id) ON DELETE SET NULL,
  "acknowledgedAt"  TIMESTAMPTZ NULL,
  UNIQUE ("type", "windowStart")
);
CREATE INDEX "idx_securityAlerts_status" ON "SecurityAlerts"("status", "createdAt" DESC);
CREATE INDEX "idx_securityAlerts_ack" ON "SecurityAlerts"("acknowledgedBy");

-- Down Migration

DROP TABLE IF EXISTS "SecurityAlerts";
DROP TABLE IF EXISTS "SecurityEvents";
