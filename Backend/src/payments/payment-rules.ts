import { createHmac, timingSafeEqual } from 'node:crypto';

export interface PriceForCharge {
  amountMinor: number;
  taxIncluded: boolean;
  /** Percent, e.g. "18.00". */
  taxRate: string;
}

export interface Charge {
  baseMinor: number;
  taxMinor: number;
  amountMinor: number;
}

/**
 * What the member pays. A tax-inclusive price is the total and the tax is
 * carved out of it; an exclusive price has tax added. Integer minor units only.
 */
export function computeCharge(price: PriceForCharge): Charge {
  const rate = Number(price.taxRate);
  if (price.taxIncluded) {
    const taxMinor = Math.round((price.amountMinor * rate) / (100 + rate));
    return { baseMinor: price.amountMinor - taxMinor, taxMinor, amountMinor: price.amountMinor };
  }
  const taxMinor = Math.round((price.amountMinor * rate) / 100);
  return { baseMinor: price.amountMinor, taxMinor, amountMinor: price.amountMinor + taxMinor };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A renewal extends the plan the member already has instead of overlapping it:
 * the new period starts when the running one of the same plan ends.
 */
export function membershipWindow(
  now: Date,
  durationDays: number,
  runningEndsAt: Date | null,
): { startsAt: Date; endsAt: Date } {
  const startsAt = runningEndsAt && runningEndsAt > now ? runningEndsAt : now;
  return { startsAt, endsAt: new Date(startsAt.getTime() + durationDays * DAY_MS) };
}

export function hmacSha256Hex(secret: string, payload: string | Buffer): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

/** Constant-time comparison; false for any malformed or wrong-length value. */
export function safeEqualHex(expected: string, provided: string): boolean {
  if (typeof provided !== 'string' || !/^[0-9a-f]+$/i.test(provided) || provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(provided, 'hex'));
}

export interface WebhookEvent {
  eventType: string;
  providerOrderId: string | null;
  payment: { providerPaymentId: string; amountMinor: number; method: string | null; status: string } | null;
  refund: WebhookRefund | null;
}

/** Reads the parts of a Razorpay webhook body this service uses; null when it is not an object. */
export function parseWebhookEvent(body: unknown): WebhookEvent | null {
  if (typeof body !== 'object' || body === null) return null;
  const root = body as { event?: unknown; payload?: { payment?: { entity?: Record<string, unknown> }; order?: { entity?: Record<string, unknown> }; refund?: { entity?: Record<string, unknown> } } };
  if (typeof root.event !== 'string') return null;
  const payment = root.payload?.payment?.entity;
  const order = root.payload?.order?.entity;
  const refund = root.payload?.refund?.entity;
  const orderId = (payment?.order_id ?? order?.id) as unknown;
  return {
    eventType: root.event,
    providerOrderId: typeof orderId === 'string' ? orderId : null,
    payment:
      payment && typeof payment.id === 'string' && typeof payment.amount === 'number'
        ? {
            providerPaymentId: payment.id,
            amountMinor: payment.amount,
            method: typeof payment.method === 'string' ? payment.method : null,
            status: typeof payment.status === 'string' ? payment.status : '',
          }
        : null,
    refund:
      refund && typeof refund.id === 'string' && typeof refund.payment_id === 'string' && typeof refund.amount === 'number'
        ? { providerRefundId: refund.id, providerPaymentId: refund.payment_id, amountMinor: refund.amount }
        : null,
  };
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** Indian financial year of an instant (April to March, judged in IST), e.g. "2026-27". */
export function financialYearOf(at: Date): string {
  const ist = new Date(at.getTime() + IST_OFFSET_MS);
  const start = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export function formatInvoiceNumber(financialYear: string, sequence: number): string {
  return `INV/${financialYear}/${String(sequence).padStart(6, '0')}`;
}

/** Formats minor units as a currency label for notices, e.g. 49900 INR -> "INR 499.00". */
export function formatMoney(amountMinor: number, currency: string): string {
  return `${currency} ${(amountMinor / 100).toFixed(2)}`;
}

/** A GSTIN is 15 characters: 2 state digits, 10 PAN characters, entity number, Z, check character. */
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** Refunds may never exceed what was paid, counting refunds already issued or in flight. */
export function refundableMinor(paidMinor: number, alreadyRefundedMinor: number): number {
  return Math.max(0, paidMinor - alreadyRefundedMinor);
}

export interface WebhookRefund {
  providerRefundId: string;
  providerPaymentId: string;
  amountMinor: number;
}
