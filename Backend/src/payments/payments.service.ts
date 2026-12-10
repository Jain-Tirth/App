import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { ApiException } from '../common/api-error';
import { DatabaseService } from '../database/database.service';
import type { DatabaseClient } from '../database/database.types';
import { NotificationsService, type NotificationEmitter } from '../notifications/notifications.service';
import { notificationEvents } from '../notifications/notification-events';
import { COUPON_MESSAGES, couponDiscount, couponProblem, normalizeCouponCode, type CouponRecord } from './coupon-rules';
import { computeCharge, financialYearOf, formatInvoiceNumber, membershipWindow, parseWebhookEvent } from './payment-rules';
import { FAKE_PAYMENT_SECRET } from './fake-payment.provider';
import { RefundsService } from './refunds.service';
import { PAYMENT_PROVIDER, PAYMENTS_CLOCK, PaymentProviderError, type PaymentProvider } from './payments.types';

/** A member re-opening checkout inside this window gets the same order back. */
export const ORDER_REUSE_MINUTES = 30;
/** Open (unpaid) orders one member may create per hour. */
export const MAX_ORDERS_PER_HOUR = 5;
/** Reconciliation looks at unpaid orders older than this (the member may still be paying)... */
export const RECONCILE_AFTER_MINUTES = 10;
/** ...and gives up on them after this long. */
export const ORDER_EXPIRES_HOURS = 24;
const RECONCILE_WINDOW_DAYS = 7;
const RECONCILE_BATCH = 200;

interface OrderRow {
  id: string;
  userId: string | null;
  planId: string;
  planPriceId: string;
  providerOrderId: string;
  status: 'created' | 'paid' | 'failed' | 'expired';
  amountMinor: number;
  currency: string;
  createdAt: Date;
}

export interface OrderTicket {
  orderId: string;
  provider: string;
  providerOrderId: string;
  checkoutKey: string;
  amountMinor: number;
  currency: string;
  planCode: string;
}

export interface Settlement {
  status: 'paid';
  alreadyApplied: boolean;
  membership: { planCode: string; startsAt: string; endsAt: string };
}

export interface ReconcileResult {
  checked: number;
  settled: number;
  expired: number;
  /** Memberships whose period ended and were marked expired. */
  membershipsExpired: number;
  remindersSent: number;
  errors: number;
}

const unavailable = () =>
  new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_UNAVAILABLE', 'Payments are not available right now. Please try again later.');
const orderNotFound = () => new ApiException(HttpStatus.NOT_FOUND, 'ORDER_NOT_FOUND', 'That order does not exist.');

