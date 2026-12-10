import { normalizeCouponCode } from './coupon-rules';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import { DatabaseService } from '../database/database.service';
import type { DatabaseClient } from '../database/database.types';
import { LIMIT_KEYS, type AuditTrail } from '../entitlements/entitlement.types';
import { membershipWindow } from './payment-rules';
import { PAYMENTS_CLOCK } from './payments.types';
import type { CreatePriceDto, UpdatePlanDto } from './dto/billing-admin.dto';

const invalid = (message: string) => new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'Request validation failed.', { issues: [message] });
const notFound = (code: string, message: string) => new ApiException(HttpStatus.NOT_FOUND, code, message);

function validLocalised(value: Record<string, string> | undefined, field: string): void {
  if (value === undefined) return;
  const entries = Object.entries(value);
  if (typeof value.en !== 'string' || value.en.trim() === '') throw invalid(`${field} needs an English (en) text`);
  if (entries.length > 10 || entries.some(([k, v]) => !/^[a-z]{2}$/.test(k) || typeof v !== 'string' || v.length > 400)) {
    throw invalid(`${field} must map two-letter language codes to text of at most 400 characters`);
  }
}

/**
 * Admin configuration of what is sold (plans, prices) and of who has what
 * (grants). Every change is audited. Prices are never edited, only added or
 * switched off, because invoices already issued must stay explainable.
 */
