/** Port to the payment gateway. Razorpay is the production adapter; a fake serves development and tests. */
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');
export const PAYMENTS_CLOCK = Symbol('PAYMENTS_CLOCK');

export type ProviderName = 'razorpay' | 'fake';

export interface ProviderOrderInput {
  amountMinor: number;
  currency: string;
  /** Our own order id, echoed back by the provider for support and reconciliation. */
  receipt: string;
}

/** A payment the provider reports for one of our orders. */
export interface ProviderPayment {
  providerPaymentId: string;
  status: 'captured' | 'failed';
  amountMinor: number;
  method: string | null;
}

export interface PaymentProvider {
  readonly name: ProviderName;
  /** Public key the checkout widget needs; never the secret. */
  readonly checkoutKey: string;
  createOrder(input: ProviderOrderInput): Promise<{ providerOrderId: string }>;
  /** Checkout callback signature: HMAC over `<providerOrderId>|<providerPaymentId>`. */
  verifyCheckoutSignature(providerOrderId: string, providerPaymentId: string, signature: string): boolean;
  /** Webhook signature: HMAC over the exact raw request body. */
  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean;
  /** Refunds all or part of a captured payment. Not retried: a failure surfaces to the admin who retries. */
  refund(providerPaymentId: string, amountMinor: number, notes: string): Promise<{ providerRefundId: string }>;
  /** Reconciliation: what the provider says about an order. */
  fetchOrderPayments(providerOrderId: string): Promise<ProviderPayment[]>;
}

/** The gateway could not be reached or refused; callers map it to 502. */
export class PaymentProviderError extends Error {
  /** `outcomeUnknown`: the request may have reached the gateway (timeout, dropped connection), so the money may have moved. */
  constructor(readonly code: string, readonly outcomeUnknown = false) {
    super(code);
    this.name = 'PaymentProviderError';
  }
}