/**
 * Orders, checkout verification, webhooks and reconciliation. Every path that
 * can mark an order paid ends in `settle`, which is idempotent per order, so a
 * checkout callback, a webhook and the reconciliation job can all arrive
 * (in any order, more than once) and the member gets exactly one membership.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly db: DatabaseService,
    @Optional() @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
    @Inject(PAYMENTS_CLOCK) private readonly clock: () => Date,
    @Inject(NotificationsService) private readonly notifications: NotificationEmitter,
    private readonly refunds: RefundsService,
  ) {}

  private requireProvider(): PaymentProvider {
    if (!this.provider) throw unavailable();
    return this.provider;
  }

  // ---------- checkout ----------

  /** A coupon the member may use on this price, or a 400 naming why not. */
  private async resolveCoupon(userId: string, planCode: string, code: string, now: Date): Promise<CouponRecord> {
    const found = await this.db.query<CouponRecord>(
      `SELECT id, code, kind, value, "planCodes", "validFrom", "validUntil", "maxRedemptions", "perUserLimit", "isActive"
         FROM "Coupons" WHERE code = $1`,
      [normalizeCouponCode(code)],
    );
    const coupon = found.rows[0] ?? null;
    let used = 0;
    let usedByMember = 0;
    if (coupon) {
      // Paid redemptions plus orders still open with this coupon, so a limit is not oversold.
      const usage = await this.db.query<{ used: number; mine: number }>(
        `SELECT (SELECT count(*) FROM "CouponRedemptions" WHERE "couponId" = $1)::int
              + (SELECT count(*) FROM "PaymentOrders" WHERE "couponId" = $1 AND status = 'created' AND "createdAt" > $3)::int AS used,
                (SELECT count(*) FROM "CouponRedemptions" WHERE "couponId" = $1 AND "userId" = $2)::int
              + (SELECT count(*) FROM "PaymentOrders" WHERE "couponId" = $1 AND "userId" = $2 AND status = 'created' AND "createdAt" > $3)::int AS mine`,
        [coupon.id, userId, new Date(now.getTime() - ORDER_REUSE_MINUTES * 60_000)],
      );
      ({ used, mine: usedByMember } = usage.rows[0]);
    }
    const problem = couponProblem(coupon, { now, planCode, used, usedByMember });
    if (problem) throw new ApiException(HttpStatus.BAD_REQUEST, problem, COUPON_MESSAGES[problem]);
    return coupon as CouponRecord;
  }

  private async requireBillingEnabled(): Promise<void> {
    const enabled = await this.db.query<{ value: unknown }>(`SELECT value FROM "AppSettings" WHERE key = 'billing.enabled'`);
    if (enabled.rows[0]?.value !== true) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'BILLING_DISABLED', 'Paid plans are not available yet.');
    }
  }

  private async purchasablePrice(planPriceId: string, now: Date) {
    const price = await this.db.query<{
      id: string; planId: string; planCode: string; currency: string; amountMinor: number; taxIncluded: boolean; taxRate: string;
    }>(
      `SELECT pp.id, pp."planId", p.code AS "planCode", pp.currency, pp."amountMinor", pp."taxIncluded", pp."taxRate"::text AS "taxRate"
         FROM "PlanPrices" pp JOIN "Plans" p ON p.id = pp."planId"
        WHERE pp.id = $1 AND pp."isActive" AND p."isActive" AND pp."effectiveFrom" <= $2 AND p.code <> 'free'`,
      [planPriceId, now],
    );
    const chosen = price.rows[0];
    if (!chosen) throw new ApiException(HttpStatus.NOT_FOUND, 'PRICE_NOT_FOUND', 'That plan is not available.');
    return chosen;
  }

  /** What a coupon would take off this price, before any order is made. */
  async checkCoupon(userId: string, planPriceId: string, code: string) {
    const now = this.clock();
    await this.requireBillingEnabled();
    const chosen = await this.purchasablePrice(planPriceId, now);
    const coupon = await this.resolveCoupon(userId, chosen.planCode, code, now);
    const discountMinor = couponDiscount(coupon, chosen.amountMinor);
    const charge = computeCharge({ ...chosen, amountMinor: chosen.amountMinor - discountMinor });
    return { code: coupon.code, currency: chosen.currency, listMinor: computeCharge(chosen).amountMinor, discountMinor, ...charge };
  }

  async createOrder(userId: string, planPriceId: string, buyerGstin?: string, couponCode?: string): Promise<OrderTicket> {
    const provider = this.requireProvider();
    const now = this.clock();
    const enabled = await this.db.query<{ value: unknown }>(`SELECT value FROM "AppSettings" WHERE key = 'billing.enabled'`);
    if (enabled.rows[0]?.value !== true) {
      throw new ApiException(HttpStatus.FORBIDDEN, 'BILLING_DISABLED', 'Paid plans are not available yet.');
    }
    const price = await this.db.query<{
      id: string; planId: string; planCode: string; currency: string; amountMinor: number; taxIncluded: boolean; taxRate: string;
    }>(
      `SELECT pp.id, pp."planId", p.code AS "planCode", pp.currency, pp."amountMinor", pp."taxIncluded", pp."taxRate"::text AS "taxRate"
         FROM "PlanPrices" pp JOIN "Plans" p ON p.id = pp."planId"
        WHERE pp.id = $1 AND pp."isActive" AND p."isActive" AND pp."effectiveFrom" <= $2 AND p.code <> 'free'`,
      [planPriceId, now],
    );
    const chosen = price.rows[0];
    if (!chosen) throw new ApiException(HttpStatus.NOT_FOUND, 'PRICE_NOT_FOUND', 'That plan is not available.');
    const coupon = couponCode ? await this.resolveCoupon(userId, chosen.planCode, couponCode, now) : null;

    const reusable = await this.db.query<OrderRow>(
      `SELECT id, "providerOrderId", "amountMinor", currency FROM "PaymentOrders"
        WHERE "userId" = $1 AND "planPriceId" = $2 AND status = 'created' AND provider = $3 AND "createdAt" > $4
          AND "buyerGstin" IS NOT DISTINCT FROM $5 AND "couponId" IS NOT DISTINCT FROM $6
        ORDER BY "createdAt" DESC LIMIT 1`,
      [userId, planPriceId, provider.name, new Date(now.getTime() - ORDER_REUSE_MINUTES * 60_000), buyerGstin ?? null, coupon?.id ?? null],
    );
    if (reusable.rows[0]) return this.ticket(provider, reusable.rows[0], chosen.planCode);

    const recent = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "PaymentOrders" WHERE "userId" = $1 AND "createdAt" > $2`,
      [userId, new Date(now.getTime() - 60 * 60_000)],
    );
    if (recent.rows[0].n >= MAX_ORDERS_PER_HOUR) {
      throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', 'Too many checkout attempts. Please try again later.', null, { 'Retry-After': '3600' });
    }

    // Discounts come only from a coupon record, never from the client (spec/08 section 3.2).
    const discountMinor = coupon ? couponDiscount(coupon, chosen.amountMinor) : 0;
    const charge = computeCharge({ ...chosen, amountMinor: chosen.amountMinor - discountMinor });
    const orderId = randomUUID();
    let providerOrderId: string;
    try {
      ({ providerOrderId } = await provider.createOrder({
        amountMinor: charge.amountMinor,
        currency: chosen.currency,
        receipt: orderId.replace(/-/g, ''),
      }));
    } catch (error) {
      if (error instanceof PaymentProviderError) throw unavailable();
      throw error;
    }
    await this.db.query(
      `INSERT INTO "PaymentOrders"(id, "userId", "planId", "planPriceId", provider, "providerOrderId", currency, "baseMinor", "taxMinor", "amountMinor", receipt, "buyerGstin", "createdAt", "updatedAt", "couponId", "listMinor", "discountMinor")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13,$14,$15,$16)`,
      [orderId, userId, chosen.planId, planPriceId, provider.name, providerOrderId, chosen.currency, charge.baseMinor, charge.taxMinor, charge.amountMinor,
       orderId.replace(/-/g, ''), buyerGstin ?? null, now, coupon?.id ?? null, computeCharge(chosen).amountMinor, discountMinor],
    );
    return this.ticket(provider, { id: orderId, providerOrderId, amountMinor: charge.amountMinor, currency: chosen.currency }, chosen.planCode);
  }

  private ticket(
    provider: PaymentProvider,
    order: Pick<OrderRow, 'id' | 'providerOrderId' | 'amountMinor' | 'currency'>,
    planCode: string,
  ): OrderTicket {
    return {
      orderId: order.id,
      provider: provider.name,
      providerOrderId: order.providerOrderId,
      checkoutKey: provider.checkoutKey,
      amountMinor: order.amountMinor,
      currency: order.currency,
      planCode,
    };
  }

  /** The checkout widget's callback. Only a correctly signed callback for the member's own order settles it. */
  async verifyCheckout(userId: string, orderId: string, providerPaymentId: string, signature: string): Promise<Settlement> {
    const provider = this.requireProvider();
    const found = await this.db.query<OrderRow>(
      `SELECT id, "providerOrderId" FROM "PaymentOrders" WHERE id = $1 AND "userId" = $2 AND provider = $3`,
      [orderId, userId, provider.name],
    );
    const order = found.rows[0];
    if (!order) throw orderNotFound();
    if (!provider.verifyCheckoutSignature(order.providerOrderId, providerPaymentId, signature)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'PAYMENT_SIGNATURE_INVALID', 'We could not confirm this payment. If money was deducted it will be reconciled automatically.');
    }
    return this.db.transaction((client) => this.settle(client, order.id, { providerPaymentId, method: null, amountMinor: null }));
  }

  /** Development only (fake provider): a signed payment for the member's own open order. */
  async simulatePayment(userId: string, orderId: string, sign: (secret: string, payload: string) => string) {
    const found = await this.db.query(`SELECT "providerOrderId" FROM "PaymentOrders" WHERE id = $1 AND "userId" = $2`, [orderId, userId]);
    if (!found.rows[0]) throw orderNotFound();
    const providerPaymentId = `pay_fake_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    return { orderId, providerPaymentId, signature: sign(FAKE_PAYMENT_SECRET, `${found.rows[0].providerOrderId}|${providerPaymentId}`) };
  }

  async listOrders(userId: string) {
    const result = await this.db.query(
      `SELECT o.id, p.code AS "planCode", o.status, o."amountMinor", o.currency, o."createdAt", o."paidAt"
         FROM "PaymentOrders" o JOIN "Plans" p ON p.id = o."planId"
        WHERE o."userId" = $1 ORDER BY o."createdAt" DESC LIMIT 20`,
      [userId],
    );
    return { items: result.rows };
  }

  // ---------- settlement ----------

  /**
   * Marks an order paid and activates the membership, once. Locks the order so
   * concurrent callers queue; the second finds it paid and changes nothing.
   * `amountMinor` (when the source states it) must equal the order's amount.
   */
  private async settle(
    client: DatabaseClient,
    orderId: string,
    payment: { providerPaymentId: string; method: string | null; amountMinor: number | null },
  ): Promise<Settlement> {
    const now = this.clock();
    const locked = await client.query(
      `SELECT o.id, o."userId", o."planId", o."planPriceId", o.status, o."amountMinor", o."baseMinor", o."taxMinor", o.currency, o."buyerGstin", o."couponId", o."discountMinor",
              pp."durationDays", pp."taxRate"::text AS "taxRate", p.code AS "planCode", p.name->>'en' AS "planName"
         FROM "PaymentOrders" o
         JOIN "PlanPrices" pp ON pp.id = o."planPriceId"
         JOIN "Plans" p ON p.id = o."planId"
        WHERE o.id = $1 FOR UPDATE OF o`,
      [orderId],
    );
    const order = locked.rows[0] as
      | (OrderRow & { baseMinor: number; taxMinor: number; buyerGstin: string | null; durationDays: number; taxRate: string; planCode: string; planName: string })
      | undefined;
    if (!order) throw orderNotFound();
    if (payment.amountMinor !== null && payment.amountMinor !== order.amountMinor) {
      throw new ApiException(HttpStatus.CONFLICT, 'PAYMENT_AMOUNT_MISMATCH', 'The payment amount does not match the order.');
    }
    const existing = await client.query(
      `SELECT p.code AS "planCode", m."startsAt", m."endsAt" FROM "Memberships" m JOIN "Plans" p ON p.id = m."planId" WHERE m."paymentOrderId" = $1`,
      [orderId],
    );
    if (order.status === 'paid' && existing.rows[0]) {
      const m = existing.rows[0] as { planCode: string; startsAt: Date; endsAt: Date };
      return { status: 'paid', alreadyApplied: true, membership: { planCode: m.planCode, startsAt: m.startsAt.toISOString(), endsAt: m.endsAt.toISOString() } };
    }
    if (!order.userId) throw orderNotFound();

    await client.query(
      `INSERT INTO "Payments"("orderId", "providerPaymentId", status, "amountMinor", method, "createdAt")
       VALUES ($1,$2,'captured',$3,$4,$5)
       ON CONFLICT ("providerPaymentId") DO UPDATE SET status = 'captured'`,
      [orderId, payment.providerPaymentId, order.amountMinor, payment.method, now],
    );
    // One settlement per member at a time: two paid orders for the same plan must stack their days, not overlap.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`membership:${order.userId}`]);
    const running = await client.query(
      `SELECT max("endsAt") AS "endsAt" FROM "Memberships"
        WHERE "userId" = $1 AND "planId" = $2 AND status IN ('active','grace','cancelled') AND "endsAt" > $3`,
      [order.userId, order.planId, now],
    );
    const window = membershipWindow(now, order.durationDays, (running.rows[0]?.endsAt as Date | null | undefined) ?? null);
    await client.query(
      `INSERT INTO "Memberships"("userId", "planId", "planPriceId", source, status, "startsAt", "endsAt", "paymentOrderId", "createdAt", "updatedAt")
       VALUES ($1,$2,$3,'razorpay','active',$4,$5,$6,$7,$7)
       ON CONFLICT ("paymentOrderId") WHERE "paymentOrderId" IS NOT NULL DO NOTHING`,
      [order.userId, order.planId, order.planPriceId, window.startsAt, window.endsAt, orderId, now],
    );
    const withCoupon = order as unknown as { couponId: string | null; discountMinor: number };
    if (withCoupon.couponId) {
      // Serialises redemptions of one coupon. The member has already paid the discounted price, so this order is never
      // refused here; an over-limit redemption is logged for a human instead of taking money and giving nothing.
      await client.query('SELECT 1 FROM "Coupons" WHERE id = $1 FOR UPDATE', [withCoupon.couponId]);
      const limits = await client.query(
        `SELECT c."maxRedemptions", c."perUserLimit",
                (SELECT count(*) FROM "CouponRedemptions" WHERE "couponId" = c.id)::int AS used,
                (SELECT count(*) FROM "CouponRedemptions" WHERE "couponId" = c.id AND "userId" = $2)::int AS mine
           FROM "Coupons" c WHERE c.id = $1`,
        [withCoupon.couponId, order.userId],
      );
      const lim = limits.rows[0] as { maxRedemptions: number | null; perUserLimit: number | null; used: number; mine: number } | undefined;
      if (lim && ((lim.maxRedemptions !== null && lim.used >= lim.maxRedemptions) || (lim.perUserLimit !== null && lim.mine >= lim.perUserLimit))) {
        this.logger.warn(`Coupon ${withCoupon.couponId} is over its limit on paid order ${orderId}; settled anyway because the member already paid`);
      }
      await client.query(
        `INSERT INTO "CouponRedemptions"("couponId", "userId", "orderId", "discountMinor", "redeemedAt") VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT ("orderId") DO NOTHING`,
        [withCoupon.couponId, order.userId, orderId, withCoupon.discountMinor, now],
      );
    }
    await client.query(`UPDATE "PaymentOrders" SET status = 'paid', "paidAt" = COALESCE("paidAt", $2), "updatedAt" = $2 WHERE id = $1`, [orderId, now]);
    const created = await client.query(
      `SELECT "startsAt", "endsAt" FROM "Memberships" WHERE "paymentOrderId" = $1`,
      [orderId],
    );
    const row = created.rows[0] as { startsAt: Date; endsAt: Date };
    await this.issueInvoice(client, order, row.startsAt, row.endsAt, now);
    await this.notifications.emit(notificationEvents.membershipActivated(order.userId, orderId, order.planName, row.endsAt), client);
    return { status: 'paid', alreadyApplied: false, membership: { planCode: order.planCode, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() } };
  }

  /** One invoice per paid order, numbered without gaps per financial year, with seller and buyer details frozen on it. */
  private async issueInvoice(
    client: DatabaseClient,
    order: { id: string; userId: string | null; planCode: string; planName: string; currency: string; baseMinor: number; taxMinor: number; amountMinor: number; taxRate: string; buyerGstin: string | null },
    periodStart: Date,
    periodEnd: Date,
    now: Date,
  ): Promise<void> {
    const present = await client.query(`SELECT 1 FROM "Invoices" WHERE "orderId" = $1`, [order.id]);
    if (present.rows.length > 0) return;
    const fy = financialYearOf(now);
    const counter = await client.query(
      `INSERT INTO "InvoiceCounters"("financialYear", "lastNumber") VALUES ($1, 1)
       ON CONFLICT ("financialYear") DO UPDATE SET "lastNumber" = "InvoiceCounters"."lastNumber" + 1 RETURNING "lastNumber"`,
      [fy],
    );
    const buyer = await client.query(`SELECT name, email FROM "Users" WHERE id = $1`, [order.userId]);
    const seller = await client.query(`SELECT value FROM "AppSettings" WHERE key = 'billing.seller'`);
    await client.query(
      `INSERT INTO "Invoices"("orderId","userId","invoiceNumber","financialYear","issuedAt",currency,"baseMinor","taxMinor","amountMinor","taxRate",
                              "planCode","planName","periodStart","periodEnd","buyerName","buyerEmail","buyerGstin",seller)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb)`,
      [
        order.id, order.userId, formatInvoiceNumber(fy, counter.rows[0].lastNumber as number), fy, now, order.currency,
        order.baseMinor, order.taxMinor, order.amountMinor, order.taxRate, order.planCode, order.planName, periodStart, periodEnd,
        (buyer.rows[0]?.name as string | undefined) ?? 'Member', (buyer.rows[0]?.email as string | undefined) ?? '', order.buyerGstin,
        JSON.stringify(seller.rows[0]?.value ?? {}),
      ],
    );
  }

  async listInvoices(userId: string) {
    const result = await this.db.query(
      `SELECT id, "invoiceNumber", "issuedAt", "planName", "amountMinor", currency, "refundedMinor" FROM "Invoices" WHERE "userId" = $1 ORDER BY "issuedAt" DESC LIMIT 50`,
      [userId],
    );
    return { items: result.rows };
  }

  async getInvoice(userId: string, invoiceId: string) {
    const result = await this.db.query(
      `SELECT id, "invoiceNumber", "financialYear", "issuedAt", currency, "baseMinor", "taxMinor", "amountMinor", "taxRate"::text AS "taxRate",
              "planCode", "planName", "periodStart", "periodEnd", "buyerName", "buyerEmail", "buyerGstin", seller, "refundedMinor"
         FROM "Invoices" WHERE id = $1 AND "userId" = $2`,
      [invoiceId, userId],
    );
    if (!result.rows[0]) throw new ApiException(HttpStatus.NOT_FOUND, 'INVOICE_NOT_FOUND', 'That invoice does not exist.');
    return result.rows[0];
  }

  // ---------- membership lifecycle ----------

  /** The member's own paid membership: stop renewing, keep access to the end date. Idempotent. */
  async cancelMembership(userId: string): Promise<{ status: 'cancelled'; endsAt: string }> {
    const now = this.clock();
    const result = await this.db.query(
      `UPDATE "Memberships" SET status = 'cancelled', "autoRenew" = false, "cancelledAt" = COALESCE("cancelledAt", $2), "updatedAt" = $2
        WHERE "userId" = $1 AND source = 'razorpay' AND status IN ('active','grace','cancelled') AND "endsAt" > $2
        RETURNING "endsAt"`,
      [userId, now],
    );
    if (result.rows.length === 0) throw new ApiException(HttpStatus.NOT_FOUND, 'NO_ACTIVE_MEMBERSHIP', 'You do not have an active paid plan.');
    const endsAt = Math.max(...result.rows.map((row) => new Date(row.endsAt as Date).getTime()));
    return { status: 'cancelled', endsAt: new Date(endsAt).toISOString() };
  }

  /**
   * 3 days before, 1 day before and when a paid plan ends, unless the member has
   * already renewed. One notification per stage (idempotent), so a late or
   * repeated run never sends the same reminder twice.
   */
  async sendRenewalReminders(now: Date): Promise<number> {
    const due = await this.db.query(
      `SELECT m.id, m."userId", m."endsAt", p.name->>'en' AS "planName"
         FROM "Memberships" m JOIN "Plans" p ON p.id = m."planId"
        WHERE m.source = 'razorpay' AND m.status IN ('active','cancelled','expired')
          AND m."endsAt" > $1 AND m."endsAt" <= $2
          AND NOT EXISTS (SELECT 1 FROM "Memberships" later WHERE later."userId" = m."userId" AND later."planId" = m."planId"
                            AND later.status IN ('active','grace','cancelled') AND later."endsAt" > m."endsAt")
        ORDER BY m."endsAt" LIMIT 500`,
      [new Date(now.getTime() - 86_400_000), new Date(now.getTime() + 3 * 86_400_000)],
    );
    let sent = 0;
    for (const row of due.rows) {
      const endsAt = new Date(row.endsAt as Date);
      const msLeft = endsAt.getTime() - now.getTime();
      const stage = msLeft <= 0 ? 'expired' : msLeft <= 86_400_000 ? '1d' : '3d';
      const outcome = await this.notifications.emit(notificationEvents.membershipExpiring(row.userId as string, row.id as string, stage, row.planName as string, endsAt));
      if (outcome.created) sent++;
    }
    return sent;
  }

  // ---------- webhooks ----------

  /**
   * A signed provider event. The event row and its effects commit together, so a
   * failure leaves nothing recorded and the provider's retry is processed.
   */
  async handleWebhook(rawBody: Buffer, signature: string | undefined, eventIdHeader: string | undefined): Promise<{ outcome: string }> {
    const provider = this.requireProvider();
    if (!signature || !provider.verifyWebhookSignature(rawBody, signature)) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'The webhook signature is not valid.');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'Request validation failed.');
    }
    const event = parseWebhookEvent(parsed);
    if (!event) throw new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'Request validation failed.');
    // The signature covers the body only, so the dedupe key is derived from the body: a replayed body cannot dodge it
    // with a new X-Razorpay-Event-Id header. (The header is still accepted by the controller, but not used.)
    void eventIdHeader;
    const eventId = createHash('sha256').update(rawBody).digest('hex');

    return this.db.transaction(async (client) => {
      const recorded = await client.query(
        `INSERT INTO "PaymentWebhookEvents"(provider, "eventId", "eventType", outcome, "receivedAt")
         VALUES ($1,$2,$3,'pending',$4) ON CONFLICT (provider, "eventId") DO NOTHING RETURNING id`,
        [provider.name, eventId, event.eventType.slice(0, 64), this.clock()],
      );
      if (recorded.rows.length === 0) return { outcome: 'duplicate' };

      const outcome = await this.applyEvent(client, provider, event);
      await client.query(`UPDATE "PaymentWebhookEvents" SET outcome = $3 WHERE provider = $1 AND "eventId" = $2`, [provider.name, eventId, outcome]);
      return { outcome };
    });
  }

  private async applyEvent(client: DatabaseClient, provider: PaymentProvider, event: NonNullable<ReturnType<typeof parseWebhookEvent>>): Promise<string> {
    if (event.eventType === 'refund.processed' && event.refund) {
      const result = await this.refunds.handleProviderRefund(client, event.refund);
      if (result === 'unknown_order') {
        // The payment may not be recorded yet (events can arrive out of order). Failing rolls the event row back, so the
        // provider's retry is processed later instead of being treated as a duplicate.
        throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'WEBHOOK_RETRY_LATER', 'The payment for this refund is not recorded yet. Please retry.');
      }
      return result;
    }
    const relevant = ['payment.captured', 'order.paid', 'payment.failed'];
    if (!relevant.includes(event.eventType) || !event.providerOrderId || !event.payment) return 'ignored';

    const found = await client.query(
      `SELECT id, "userId", status, "amountMinor" FROM "PaymentOrders" WHERE provider = $1 AND "providerOrderId" = $2`,
      [provider.name, event.providerOrderId],
    );
    const order = found.rows[0] as Pick<OrderRow, 'id' | 'userId' | 'status' | 'amountMinor'> | undefined;
    if (!order) return 'unknown_order';

    if (event.eventType === 'payment.failed') {
      await client.query(
        `INSERT INTO "Payments"("orderId", "providerPaymentId", status, "amountMinor", method, "createdAt")
         VALUES ($1,$2,'failed',$3,$4,$5) ON CONFLICT ("providerPaymentId") DO NOTHING`,
        [order.id, event.payment.providerPaymentId, event.payment.amountMinor, event.payment.method, this.clock()],
      );
      const moved = await client.query(`UPDATE "PaymentOrders" SET status = 'failed', "updatedAt" = $2 WHERE id = $1 AND status = 'created' RETURNING id`, [order.id, this.clock()]);
      if (order.userId && moved.rows.length > 0) {
        await this.notifications.emit(notificationEvents.paymentFailed(order.userId, event.payment.providerPaymentId), client);
      }
      return 'failed_recorded';
    }
    if (event.payment.amountMinor !== order.amountMinor) {
      // Money moved but not the amount we asked for: never activate on it; a human reviews the order.
      this.logger.warn(`Webhook amount mismatch on order ${order.id}`);
      return 'amount_mismatch';
    }
    const settled = await this.settle(client, order.id, { ...event.payment, amountMinor: event.payment.amountMinor });
    return settled.alreadyApplied ? 'already_paid' : 'paid';
  }

  // ---------- reconciliation ----------

  /**
   * Finds orders still unpaid here and asks the provider what happened, so a
   * lost callback and a lost webhook cannot leave a paying member without
   * access. Unpaid orders past the expiry window are closed.
   */
  async reconcile(): Promise<ReconcileResult> {
    const provider = this.requireProvider();
    const now = this.clock();
    const open = await this.db.query<OrderRow>(
      `SELECT id, "providerOrderId", status, "amountMinor", "createdAt" FROM "PaymentOrders"
        WHERE provider = $1 AND status IN ('created','failed') AND "createdAt" < $2 AND "createdAt" > $3
        ORDER BY "createdAt" LIMIT ${RECONCILE_BATCH}`,
      [provider.name, new Date(now.getTime() - RECONCILE_AFTER_MINUTES * 60_000), new Date(now.getTime() - RECONCILE_WINDOW_DAYS * 86_400_000)],
    );
    const result: ReconcileResult = { checked: open.rows.length, settled: 0, expired: 0, membershipsExpired: 0, remindersSent: 0, errors: 0 };
    for (const order of open.rows) {
      try {
        const payments = await provider.fetchOrderPayments(order.providerOrderId);
        const paid = payments.find((p) => p.status === 'captured' && p.amountMinor === order.amountMinor);
        if (paid) {
          await this.db.transaction((client) => this.settle(client, order.id, paid));
          result.settled++;
        } else if (order.status === 'created' && order.createdAt.getTime() < now.getTime() - ORDER_EXPIRES_HOURS * 3_600_000) {
          await this.db.query(`UPDATE "PaymentOrders" SET status = 'expired', "updatedAt" = $2 WHERE id = $1 AND status = 'created'`, [order.id, now]);
          result.expired++;
        }
      } catch (error) {
        result.errors++;
        this.logger.warn(`Reconciliation failed for order ${order.id}: ${error instanceof Error ? error.message : 'unknown'}`);
      }
    }
    // Access already ends at endsAt (resolved per request); this keeps the stored status honest for reports and renewals.
    const ended = await this.db.query(
      `UPDATE "Memberships" SET status = 'expired', "updatedAt" = $1 WHERE status IN ('active','grace','cancelled') AND "endsAt" <= $1`,
      [now],
    );
    result.membershipsExpired = ended.rowCount ?? 0;
    result.remindersSent = await this.sendRenewalReminders(now);
    return result;
  }
}
