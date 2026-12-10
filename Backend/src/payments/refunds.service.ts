import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import { DatabaseService } from '../database/database.service';
import type { DatabaseClient } from '../database/database.types';
import type { AuditTrail } from '../entitlements/entitlement.types';
import { notificationEvents } from '../notifications/notification-events';
import { NotificationsService, type NotificationEmitter } from '../notifications/notifications.service';
import { formatMoney, refundableMinor, type WebhookRefund } from './payment-rules';
import { PAYMENT_PROVIDER, PAYMENTS_CLOCK, PaymentProviderError, type PaymentProvider } from './payments.types';

export interface RefundResult {
  refundId: string;
  amountMinor: number;
  currency: string;
  /** True when the whole payment is refunded and the plan was revoked. */
  planRevoked: boolean;
}

interface LockedOrder {
  id: string;
  userId: string | null;
  status: string;
  amountMinor: number;
  currency: string;
}

const orderNotFound = () => new ApiException(HttpStatus.NOT_FOUND, 'ORDER_NOT_FOUND', 'That order does not exist.');

/**
 * Refunds, from an admin (calls the gateway) or from a gateway event (the
 * dashboard or a webhook). A refund can never exceed what was paid, counting
 * refunds in flight; a full refund revokes the plan at once (spec/08 4.3).
 */
@Injectable()
export class RefundsService {
  constructor(
    private readonly db: DatabaseService,
    @Optional() @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
    @Inject(PAYMENTS_CLOCK) private readonly clock: () => Date,
    @Inject(NotificationsService) private readonly notifications: NotificationEmitter,
  ) {}

  /** Admin-initiated. The gateway call sits between two short transactions, never inside one. */
  async issue(adminId: string, orderId: string, amountMinor: number | undefined, reason: string, audit: AuditTrail): Promise<RefundResult> {
    if (!this.provider) {
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_UNAVAILABLE', 'Payments are not available right now.');
    }
    const provider = this.provider;
    const reserved = await this.db.transaction(async (client) => {
      const order = await this.lockOrder(client, orderId);
      if (order.status !== 'paid') throw new ApiException(HttpStatus.CONFLICT, 'ORDER_NOT_PAID', 'Only a paid order can be refunded.');
      const payment = await client.query(
        `SELECT "providerPaymentId" FROM "Payments" WHERE "orderId" = $1 AND status = 'captured' ORDER BY "createdAt" DESC LIMIT 1`,
        [orderId],
      );
      if (!payment.rows[0]) throw new ApiException(HttpStatus.CONFLICT, 'ORDER_NOT_PAID', 'Only a paid order can be refunded.');
      const remaining = refundableMinor(order.amountMinor, await this.committed(client, orderId));
      const amount = amountMinor ?? remaining;
      if (amount <= 0 || amount > remaining) {
        throw new ApiException(HttpStatus.CONFLICT, 'REFUND_EXCEEDS_PAID', 'That is more than is left to refund on this order.', { refundableMinor: remaining });
      }
      const created = await client.query(
        `INSERT INTO "Refunds"("orderId", "amountMinor", status, reason, "createdBy", "createdAt") VALUES ($1,$2,'pending',$3,$4,$5) RETURNING id`,
        [orderId, amount, reason, adminId, this.clock()],
      );
      return { refundId: created.rows[0].id as string, amount, providerPaymentId: payment.rows[0].providerPaymentId as string, currency: order.currency };
    });

    let providerRefundId: string;
    try {
      ({ providerRefundId } = await provider.refund(reserved.providerPaymentId, reserved.amount, reason));
    } catch (error) {
      if (error instanceof PaymentProviderError && error.outcomeUnknown) {
        // The gateway may have accepted the refund. Leave it pending (it still counts against the paid amount, so no
        // second refund can be started) and let the refund.processed event settle it.
        await this.db.query(
          `INSERT INTO "AdminAuditLog"("adminId", action, notes, "requestId", "ipAddress", "userAgent", "createdAt") VALUES ($1,'PAYMENT_REFUND_UNCERTAIN',$2,$3,$4,$5,$6)`,
          [adminId, `order=${orderId} amount=${reserved.amount}`, audit.requestId, audit.ip, audit.userAgent, this.clock()],
        );
        throw new ApiException(HttpStatus.ACCEPTED, 'REFUND_PENDING', 'The payment gateway did not answer in time. The refund may still go through and will be applied when the gateway confirms it. Do not retry.');
      }
      await this.db.query(`UPDATE "Refunds" SET status = 'failed' WHERE id = $1 AND status = 'pending'`, [reserved.refundId]);
      await this.db.query(
        `INSERT INTO "AdminAuditLog"("adminId", action, notes, "requestId", "ipAddress", "userAgent", "createdAt") VALUES ($1,'PAYMENT_REFUND_FAILED',$2,$3,$4,$5,$6)`,
        [adminId, `order=${orderId} amount=${reserved.amount}`, audit.requestId, audit.ip, audit.userAgent, this.clock()],
      );
      if (error instanceof PaymentProviderError) {
        throw new ApiException(HttpStatus.BAD_GATEWAY, 'REFUND_FAILED', 'The payment gateway did not complete the refund. Nothing was changed; you can try again.');
      }
      throw error;
    }

    const planRevoked = await this.db.transaction(async (client) => {
      const revoked = await this.finalize(client, reserved.refundId, orderId, providerRefundId);
      await client.query(
        `INSERT INTO "AdminAuditLog"("adminId", action, notes, "requestId", "ipAddress", "userAgent", "createdAt") VALUES ($1,'PAYMENT_REFUNDED',$2,$3,$4,$5,$6)`,
        [adminId, `order=${orderId} amount=${reserved.amount} reason=${reason}`.slice(0, 1000), audit.requestId, audit.ip, audit.userAgent, this.clock()],
      );
      return revoked;
    });
    return { refundId: reserved.refundId, amountMinor: reserved.amount, currency: reserved.currency, planRevoked };
  }