@Injectable()
export class BillingAdminService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(PAYMENTS_CLOCK) private readonly clock: () => Date,
  ) {}

  private async audit(client: DatabaseClient, adminId: string, action: string, notes: string, audit: AuditTrail): Promise<void> {
    await client.query(
      `INSERT INTO "AdminAuditLog"("adminId", action, notes, "requestId", "ipAddress", "userAgent", "createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [adminId, action, notes.slice(0, 1000), audit.requestId, audit.ip, audit.userAgent, this.clock()],
    );
  }

  async listPlans() {
    const [plans, prices] = await Promise.all([
      this.db.query(`SELECT code, name, description, entitlements, limits, rank, "isActive", "sortOrder" FROM "Plans" ORDER BY "sortOrder", rank`),
      this.db.query(
        `SELECT pp.id, p.code AS "planCode", pp.currency, pp."amountMinor", pp.interval, pp."durationDays", pp."taxIncluded", pp."taxRate"::text AS "taxRate", pp."isActive", pp."createdAt"
           FROM "PlanPrices" pp JOIN "Plans" p ON p.id = pp."planId" ORDER BY p."sortOrder", pp."durationDays"`,
      ),
    ]);
    return { plans: plans.rows, prices: prices.rows };
  }

  async updatePlan(adminId: string, code: string, dto: UpdatePlanDto, audit: AuditTrail) {
    validLocalised(dto.name, 'name');
    validLocalised(dto.description, 'description');
    if (dto.limits !== undefined) {
      for (const [key, value] of Object.entries(dto.limits)) {
        if (!(LIMIT_KEYS as readonly string[]).includes(key)) throw invalid(`limits.${key} is not a known limit`);
        if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 0)) throw invalid(`limits.${key} must be a whole number or null`);
      }
    }
    if (code === 'free' && dto.isActive === false) {
      throw new ApiException(HttpStatus.CONFLICT, 'PLAN_PROTECTED', 'The free plan cannot be switched off.');
    }
    return this.db.transaction(async (client) => {
      const updated = await client.query(
        `UPDATE "Plans" SET name = COALESCE($2::jsonb, name), description = COALESCE($3::jsonb, description), entitlements = COALESCE($4::jsonb, entitlements),
                limits = COALESCE($5::jsonb, limits), "isActive" = COALESCE($6, "isActive"), "sortOrder" = COALESCE($7, "sortOrder"), "updatedAt" = $8
          WHERE code = $1 RETURNING code, name, description, entitlements, limits, "isActive", "sortOrder"`,
        [
          code,
          dto.name ? JSON.stringify(dto.name) : null,
          dto.description ? JSON.stringify(dto.description) : null,
          dto.entitlements ? JSON.stringify(dto.entitlements) : null,
          dto.limits ? JSON.stringify(dto.limits) : null,
          dto.isActive ?? null,
          dto.sortOrder ?? null,
          this.clock(),
        ],
      );
      if (!updated.rows[0]) throw notFound('PLAN_NOT_FOUND', 'That plan does not exist.');
      await this.audit(client, adminId, 'BILLING_PLAN_CHANGED', `plan=${code} fields=${Object.keys(dto).join(',')}`, audit);
      return updated.rows[0];
    });
  }

  async createPrice(adminId: string, code: string, dto: CreatePriceDto, audit: AuditTrail) {
    if (code === 'free') throw new ApiException(HttpStatus.CONFLICT, 'PLAN_PROTECTED', 'The free plan has no price.');
    return this.db.transaction(async (client) => {
      const plan = await client.query(`SELECT id FROM "Plans" WHERE code = $1`, [code]);
      if (!plan.rows[0]) throw notFound('PLAN_NOT_FOUND', 'That plan does not exist.');
      const created = await client.query(
        `INSERT INTO "PlanPrices"("planId", "amountMinor", interval, "durationDays", "taxRate", "taxIncluded", "isActive", "effectiveFrom")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [plan.rows[0].id, dto.amountMinor, dto.interval, dto.durationDays, dto.taxRate, dto.taxIncluded, dto.isActive ?? false, this.clock()],
      );
      await this.audit(client, adminId, 'BILLING_PRICE_CREATED', `plan=${code} price=${created.rows[0].id} amountMinor=${dto.amountMinor} days=${dto.durationDays} active=${dto.isActive ?? false}`, audit);
      return { id: created.rows[0].id as string };
    });
  }

  async setPriceActive(adminId: string, priceId: string, isActive: boolean, audit: AuditTrail) {
    return this.db.transaction(async (client) => {
      const updated = await client.query(`UPDATE "PlanPrices" SET "isActive" = $2 WHERE id = $1 RETURNING id, "isActive"`, [priceId, isActive]);
      if (!updated.rows[0]) throw notFound('PRICE_NOT_FOUND', 'That price does not exist.');
      await this.audit(client, adminId, 'BILLING_PRICE_TOGGLED', `price=${priceId} active=${isActive}`, audit);
      return updated.rows[0];
    });
  }

  async setSeller(adminId: string, seller: { legalName: string; address: string; state: string; gstin: string }, audit: AuditTrail) {
    await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO "AppSettings"(key, value, "updatedAt", "updatedBy") VALUES ('billing.seller', $1::jsonb, $2, $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = EXCLUDED."updatedAt", "updatedBy" = EXCLUDED."updatedBy"`,
        [JSON.stringify(seller), this.clock(), adminId],
      );
      await this.audit(client, adminId, 'BILLING_SELLER_CHANGED', `legalName=${seller.legalName} gstin=${seller.gstin}`, audit);
    });
    return seller;
  }

  // ---------- coupons (spec/09 section 10) ----------

  async listCoupons() {
    const result = await this.db.query(
      `SELECT c.id, c.code, c.kind, c.value, c."planCodes", c."validFrom", c."validUntil", c."maxRedemptions", c."perUserLimit",
              c."isActive", c.description, c."createdAt",
              count(r.id)::int AS "redemptions", COALESCE(sum(r."discountMinor"), 0)::int AS "discountGivenMinor"
         FROM "Coupons" c LEFT JOIN "CouponRedemptions" r ON r."couponId" = c.id
        GROUP BY c.id ORDER BY c."createdAt" DESC LIMIT 200`,
    );
    return { coupons: result.rows };
  }

  async createCoupon(
    adminId: string,
    dto: { code: string; kind: 'percent' | 'amount'; value: number; planCodes?: string[]; validFrom?: string; validUntil?: string;
           maxRedemptions?: number; perUserLimit?: number; description?: string },
    audit: AuditTrail,
  ) {
    const code = normalizeCouponCode(dto.code);
    if (dto.kind === 'percent' && dto.value > 90) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'COUPON_INVALID', 'A percentage coupon can take at most 90% off.');
    }
    const validFrom = dto.validFrom ? new Date(dto.validFrom) : new Date();
    if (dto.validUntil && new Date(dto.validUntil) <= validFrom) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'COUPON_INVALID', 'The end date must be after the start date.');
    }
    if (dto.planCodes?.length) {
      const known = await this.db.query<{ code: string }>(`SELECT code FROM "Plans" WHERE code = ANY($1::text[]) AND code <> 'free'`, [dto.planCodes]);
      const missing = dto.planCodes.filter((c) => !known.rows.some((r) => r.code === c));
      if (missing.length) throw new ApiException(HttpStatus.BAD_REQUEST, 'COUPON_INVALID', 'Those plans do not exist.', { missing });
    }
    return this.db.transaction(async (client) => {
      const exists = await client.query(`SELECT 1 FROM "Coupons" WHERE code = $1`, [code]);
      if (exists.rows[0]) throw new ApiException(HttpStatus.CONFLICT, 'COUPON_EXISTS', 'A coupon with that code already exists.');
      const created = await client.query(
        `INSERT INTO "Coupons"(code, kind, value, "planCodes", "validFrom", "validUntil", "maxRedemptions", "perUserLimit", description, "createdBy")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, code`,
        [code, dto.kind, dto.value, dto.planCodes?.length ? dto.planCodes : null, validFrom, dto.validUntil ? new Date(dto.validUntil) : null,
         dto.maxRedemptions ?? null, dto.perUserLimit ?? 1, dto.description?.trim() || null, adminId],
      );
      await this.audit(client, adminId, 'BILLING_COUPON_CREATED',
        `coupon=${code} kind=${dto.kind} value=${dto.value} plans=${dto.planCodes?.join('|') || 'all'} max=${dto.maxRedemptions ?? 'none'}`, audit);
      return created.rows[0] as { id: string; code: string };
    });
  }

  async setCouponActive(adminId: string, couponId: string, isActive: boolean, audit: AuditTrail) {
    return this.db.transaction(async (client) => {
      const updated = await client.query(`UPDATE "Coupons" SET "isActive" = $2, "updatedAt" = now() WHERE id = $1 RETURNING code`, [couponId, isActive]);
      if (!updated.rows[0]) throw new ApiException(HttpStatus.NOT_FOUND, 'COUPON_NOT_FOUND', 'That coupon does not exist.');
      await this.audit(client, adminId, 'BILLING_COUPON_TOGGLED', `coupon=${updated.rows[0].code} active=${isActive}`, audit);
      return { id: couponId, isActive };
    });
  }

  async getSeller() {
    const result = await this.db.query(`SELECT value FROM "AppSettings" WHERE key = 'billing.seller'`);
    return result.rows[0]?.value ?? { legalName: '', address: '', state: '', gstin: '' };
  }

  /** Gives a member a plan without payment (support or a promotion), with a reason. Extends a running grant of the same plan. */
  async grant(adminId: string, userId: string, planCode: string, days: number, reason: string, audit: AuditTrail) {
    return this.db.transaction(async (client) => {
      const plan = await client.query(`SELECT id FROM "Plans" WHERE code = $1 AND code <> 'free'`, [planCode]);
      if (!plan.rows[0]) throw notFound('PLAN_NOT_FOUND', 'That plan does not exist.');
      const user = await client.query(`SELECT 1 FROM "Users" WHERE id = $1`, [userId]);
      if (!user.rows[0]) throw notFound('USER_NOT_FOUND', 'That member does not exist.');
      const now = this.clock();
      const running = await client.query(
        `SELECT max("endsAt") AS "endsAt" FROM "Memberships" WHERE "userId" = $1 AND "planId" = $2 AND status IN ('active','grace','cancelled') AND "endsAt" > $3`,
        [userId, plan.rows[0].id, now],
      );
      const window = membershipWindow(now, days, (running.rows[0]?.endsAt as Date | null) ?? null);
      const created = await client.query(
        `INSERT INTO "Memberships"("userId","planId",source,status,"startsAt","endsAt","createdAt","updatedAt") VALUES ($1,$2,'adminGrant','active',$3,$4,$5,$5) RETURNING id`,
        [userId, plan.rows[0].id, window.startsAt, window.endsAt, now],
      );
      await this.audit(client, adminId, 'BILLING_GRANT_CREATED', `user=${userId} plan=${planCode} days=${days} membership=${created.rows[0].id} reason=${reason}`, audit);
      return { membershipId: created.rows[0].id as string, startsAt: window.startsAt.toISOString(), endsAt: window.endsAt.toISOString() };
    });
  }

  /** Ends a granted membership now. Paid memberships end through a refund, not here. */
  async revokeGrant(adminId: string, membershipId: string, reason: string, audit: AuditTrail) {
    return this.db.transaction(async (client) => {
      const found = await client.query(`SELECT id, source, status, "startsAt" FROM "Memberships" WHERE id = $1 FOR UPDATE`, [membershipId]);
      const membership = found.rows[0];
      if (!membership) throw notFound('MEMBERSHIP_NOT_FOUND', 'That membership does not exist.');
      if (membership.source !== 'adminGrant') {
        throw new ApiException(HttpStatus.CONFLICT, 'NOT_A_GRANT', 'Only a granted plan can be revoked here. A paid plan ends through a refund.');
      }
      const now = this.clock();
      const endsAt = new Date(Math.max(now.getTime(), new Date(membership.startsAt as Date).getTime() + 1000));
      await client.query(`UPDATE "Memberships" SET status = 'expired', "endsAt" = LEAST("endsAt", $2), "updatedAt" = $3 WHERE id = $1`, [membershipId, endsAt, now]);
      await this.audit(client, adminId, 'BILLING_GRANT_REVOKED', `membership=${membershipId} reason=${reason}`, audit);
      return { membershipId, status: 'expired' as const };
    });
  }

  /** Support view of one member's payments and refunds. */
  async memberOrders(userId: string) {
    const orders = await this.db.query(
      `SELECT o.id, p.code AS "planCode", o.status, o."amountMinor", o.currency, o."createdAt", o."paidAt",
              COALESCE((SELECT sum(r."amountMinor") FROM "Refunds" r WHERE r."orderId" = o.id AND r.status = 'processed'), 0)::int AS "refundedMinor"
         FROM "PaymentOrders" o JOIN "Plans" p ON p.id = o."planId" WHERE o."userId" = $1 ORDER BY o."createdAt" DESC LIMIT 50`,
      [userId],
    );
    const memberships = await this.db.query(
      `SELECT m.id, p.code AS "planCode", m.source, m.status, m."startsAt", m."endsAt" FROM "Memberships" m JOIN "Plans" p ON p.id = m."planId" WHERE m."userId" = $1 ORDER BY m."startsAt" DESC LIMIT 50`,
      [userId],
    );
    return { orders: orders.rows, memberships: memberships.rows };
  }
}
