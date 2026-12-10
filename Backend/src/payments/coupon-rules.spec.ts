import { couponDiscount, couponProblem, normalizeCouponCode, type CouponRecord } from './coupon-rules';

const now = new Date('2026-12-07T10:00:00Z');
const coupon = (over: Partial<CouponRecord> = {}): CouponRecord => ({
  id: 'c1',
  code: 'DIWALI20',
  kind: 'percent',
  value: 20,
  planCodes: null,
  validFrom: new Date('2026-12-01T00:00:00Z'),
  validUntil: new Date('2026-12-31T00:00:00Z'),
  maxRedemptions: 100,
  perUserLimit: 1,
  isActive: true,
  ...over,
});
const ctx = (over: Partial<{ planCode: string; used: number; usedByMember: number }> = {}) => ({ now, planCode: 'prime', used: 0, usedByMember: 0, ...over });

describe('couponProblem', () => {
  it('accepts a live coupon', () => expect(couponProblem(coupon(), ctx())).toBeNull());
  it('treats missing or switched-off coupons as not found', () => {
    expect(couponProblem(null, ctx())).toBe('COUPON_NOT_FOUND');
    expect(couponProblem(coupon({ isActive: false }), ctx())).toBe('COUPON_NOT_FOUND');
  });
  it('checks the validity window: not before it starts, not at or after its end', () => {
    expect(couponProblem(coupon({ validFrom: new Date('2026-12-08T00:00:00Z') }), ctx())).toBe('COUPON_EXPIRED');
    expect(couponProblem(coupon({ validUntil: now }), ctx())).toBe('COUPON_EXPIRED');
    expect(couponProblem(coupon({ validUntil: null }), ctx())).toBeNull();
  });
  it('checks plan scope; an empty or missing list means every paid plan', () => {
    expect(couponProblem(coupon({ planCodes: ['elite'] }), ctx())).toBe('COUPON_NOT_FOR_PLAN');
    expect(couponProblem(coupon({ planCodes: ['elite', 'prime'] }), ctx())).toBeNull();
    expect(couponProblem(coupon({ planCodes: [] }), ctx())).toBeNull();
  });
  it('checks the total limit and the per-member limit', () => {
    expect(couponProblem(coupon({ maxRedemptions: 3 }), ctx({ used: 3 }))).toBe('COUPON_USED_UP');
    expect(couponProblem(coupon({ maxRedemptions: null }), ctx({ used: 9999 }))).toBeNull();
    expect(couponProblem(coupon(), ctx({ usedByMember: 1 }))).toBe('COUPON_ALREADY_USED');
    expect(couponProblem(coupon({ perUserLimit: 2 }), ctx({ usedByMember: 1 }))).toBeNull();
  });
});

describe('couponDiscount', () => {
  it('takes a percentage, rounding down to the paisa', () => {
    expect(couponDiscount({ kind: 'percent', value: 20 }, 49_900)).toBe(9_980);
    expect(couponDiscount({ kind: 'percent', value: 15 }, 999)).toBe(149);
  });
  it('takes a fixed amount', () => expect(couponDiscount({ kind: 'amount', value: 10_000 }, 49_900)).toBe(10_000));
  it('never leaves less than ₹1 to pay', () => {
    expect(couponDiscount({ kind: 'amount', value: 100_000 }, 49_900)).toBe(49_800);
    expect(couponDiscount({ kind: 'amount', value: 500 }, 100)).toBe(0);
  });
});

it('normalizes codes for comparison', () => expect(normalizeCouponCode('  diwali20 ')).toBe('DIWALI20'));
