import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { ApiException } from '../common/api-error';
import { FakePaymentProvider } from './fake-payment.provider';
import { NotificationsService } from '../notifications/notifications.service';
import { PostgresNotificationsRepository } from '../notifications/postgres-notifications.repository';
import { MAX_ORDERS_PER_HOUR, ORDER_EXPIRES_HOURS, PaymentsService } from './payments.service';
import { RefundsService } from './refunds.service';

/** Real database prepared by `npm run test:env`. */
const pool = new Pool({ connectionString: 'postgresql://postgres:postgres@localhost:5428/dhobi_matrimony_test' });
const db = {
  query: (sql: string, params?: any[]) => pool.query(sql, params),
  transaction: async (callback: (client: any) => Promise<any>) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },
};

let now = new Date();
const provider = new FakePaymentProvider();
const notifications = new NotificationsService(new PostgresNotificationsRepository(db as any), () => now);
const refunds = new RefundsService(db as any, provider, () => now, notifications);
const service = new PaymentsService(db as any, provider, () => now, notifications, refunds);
const tag = randomBytes(4).toString('hex');
const users: string[] = [];
let priceId = '';
let billingBefore: unknown = false;
let priceBefore = false;

async function member(): Promise<string> {
  const digits = String(parseInt(randomBytes(4).toString('hex'), 16) % 1e9).padStart(9, '0');
  const result = await pool.query(
    `INSERT INTO "Users" ("name", "email", "passwordHash", "mobile", "mobileVerified", "gender", "accountStatus")
     VALUES ('Pay Member', $1, 'x', $2, true, 'male', 'active') RETURNING "id"`,
    [`pay-${tag}-${users.length}@itest.example`, `7${digits.slice(0, 8)}${users.length}${tag.length}`.slice(0, 10)],
  );
  users.push(result.rows[0].id);
  return result.rows[0].id;
}

beforeAll(async () => {
  billingBefore = (await pool.query(`SELECT value FROM "AppSettings" WHERE key = 'billing.enabled'`)).rows[0]?.value ?? false;
  await pool.query(`INSERT INTO "AppSettings"(key, value) VALUES ('billing.enabled', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = 'true'::jsonb`);
  const price = (await pool.query(`SELECT pp.id, pp."isActive" FROM "PlanPrices" pp JOIN "Plans" p ON p.id = pp."planId" WHERE p.code = 'prime' AND pp."durationDays" = 30`)).rows[0];
  priceId = price.id;
  priceBefore = price.isActive;
  await pool.query(`UPDATE "PlanPrices" SET "isActive" = true WHERE id = $1`, [priceId]);
});

afterAll(async () => {
  await pool.query(`UPDATE "AppSettings" SET value = $1::jsonb WHERE key = 'billing.enabled'`, [JSON.stringify(billingBefore)]);
  await pool.query(`UPDATE "PlanPrices" SET "isActive" = $2 WHERE id = $1`, [priceId, priceBefore]);
  await pool.query(`DELETE FROM "PaymentWebhookEvents" WHERE "eventId" = $1`, [`evt-half-${tag}`]);
  await pool.query(`DELETE FROM "AdminAuditLog" WHERE "adminId" = ANY($1::uuid[])`, [users]);
  await pool.query(`DELETE FROM "PaymentOrders" WHERE "userId" = ANY($1::uuid[])`, [users]);
  await pool.query(`DELETE FROM "Users" WHERE id = ANY($1::uuid[])`, [users]);
  await pool.end();
});

const sign = (order: { providerOrderId: string }, paymentId: string) =>
  createHmac('sha256', 'fake-payment-secret').update(`${order.providerOrderId}|${paymentId}`).digest('hex');

