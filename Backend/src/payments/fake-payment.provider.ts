import { randomUUID } from 'node:crypto';
import { hmacSha256Hex, safeEqualHex } from './payment-rules';
import { PaymentProviderError, type PaymentProvider, type ProviderOrderInput, type ProviderPayment } from './payments.types';

/** Known on purpose: the fake exists for development and tests, and is refused in production. */
export const FAKE_PAYMENT_SECRET = 'fake-payment-secret';
export const FAKE_PAYMENT_KEY = 'fake_key_id';

/**
 * A gateway that never leaves the process. Tests (and a developer's browser)
 * produce valid signatures with FAKE_PAYMENT_SECRET, exactly as Razorpay would.
 * `captured` lets a test say what the provider "knows" for reconciliation.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = 'fake' as const;
  readonly checkoutKey = FAKE_PAYMENT_KEY;
  readonly captured = new Map<string, ProviderPayment[]>();

  async createOrder(_input: ProviderOrderInput): Promise<{ providerOrderId: string }> {
    return { providerOrderId: `order_fake_${randomUUID().replace(/-/g, '').slice(0, 14)}` };
  }

  verifyCheckoutSignature(providerOrderId: string, providerPaymentId: string, signature: string): boolean {
    return safeEqualHex(hmacSha256Hex(FAKE_PAYMENT_SECRET, `${providerOrderId}|${providerPaymentId}`), signature);
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
    return safeEqualHex(hmacSha256Hex(FAKE_PAYMENT_SECRET, rawBody), signature);
  }

  /** Test hook: make the next refund fail like a gateway outage. */
  failNextRefund = false;

  async refund(_providerPaymentId: string, _amountMinor: number, _notes: string): Promise<{ providerRefundId: string }> {
    if (this.failNextRefund) {
      this.failNextRefund = false;
      throw new PaymentProviderError('PROVIDER_UNAVAILABLE');
    }
    return { providerRefundId: `rfnd_fake_${randomUUID().replace(/-/g, '').slice(0, 14)}` };
  }

  async fetchOrderPayments(providerOrderId: string): Promise<ProviderPayment[]> {
    return this.captured.get(providerOrderId) ?? [];
  }
}
