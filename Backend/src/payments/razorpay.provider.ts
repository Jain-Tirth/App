import { hmacSha256Hex, safeEqualHex } from './payment-rules';
import {
  PaymentProviderError,
  type PaymentProvider,
  type ProviderOrderInput,
  type ProviderPayment,
} from './payments.types';

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  /** Overridable for tests only. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/** One attempt, then fail: order creation is not idempotent at Razorpay, and reconciliation re-reads on its own schedule. */
export const RAZORPAY_REQUEST_TIMEOUT_MS = 10_000;

/** Razorpay Orders API over plain HTTPS (no SDK). */
export class RazorpayProvider implements PaymentProvider {
  readonly name = 'razorpay' as const;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: RazorpayConfig) {
    this.baseUrl = config.baseUrl ?? 'https://api.razorpay.com';
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  get checkoutKey(): string {
    return this.config.keyId;
  }

  async createOrder(input: ProviderOrderInput): Promise<{ providerOrderId: string }> {
    const body = await this.request('POST', '/v1/orders', {
      amount: input.amountMinor,
      currency: input.currency,
      receipt: input.receipt,
    });
    const id = (body as { id?: unknown }).id;
    if (typeof id !== 'string' || id === '') throw new PaymentProviderError('PROVIDER_BAD_RESPONSE');
    return { providerOrderId: id };
  }

  verifyCheckoutSignature(providerOrderId: string, providerPaymentId: string, signature: string): boolean {
    return safeEqualHex(hmacSha256Hex(this.config.keySecret, `${providerOrderId}|${providerPaymentId}`), signature);
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
    return safeEqualHex(hmacSha256Hex(this.config.webhookSecret, rawBody), signature);
  }

  async refund(providerPaymentId: string, amountMinor: number, notes: string): Promise<{ providerRefundId: string }> {
    const body = await this.request('POST', `/v1/payments/${encodeURIComponent(providerPaymentId)}/refund`, {
      amount: amountMinor,
      notes: { reason: notes.slice(0, 250) },
    });
    const id = (body as { id?: unknown }).id;
    if (typeof id !== 'string' || id === '') throw new PaymentProviderError('PROVIDER_BAD_RESPONSE');
    return { providerRefundId: id };
  }

  async fetchOrderPayments(providerOrderId: string): Promise<ProviderPayment[]> {
    const body = (await this.request('GET', `/v1/orders/${encodeURIComponent(providerOrderId)}/payments`)) as {
      items?: Array<{ id?: unknown; status?: unknown; amount?: unknown; method?: unknown }>;
    };
    const payments: ProviderPayment[] = [];
    for (const item of body.items ?? []) {
      if (typeof item.id !== 'string' || typeof item.amount !== 'number') continue;
      if (item.status === 'captured') {
        payments.push({ providerPaymentId: item.id, status: 'captured', amountMinor: item.amount, method: typeof item.method === 'string' ? item.method : null });
      } else if (item.status === 'failed') {
        payments.push({ providerPaymentId: item.id, status: 'failed', amountMinor: item.amount, method: typeof item.method === 'string' ? item.method : null });
      }
    }
    return payments;
  }

  private async request(method: 'GET' | 'POST', path: string, payload?: unknown): Promise<unknown> {
    const credentials = Buffer.from(`${this.config.keyId}:${this.config.keySecret}`).toString('base64');
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Basic ${credentials}`,
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: AbortSignal.timeout(RAZORPAY_REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new PaymentProviderError('PROVIDER_UNAVAILABLE', true);
    }
    if (response.status >= 500 || response.status === 429) throw new PaymentProviderError('PROVIDER_UNAVAILABLE');
    if (!response.ok) throw new PaymentProviderError('PROVIDER_REJECTED');
    try {
      return await response.json();
    } catch {
      throw new PaymentProviderError('PROVIDER_BAD_RESPONSE');
    }
  }
}