  /**
   * A `refund.processed` event. A refund our own admin flow started is
   * recognised (by id, or as the one pending refund of that amount on the
   * order) so it is never counted twice; a refund made in the gateway dashboard
   * is recorded and applied here.
   */
  async handleProviderRefund(client: DatabaseClient, refund: WebhookRefund): Promise<string> {
    const known = await client.query(`SELECT id, "orderId", status FROM "Refunds" WHERE "providerRefundId" = $1`, [refund.providerRefundId]);
    if (known.rows[0]) {
      if (known.rows[0].status === 'processed') return 'refund_already_applied';
      await this.finalize(client, known.rows[0].id as string, known.rows[0].orderId as string, refund.providerRefundId);
      return 'refund_applied';
    }
    const order = await client.query(`SELECT "orderId" FROM "Payments" WHERE "providerPaymentId" = $1`, [refund.providerPaymentId]);
    if (!order.rows[0]) return 'unknown_order';
    const orderId = order.rows[0].orderId as string;
    const locked = await this.lockOrder(client, orderId);

    const pending = await client.query(
      `SELECT id FROM "Refunds" WHERE "orderId" = $1 AND status = 'pending' AND "providerRefundId" IS NULL AND "amountMinor" = $2 ORDER BY "createdAt" LIMIT 1`,
      [orderId, refund.amountMinor],
    );
    if (pending.rows[0]) {
      await this.finalize(client, pending.rows[0].id as string, orderId, refund.providerRefundId);
      return 'refund_applied';
    }
    if (refund.amountMinor > refundableMinor(locked.amountMinor, await this.committed(client, orderId))) return 'refund_exceeds_paid';
    const created = await client.query(
      `INSERT INTO "Refunds"("orderId", "amountMinor", status, reason, "createdAt") VALUES ($1,$2,'pending','Issued in the payment dashboard',$3) RETURNING id`,
      [orderId, refund.amountMinor, this.clock()],
    );
    await this.finalize(client, created.rows[0].id as string, orderId, refund.providerRefundId);
    return 'refund_applied';
  }

  private async lockOrder(client: DatabaseClient, orderId: string): Promise<LockedOrder> {
    const result = await client.query(`SELECT id, "userId", status, "amountMinor", currency FROM "PaymentOrders" WHERE id = $1 FOR UPDATE`, [orderId]);
    if (!result.rows[0]) throw orderNotFound();
    return result.rows[0] as LockedOrder;
  }

  /** Refunds that count against the paid amount: processed and still in flight. */
  private async committed(client: DatabaseClient, orderId: string): Promise<number> {
    const result = await client.query(`SELECT COALESCE(sum("amountMinor"), 0)::int AS total FROM "Refunds" WHERE "orderId" = $1 AND status IN ('pending','processed')`, [orderId]);
    return result.rows[0].total as number;
  }

  /** Marks one refund processed and applies its effects exactly once. Returns true when it revoked the plan. */
  private async finalize(client: DatabaseClient, refundId: string, orderId: string, providerRefundId: string): Promise<boolean> {
    const now = this.clock();
    const order = await this.lockOrder(client, orderId);
    const updated = await client.query(
      `UPDATE "Refunds" SET status = 'processed', "providerRefundId" = $2, "processedAt" = $3 WHERE id = $1 AND status <> 'processed' RETURNING "amountMinor"`,
      [refundId, providerRefundId, now],
    );
    if (!updated.rows[0]) return false;
    const amount = updated.rows[0].amountMinor as number;
    await client.query(`UPDATE "Invoices" SET "refundedMinor" = "refundedMinor" + $2 WHERE "orderId" = $1`, [orderId, amount]);
    const processed = await client.query(`SELECT COALESCE(sum("amountMinor"), 0)::int AS total FROM "Refunds" WHERE "orderId" = $1 AND status = 'processed'`, [orderId]);
    const full = (processed.rows[0].total as number) >= order.amountMinor;
    if (full) {
      await client.query(`UPDATE "Memberships" SET status = 'refunded', "autoRenew" = false, "updatedAt" = $2 WHERE "paymentOrderId" = $1`, [orderId, now]);
    }
    if (order.userId) {
      await this.notifications.emit(notificationEvents.refundIssued(order.userId, refundId, formatMoney(amount, order.currency)), client);
    }
    return full;
  }
}