describe('payments against PostgreSQL', () => {
  it('a checkout callback and a webhook racing for the same order activate exactly one membership', async () => {
    const userId = await member();
    const order = await service.createOrder(userId, priceId);
    const raw = Buffer.from(
      JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_race', order_id: order.providerOrderId, amount: order.amountMinor, status: 'captured' } } } }),
    );
    const sig = createHmac('sha256', 'fake-payment-secret').update(raw).digest('hex');
    const results = await Promise.allSettled([
      service.verifyCheckout(userId, order.orderId, 'pay_race', sign(order, 'pay_race')),
      service.handleWebhook(raw, sig, randomUUID()),
      service.verifyCheckout(userId, order.orderId, 'pay_race', sign(order, 'pay_race')),
      service.handleWebhook(raw, sig, randomUUID()),
    ]);
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const memberships = await pool.query(`SELECT count(*)::int n FROM "Memberships" WHERE "userId" = $1`, [userId]);
    const payments = await pool.query(`SELECT count(*)::int n FROM "Payments" WHERE "orderId" = $1`, [order.orderId]);
    expect(memberships.rows[0].n).toBe(1);
    expect(payments.rows[0].n).toBe(1);
  });

  it('a webhook that fails midway leaves no event record, so the retry is processed', async () => {
    const userId = await member();
    const order = await service.createOrder(userId, priceId);
    await pool.query(`UPDATE "PaymentOrders" SET "userId" = NULL WHERE id = $1`, [order.orderId]);
    const raw = Buffer.from(
      JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_half', order_id: order.providerOrderId, amount: order.amountMinor, status: 'captured' } } } }),
    );
    const sig = createHmac('sha256', 'fake-payment-secret').update(raw).digest('hex');
    await expect(service.handleWebhook(raw, sig, `evt-half-${tag}`)).rejects.toBeInstanceOf(ApiException);
    const recorded = await pool.query(`SELECT count(*)::int n FROM "PaymentWebhookEvents" WHERE "eventId" = $1`, [`evt-half-${tag}`]);
    expect(recorded.rows[0].n).toBe(0);
    await pool.query(`UPDATE "PaymentOrders" SET "userId" = $2 WHERE id = $1`, [order.orderId, userId]);
    await expect(service.handleWebhook(raw, sig, `evt-half-${tag}`)).resolves.toEqual({ outcome: 'paid' });
  });

  it('reconciliation settles an order the provider says was paid, and only that one', async () => {
    const paidUser = await member();
    const unpaidUser = await member();
    const paid = await service.createOrder(paidUser, priceId);
    const unpaid = await service.createOrder(unpaidUser, priceId);
    provider.captured.set(paid.providerOrderId, [{ providerPaymentId: 'pay_lost_callback', status: 'captured', amountMinor: paid.amountMinor, method: 'card' }]);

    now = new Date(now.getTime() + 3 * 60_000);
    const early = await service.reconcile();
    expect(early.settled).toBe(0); // inside the grace period the member may still be paying

    now = new Date(now.getTime() + 20 * 60_000);
    const result = await service.reconcile();
    expect(result.settled).toBeGreaterThanOrEqual(1);
    expect((await pool.query(`SELECT count(*)::int n FROM "Memberships" WHERE "userId" = $1`, [paidUser])).rows[0].n).toBe(1);
    expect((await pool.query(`SELECT count(*)::int n FROM "Memberships" WHERE "userId" = $1`, [unpaidUser])).rows[0].n).toBe(0);
    expect((await pool.query(`SELECT status FROM "PaymentOrders" WHERE id = $1`, [unpaid.orderId])).rows[0].status).toBe('created');

    await service.reconcile();
    expect((await pool.query(`SELECT count(*)::int n FROM "Memberships" WHERE "userId" = $1`, [paidUser])).rows[0].n).toBe(1);
  });

  it('reconciliation ignores a captured payment of the wrong amount and expires stale unpaid orders', async () => {
    const wrongUser = await member();
    const staleUser = await member();
    const wrong = await service.createOrder(wrongUser, priceId);
    const stale = await service.createOrder(staleUser, priceId);
    provider.captured.set(wrong.providerOrderId, [{ providerPaymentId: 'pay_short', status: 'captured', amountMinor: 100, method: 'upi' }]);

    now = new Date(now.getTime() + (ORDER_EXPIRES_HOURS + 1) * 3_600_000);
    await pool.query(`UPDATE "PaymentOrders" SET "createdAt" = $2 WHERE id = ANY($1::uuid[])`, [[wrong.orderId, stale.orderId], new Date(now.getTime() - (ORDER_EXPIRES_HOURS + 1) * 3_600_000)]);
    const result = await service.reconcile();
    expect(result.expired).toBeGreaterThanOrEqual(1);
    expect((await pool.query(`SELECT count(*)::int n FROM "Memberships" WHERE "userId" = $1`, [wrongUser])).rows[0].n).toBe(0);
    expect((await pool.query(`SELECT status FROM "PaymentOrders" WHERE id = $1`, [stale.orderId])).rows[0].status).toBe('expired');
  });

  it('reconciliation marks ended memberships expired and leaves running ones alone', async () => {
    const endedUser = await member();
    const runningUser = await member();
    const plan = (await pool.query(`SELECT id FROM "Plans" WHERE code = 'prime'`)).rows[0].id;
    for (const [user, ends] of [[endedUser, new Date(now.getTime() - 60_000)], [runningUser, new Date(now.getTime() + 86_400_000)]] as const) {
      await pool.query(
        `INSERT INTO "Memberships"("userId","planId",source,status,"startsAt","endsAt") VALUES ($1,$2,'adminGrant','active',$3,$4)`,
        [user, plan, new Date(now.getTime() - 40 * 86_400_000), ends],
      );
    }
    const result = await service.reconcile();
    expect(result.membershipsExpired).toBeGreaterThanOrEqual(1);
    const status = async (user: string) => (await pool.query(`SELECT status FROM "Memberships" WHERE "userId" = $1`, [user])).rows[0].status;
    expect(await status(endedUser)).toBe('expired');
    expect(await status(runningUser)).toBe('active');
  });

  async function paidOrder() {
    const userId = await member();
    const order = await service.createOrder(userId, priceId);
    const paymentId = `pay_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    await service.verifyCheckout(userId, order.orderId, paymentId, sign(order, paymentId));
    return { userId, order, paymentId };
  }
  const audit = { requestId: 'itest', ip: null, userAgent: null };
  let adminId = '';

  it('a refund the gateway rejects changes nothing and can be retried', async () => {
    adminId = await member();
    const { userId, order } = await paidOrder();
    provider.failNextRefund = true;
    await expect(refunds.issue(adminId, order.orderId, undefined, 'gateway down test', audit)).rejects.toMatchObject({ status: 502, code: 'REFUND_FAILED' });
    expect((await pool.query(`SELECT status FROM "Memberships" WHERE "userId" = $1`, [userId])).rows[0].status).toBe('active');
    expect((await pool.query(`SELECT status FROM "Refunds" WHERE "orderId" = $1`, [order.orderId])).rows.map((r) => r.status)).toEqual(['failed']);
    const retry = await refunds.issue(adminId, order.orderId, undefined, 'gateway back up', audit);
    expect(retry.planRevoked).toBe(true);
    expect((await pool.query(`SELECT status FROM "Memberships" WHERE "userId" = $1`, [userId])).rows[0].status).toBe('refunded');
  });

  it('the gateway webhook for an admin refund is not counted a second time', async () => {
    adminId = adminId || (await member());
    const { order, paymentId } = await paidOrder();
    // The admin flow reserved a refund; the gateway's event arrives before the admin flow finalises it.
    await pool.query(`INSERT INTO "Refunds"("orderId","amountMinor",status,reason,"createdBy") VALUES ($1, 10000, 'pending', 'admin started', $2)`, [order.orderId, adminId]);
    const raw = Buffer.from(JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { id: `rfnd_${tag}_race`, payment_id: paymentId, amount: 10000 } } } }));
    const sig = createHmac('sha256', 'fake-payment-secret').update(raw).digest('hex');
    await expect(service.handleWebhook(raw, sig, randomUUID())).resolves.toEqual({ outcome: 'refund_applied' });
    const rows = await pool.query(`SELECT status, "providerRefundId", reason FROM "Refunds" WHERE "orderId" = $1`, [order.orderId]);
    expect(rows.rows).toEqual([{ status: 'processed', providerRefundId: `rfnd_${tag}_race`, reason: 'admin started' }]);
    expect((await pool.query(`SELECT "refundedMinor" FROM "Invoices" WHERE "orderId" = $1`, [order.orderId])).rows[0].refundedMinor).toBe(10000);
  });

  it('renewal reminders go out once per stage and not to members who already renewed', async () => {
    const soon = await paidOrder();
    const renewed = await paidOrder();
    const second = await service.createOrder(renewed.userId, priceId);
    const secondPay = `pay_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    await service.verifyCheckout(renewed.userId, second.orderId, secondPay, sign(second, secondPay));
    // Put both first periods 2 days from ending (from the test clock's point of view).
    await pool.query(
      `UPDATE "Memberships" SET "endsAt" = $2, "startsAt" = $3 WHERE "paymentOrderId" = ANY($1::uuid[])`,
      [[soon.order.orderId, renewed.order.orderId], new Date(now.getTime() + 2 * 86_400_000), new Date(now.getTime() - 28 * 86_400_000)],
    );
    await pool.query(`UPDATE "Memberships" SET "startsAt" = $2, "endsAt" = $3 WHERE "paymentOrderId" = $1`, [second.orderId, new Date(now.getTime() + 2 * 86_400_000), new Date(now.getTime() + 32 * 86_400_000)]);

    const codes = async (user: string) => (await pool.query(`SELECT data->>'when' AS "when" FROM "Notifications" WHERE "userId" = $1 AND code = 'membership.expiring'`, [user])).rows.map((r) => r.when as string).sort();
    await service.sendRenewalReminders(now);
    expect(await codes(soon.userId)).toEqual(['ends in 3 days']);
    expect(await codes(renewed.userId)).toEqual([]);
    await service.sendRenewalReminders(now);
    expect(await codes(soon.userId)).toEqual(['ends in 3 days']);

    await service.sendRenewalReminders(new Date(now.getTime() + 86_400_000 + 3600_000));
    expect(await codes(soon.userId)).toEqual(['ends in 3 days', 'ends tomorrow'].sort());
    await service.sendRenewalReminders(new Date(now.getTime() + 2 * 86_400_000 + 3600_000));
    expect(await codes(soon.userId)).toEqual(['ends in 3 days', 'ends tomorrow', 'has ended'].sort());
  });

  it('a member cannot flood the provider with orders', async () => {
    const userId = await member();
    const other = await pool.query(`SELECT pp.id FROM "PlanPrices" pp JOIN "Plans" p ON p.id = pp."planId" WHERE p.code = 'prime' AND pp.id <> $1`, [priceId]);
    await pool.query(`UPDATE "PlanPrices" SET "isActive" = true WHERE id = ANY($1::uuid[])`, [other.rows.map((r) => r.id)]);
    try {
      const ids = [priceId, ...other.rows.map((r) => r.id)];
      // Paid rows count toward the hourly cap but are not reusable open orders.
      for (let i = 0; i < MAX_ORDERS_PER_HOUR; i++) {
        await pool.query(
          `INSERT INTO "PaymentOrders"("userId","planId","planPriceId",provider,"providerOrderId",currency,"baseMinor","taxMinor","amountMinor",receipt,status,"createdAt","updatedAt")
           SELECT $1, "planId", id, 'fake', $2, 'INR', 1, 0, 1, $3, 'paid', $4, $4 FROM "PlanPrices" WHERE id = $5`,
          [userId, `order_cap_${tag}_${i}`, `cap${tag}${i}`, now, ids[i % ids.length]],
        );
      }
      await expect(service.createOrder(userId, priceId)).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
    } finally {
      await pool.query(`UPDATE "PlanPrices" SET "isActive" = false WHERE id = ANY($1::uuid[])`, [other.rows.map((r) => r.id)]);
    }
  });
});
