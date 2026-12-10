import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import type {
  AuditTrail,
  EntitlementConfig,
  EntitlementKey,
  EntitlementRepository,
  MembershipRecord,
  OverrideRecord,
  PlanRecord,
  PriceRecord,
  ResolutionInput,
} from './entitlement.types';

const PLAN_COLUMNS = `id, code, name, description, entitlements, limits, rank, "isActive", "sortOrder"`;

@Injectable()
export class PostgresEntitlementsRepository implements EntitlementRepository {
  constructor(private readonly db: DatabaseService) {}

  private async billingEnabled(): Promise<boolean> {
    const result = await this.db.query<{ value: unknown }>(
      `SELECT value FROM "AppSettings" WHERE key = 'billing.enabled'`,
    );
    return result.rows[0]?.value === true;
  }

  async load(userId: string, now: Date): Promise<ResolutionInput> {
    const [billingEnabled, config, plans, memberships, overrides] = await Promise.all([
      this.billingEnabled(),
      this.db.query<EntitlementConfig>(`SELECT key, description, "freeInLaunchMode" FROM "Entitlements"`),
      this.db.query<PlanRecord>(`SELECT ${PLAN_COLUMNS} FROM "Plans"`),
      this.db.query<MembershipRecord>(
        `SELECT m.id, m."planId", p.code AS "planCode", m.status, m.source, m."startsAt", m."endsAt", m."autoRenew"
           FROM "Memberships" m JOIN "Plans" p ON p.id = m."planId"
          WHERE m."userId" = $1 AND m."endsAt" > $2`,
        [userId, now],
      ),
      this.db.query<OverrideRecord>(
        `SELECT "entitlementKey", granted, "expiresAt", "createdAt"
           FROM "EntitlementOverrides"
          WHERE "userId" = $1 AND "revokedAt" IS NULL AND ("expiresAt" IS NULL OR "expiresAt" > $2)`,
        [userId, now],
      ),
    ]);
    return {
      billingEnabled,
      config: config.rows,
      plans: plans.rows,
      memberships: memberships.rows,
      overrides: overrides.rows,
    };
  }

  async activePlansWithPrices() {
    const [billingEnabled, plans, prices] = await Promise.all([
      this.billingEnabled(),
      this.db.query<PlanRecord>(`SELECT ${PLAN_COLUMNS} FROM "Plans" WHERE "isActive" ORDER BY "sortOrder", rank`),
      this.db.query<PriceRecord>(
        `SELECT pp.id, pp."planId", pp.currency, pp."amountMinor", pp.interval, pp."durationDays",
                pp."taxIncluded", pp."taxRate"::text AS "taxRate"
           FROM "PlanPrices" pp JOIN "Plans" p ON p.id = pp."planId"
          WHERE pp."isActive" AND p."isActive" AND pp."effectiveFrom" <= now()
          ORDER BY pp."durationDays"`,
      ),
    ]);
    return { billingEnabled, plans: plans.rows, prices: prices.rows };
  }

  async config() {
    const [billingEnabled, entitlements] = await Promise.all([
      this.billingEnabled(),
      this.db.query<EntitlementConfig>(
        `SELECT key, description, "freeInLaunchMode" FROM "Entitlements" ORDER BY key`,
      ),
    ]);
    return { billingEnabled, entitlements: entitlements.rows };
  }

  async setBillingEnabled(enabled: boolean, adminId: string, audit: AuditTrail, now: Date): Promise<void> {
    await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO "AppSettings"(key, value, "updatedAt", "updatedBy") VALUES ('billing.enabled', $1::jsonb, $2, $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = EXCLUDED."updatedAt", "updatedBy" = EXCLUDED."updatedBy"`,
        [JSON.stringify(enabled), now, adminId],
      );
      await client.query(
        `INSERT INTO "AdminAuditLog"("adminId", action, notes, "requestId", "ipAddress", "userAgent", "createdAt")
         VALUES ($1, 'BILLING_SETTING_CHANGED', $2, $3, $4, $5, $6)`,
        [adminId, `billing.enabled=${enabled}`, audit.requestId, audit.ip, audit.userAgent, now],
      );
    });
  }

  async setFreeInLaunchMode(
    key: EntitlementKey,
    free: boolean,
    adminId: string,
    audit: AuditTrail,
    now: Date,
  ): Promise<boolean> {
    return this.db.transaction(async (client) => {
      const updated = await client.query(
        `UPDATE "Entitlements" SET "freeInLaunchMode" = $2, "updatedAt" = $3 WHERE key = $1 RETURNING key`,
        [key, free, now],
      );
      if (updated.rows.length === 0) return false;
      await client.query(
        `INSERT INTO "AdminAuditLog"("adminId", action, notes, "requestId", "ipAddress", "userAgent", "createdAt")
         VALUES ($1, 'ENTITLEMENT_CONFIG_CHANGED', $2, $3, $4, $5, $6)`,
        [adminId, `${key}.freeInLaunchMode=${free}`, audit.requestId, audit.ip, audit.userAgent, now],
      );
      return true;
    });
  }
}
