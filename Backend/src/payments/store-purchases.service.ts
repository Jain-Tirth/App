import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { bearerValue, effectOf, parseStoreEvent, type StoreEvent } from './store-purchase-rules';
import { PAYMENTS_CLOCK } from './payments.types';

const sha = (value: string) => createHash('sha256').update(value).digest();

/**
 * Purchases made in the App Store or Google Play, reported by RevenueCat. The phone app sets RevenueCat's app user id to
 * the member id, so "restore purchases" is automatic: whoever signs in with the account has the membership the stores
 * reported for it. The store, not this API, takes the money; here a purchase only becomes (or changes) a Membership.
 * Authenticated by a shared secret in the Authorization header; off (404) until REVENUECAT_WEBHOOK_SECRET is set.
 */
@Injectable()
export class StorePurchasesService {
  private readonly logger = new Logger(StorePurchasesService.name);

  constructor(
    private readonly db: DatabaseService,
    @Inject(PAYMENTS_CLOCK) private readonly clock: () => Date,
  ) {}

  async handle(body: unknown, authorization: string | undefined): Promise<{ outcome: string }> {
    const secret = env.payments.revenueCatWebhookSecret;
    if (!secret) throw new NotFoundException();
    if (!timingSafeEqual(sha(bearerValue(authorization)), sha(secret))) {
      throw new ApiException(HttpStatus.UNAUTHORIZED, 'WEBHOOK_SIGNATURE_INVALID', 'The webhook credentials are not valid.');
    }
    const event = parseStoreEvent(body);
    if (!event) throw new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'Request validation failed.');

    return this.db.transaction(async (client) => {
      const recorded = await client.query(
        `INSERT INTO "PaymentWebhookEvents"(provider, "eventId", "eventType", outcome, "receivedAt")
         VALUES ('revenuecat',$1,$2,'pending',$3) ON CONFLICT (provider, "eventId") DO NOTHING RETURNING id`,
        [event.id, event.type.slice(0, 64), this.clock()],
      );
      if (recorded.rows.length === 0) return { outcome: 'duplicate' };
      const outcome = await this.apply(client, event);
      await client.query(`UPDATE "PaymentWebhookEvents" SET outcome = $2 WHERE provider = 'revenuecat' AND "eventId" = $1`, [event.id, outcome]);
      return { outcome };
    });
  }

  private async apply(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }, event: StoreEvent): Promise<string> {
    const effect = effectOf(event);
    if (effect === 'ignore') return 'ignored';
    if (!event.store || !event.productId || !event.subscriptionId) return 'incomplete';

    const member = await client.query(`SELECT id FROM "Users" WHERE id = ANY($1::uuid[]) AND role = 'user' LIMIT 1`, [event.userCandidates]);
    const userId = member.rows[0]?.id as string | undefined;
    if (!userId) return 'unknown_user';

    const price = await client.query(
      `SELECT id, "planId", "durationDays" FROM "PlanPrices" WHERE provider = $1 AND "providerPriceId" = $2 ORDER BY "createdAt" DESC LIMIT 1`,
      [event.store, event.productId],
    );
    const plan = price.rows[0] as { id: string; planId: string; durationDays: number } | undefined;
    if (!plan) {
      // A product the store sells that no plan price points to is a set-up gap for a human, not something to retry.
      this.logger.warn(`Store event ${event.id}: no plan price for ${event.store} product ${event.productId}`);
      return 'unknown_product';
    }

    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`membership:${userId}`]);
    const existing = (
      await client.query(`SELECT id, "providerEventAt" FROM "Memberships" WHERE source = $1 AND "providerSubscriptionId" = $2 FOR UPDATE`, [event.store, event.subscriptionId])
    ).rows[0] as { id: string; providerEventAt: Date | null } | undefined;
    // Events can arrive out of order; one older than what is already applied must not undo it.
    if (existing?.providerEventAt && existing.providerEventAt.getTime() > event.eventAt.getTime()) return 'stale';

    const now = this.clock();
    if (effect === 'activate') {
      const startsAt = event.purchasedAt ?? event.eventAt;
      const endsAt = event.expiresAt ?? new Date(startsAt.getTime() + plan.durationDays * 86_400_000);
      if (endsAt.getTime() <= startsAt.getTime()) return 'ignored';
      const status = endsAt.getTime() <= now.getTime() ? 'expired' : 'active';
      const autoRenew = event.type !== 'NON_RENEWING_PURCHASE';
      if (existing) {
        await client.query(
          `UPDATE "Memberships" SET "planId" = $2, "planPriceId" = $3, status = $4, "endsAt" = $5, "autoRenew" = $6, "providerEventAt" = $7, "updatedAt" = $8 WHERE id = $1`,
          [existing.id, plan.planId, plan.id, status, endsAt, autoRenew, event.eventAt, now],
        );
        return 'updated';
      }
      await client.query(
        `INSERT INTO "Memberships"("userId", "planId", "planPriceId", source, status, "startsAt", "endsAt", "autoRenew", "providerSubscriptionId", "providerEventAt", "createdAt", "updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)`,
        [userId, plan.planId, plan.id, event.store, status, startsAt, endsAt, autoRenew, event.subscriptionId, event.eventAt, now],
      );
      return 'activated';
    }

    if (!existing) {
      // A cancellation or expiry for a purchase we have not seen yet: failing rolls the event row back so the retry is processed later.
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'WEBHOOK_RETRY_LATER', 'The purchase for this event is not recorded yet. Please retry.');
    }
    if (effect === 'cancel') {
      await client.query(`UPDATE "Memberships" SET status = 'cancelled', "autoRenew" = false, "cancelledAt" = COALESCE("cancelledAt", $2), "providerEventAt" = $3, "updatedAt" = $2 WHERE id = $1`, [existing.id, now, event.eventAt]);
      return 'cancelled';
    }
    if (effect === 'refund') {
      await client.query(`UPDATE "Memberships" SET status = 'refunded', "autoRenew" = false, "providerEventAt" = $3, "updatedAt" = $2 WHERE id = $1`, [existing.id, now, event.eventAt]);
      return 'refunded';
    }
    if (effect === 'expire') {
      await client.query(`UPDATE "Memberships" SET status = 'expired', "autoRenew" = false, "providerEventAt" = $3, "updatedAt" = $2 WHERE id = $1`, [existing.id, now, event.eventAt]);
      return 'expired';
    }
    // grace: a failed renewal payment; access continues while the store retries.
    await client.query(
      `UPDATE "Memberships" SET status = 'grace', "endsAt" = GREATEST("endsAt", COALESCE($4::timestamptz, "endsAt")), "providerEventAt" = $3, "updatedAt" = $2 WHERE id = $1`,
      [existing.id, now, event.eventAt, event.gracePeriodEndsAt],
    );
    return 'grace';
  }
}
