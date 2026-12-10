import { computeCharge, financialYearOf, formatInvoiceNumber, formatMoney, GSTIN_PATTERN, hmacSha256Hex, membershipWindow, parseWebhookEvent, refundableMinor, safeEqualHex } from './payment-rules';

describe('computeCharge', () => {
  it('carves tax out of an inclusive price', () => {
    expect(computeCharge({ amountMinor: 49900, taxIncluded: true, taxRate: '18.00' })).toEqual({ baseMinor: 42288, taxMinor: 7612, amountMinor: 49900 });
  });
  it('adds tax to an exclusive price', () => {
    expect(computeCharge({ amountMinor: 10000, taxIncluded: false, taxRate: '18.00' })).toEqual({ baseMinor: 10000, taxMinor: 1800, amountMinor: 11800 });
  });
  it('is exact for a zero rate and always sums', () => {
    expect(computeCharge({ amountMinor: 999, taxIncluded: true, taxRate: '0' })).toEqual({ baseMinor: 999, taxMinor: 0, amountMinor: 999 });
    for (const amount of [1, 7, 333, 12345, 229900]) {
      const c = computeCharge({ amountMinor: amount, taxIncluded: false, taxRate: '18' });
      expect(c.baseMinor + c.taxMinor).toBe(c.amountMinor);
    }
  });
});

describe('membershipWindow', () => {
  const now = new Date('2026-12-06T00:00:00Z');
  it('starts now when nothing runs', () => {
    expect(membershipWindow(now, 30, null)).toEqual({ startsAt: now, endsAt: new Date('2027-01-05T00:00:00Z') });
  });
  it('extends a running plan from its end', () => {
    const running = new Date('2026-12-20T00:00:00Z');
    expect(membershipWindow(now, 30, running).startsAt).toEqual(running);
    expect(membershipWindow(now, 30, running).endsAt).toEqual(new Date('2027-01-19T00:00:00Z'));
  });
  it('ignores a plan that already ended', () => {
    expect(membershipWindow(now, 30, new Date('2026-11-01T00:00:00Z')).startsAt).toEqual(now);
  });
});

describe('signatures', () => {
  const expected = hmacSha256Hex('secret', 'order_1|pay_1');
  it('matches only the exact HMAC', () => {
    expect(safeEqualHex(expected, expected)).toBe(true);
    expect(safeEqualHex(expected, hmacSha256Hex('other', 'order_1|pay_1'))).toBe(false);
  });
  it('rejects malformed input without throwing', () => {
    for (const bad of ['', 'zz', expected.slice(1), `${expected}00`, undefined as unknown as string]) {
      expect(safeEqualHex(expected, bad)).toBe(false);
    }
  });
});

describe('parseWebhookEvent', () => {
  it('reads a payment.captured body', () => {
    const body = { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', amount: 49900, method: 'upi', status: 'captured' } } } };
    expect(parseWebhookEvent(body)).toEqual({
      eventType: 'payment.captured',
      providerOrderId: 'order_1',
      payment: { providerPaymentId: 'pay_1', amountMinor: 49900, method: 'upi', status: 'captured' },
      refund: null,
    });
  });
  it('tolerates unknown or broken bodies', () => {
    expect(parseWebhookEvent(null)).toBeNull();
    expect(parseWebhookEvent({ nope: 1 })).toBeNull();
    expect(parseWebhookEvent({ event: 'x' })).toEqual({ eventType: 'x', providerOrderId: null, payment: null, refund: null });
  });
});

describe('invoice helpers', () => {
  it('judges the financial year in IST around 1 April', () => {
    expect(financialYearOf(new Date('2026-03-31T18:29:00Z'))).toBe('2025-26'); // 23:59 IST on 31 March
    expect(financialYearOf(new Date('2026-03-31T18:30:00Z'))).toBe('2026-27'); // 00:00 IST on 1 April
    expect(financialYearOf(new Date('2026-12-06T00:00:00Z'))).toBe('2026-27');
    expect(financialYearOf(new Date('2099-04-01T00:00:00Z'))).toBe('2099-00');
  });
  it('formats numbers and money', () => {
    expect(formatInvoiceNumber('2026-27', 7)).toBe('INV/2026-27/000007');
    expect(formatMoney(49900, 'INR')).toBe('INR 499.00');
  });
  it('validates GSTIN shape', () => {
    expect(GSTIN_PATTERN.test('24AABCU9603R1ZX')).toBe(true);
    expect(GSTIN_PATTERN.test('24aabcu9603r1zx')).toBe(false);
    expect(GSTIN_PATTERN.test('1234')).toBe(false);
  });
  it('never allows a refund beyond what was paid', () => {
    expect(refundableMinor(49900, 0)).toBe(49900);
    expect(refundableMinor(49900, 20000)).toBe(29900);
    expect(refundableMinor(49900, 60000)).toBe(0);
  });
  it('reads a refund.processed body', () => {
    const body = { event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_1', amount: 1000 } } } };
    expect(parseWebhookEvent(body)?.refund).toEqual({ providerRefundId: 'rfnd_1', providerPaymentId: 'pay_1', amountMinor: 1000 });
  });
});
