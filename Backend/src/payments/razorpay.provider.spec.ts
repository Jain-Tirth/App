import { hmacSha256Hex } from './payment-rules';
import { PaymentProviderError } from './payments.types';
import { RazorpayProvider } from './razorpay.provider';

const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));

function provider(fetchImpl: typeof fetch) {
  return new RazorpayProvider({ keyId: 'rzp_test_id', keySecret: 'key_secret', webhookSecret: 'hook_secret', baseUrl: 'https://rzp.test', fetchImpl });
}

describe('RazorpayProvider', () => {
  it('creates an order with basic auth and the server-set amount', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const p = provider(((url: string, init: RequestInit) => { calls.push({ url, init }); return json(200, { id: 'order_X1' }); }) as unknown as typeof fetch);
    await expect(p.createOrder({ amountMinor: 49900, currency: 'INR', receipt: 'rcpt_1' })).resolves.toEqual({ providerOrderId: 'order_X1' });
    expect(calls[0].url).toBe('https://rzp.test/v1/orders');
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from('rzp_test_id:key_secret').toString('base64')}`);
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ amount: 49900, currency: 'INR', receipt: 'rcpt_1' });
  });

  it('does not retry: one attempt, then a typed error', async () => {
    let n = 0;
    const p = provider((() => { n++; return json(503, {}); }) as unknown as typeof fetch);
    await expect(p.createOrder({ amountMinor: 1, currency: 'INR', receipt: 'r' })).rejects.toEqual(new PaymentProviderError('PROVIDER_UNAVAILABLE'));
    expect(n).toBe(1);
  });

  it('maps network failure, a refusal and a body without an id', async () => {
    const down = provider((() => Promise.reject(new Error('socket'))) as unknown as typeof fetch);
    await expect(down.createOrder({ amountMinor: 1, currency: 'INR', receipt: 'r' })).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE', outcomeUnknown: true });
    const refused = provider((() => json(400, { error: 'bad' })) as unknown as typeof fetch);
    await expect(refused.createOrder({ amountMinor: 1, currency: 'INR', receipt: 'r' })).rejects.toMatchObject({ code: 'PROVIDER_REJECTED' });
    const odd = provider((() => json(200, {})) as unknown as typeof fetch);
    await expect(odd.createOrder({ amountMinor: 1, currency: 'INR', receipt: 'r' })).rejects.toMatchObject({ code: 'PROVIDER_BAD_RESPONSE' });
  });

  it('verifies checkout and webhook signatures with their own secrets', () => {
    const p = provider(fetch);
    expect(p.verifyCheckoutSignature('order_1', 'pay_1', hmacSha256Hex('key_secret', 'order_1|pay_1'))).toBe(true);
    expect(p.verifyCheckoutSignature('order_1', 'pay_1', hmacSha256Hex('hook_secret', 'order_1|pay_1'))).toBe(false);
    const raw = Buffer.from('{"event":"payment.captured"}');
    expect(p.verifyWebhookSignature(raw, hmacSha256Hex('hook_secret', raw))).toBe(true);
    expect(p.verifyWebhookSignature(Buffer.from('{"event":"payment.captured" }'), hmacSha256Hex('hook_secret', raw))).toBe(false);
  });

  it('refunds a payment with the amount and reason, once, and surfaces a gateway failure', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const ok = provider(((url: string, init: RequestInit) => { calls.push({ url, body: JSON.parse(init.body as string) }); return json(200, { id: 'rfnd_1' }); }) as unknown as typeof fetch);
    await expect(ok.refund('pay_9', 10000, 'service issue')).resolves.toEqual({ providerRefundId: 'rfnd_1' });
    expect(calls[0]).toEqual({ url: 'https://rzp.test/v1/payments/pay_9/refund', body: { amount: 10000, notes: { reason: 'service issue' } } });
    let n = 0;
    const down = provider((() => { n++; return json(502, {}); }) as unknown as typeof fetch);
    await expect(down.refund('pay_9', 1, 'x')).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect(n).toBe(1);
  });

  it('reads captured and failed payments for an order and skips the rest', async () => {
    const p = provider((() => json(200, { items: [
      { id: 'pay_a', status: 'captured', amount: 100, method: 'upi' },
      { id: 'pay_b', status: 'failed', amount: 100 },
      { id: 'pay_c', status: 'created', amount: 100 },
      { status: 'captured', amount: 5 },
    ] })) as unknown as typeof fetch);
    expect(await p.fetchOrderPayments('order_1')).toEqual([
      { providerPaymentId: 'pay_a', status: 'captured', amountMinor: 100, method: 'upi' },
      { providerPaymentId: 'pay_b', status: 'failed', amountMinor: 100, method: null },
    ]);
  });
});
