/** The smallest charge Razorpay accepts (₹1); a coupon never takes a price below it. */
export const MIN_CHARGE_MINOR = 100;

export interface CouponRecord {
  id: string;
  code: string;
  kind: 'percent' | 'amount';
  value: number;
  planCodes: string[] | null;
  validFrom: Date;
  validUntil: Date | null;
  maxRedemptions: number | null;
  perUserLimit: number;
  isActive: boolean;
}

export type CouponProblem = 'COUPON_NOT_FOUND' | 'COUPON_EXPIRED' | 'COUPON_NOT_FOR_PLAN' | 'COUPON_USED_UP' | 'COUPON_ALREADY_USED';

export const COUPON_MESSAGES: Record<CouponProblem, string> = {
  COUPON_NOT_FOUND: 'That coupon code is not valid.',
  COUPON_EXPIRED: 'That coupon is not valid at the moment.',
  COUPON_NOT_FOR_PLAN: 'That coupon cannot be used with this plan.',
  COUPON_USED_UP: 'That coupon has been fully used.',
  COUPON_ALREADY_USED: 'You have already used this coupon.',
};

/** Codes are case-insensitive for members and stored upper-case. */
export function normalizeCouponCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * Why a coupon cannot be used right now, or null when it can. `used` counts paid redemptions plus
 * open orders already carrying the coupon, so a limit is not oversold by people paying at the same time.
 */
export function couponProblem(
  coupon: CouponRecord | null,
  context: { now: Date; planCode: string; used: number; usedByMember: number },
): CouponProblem | null {
  if (!coupon || !coupon.isActive) return 'COUPON_NOT_FOUND';
  if (context.now < coupon.validFrom || (coupon.validUntil && context.now >= coupon.validUntil)) return 'COUPON_EXPIRED';
  if (coupon.planCodes && coupon.planCodes.length > 0 && !coupon.planCodes.includes(context.planCode)) return 'COUPON_NOT_FOR_PLAN';
  if (coupon.maxRedemptions !== null && context.used >= coupon.maxRedemptions) return 'COUPON_USED_UP';
  if (context.usedByMember >= coupon.perUserLimit) return 'COUPON_ALREADY_USED';
  return null;
}

/** The discount on a price row's amount, in minor units, leaving at least MIN_CHARGE_MINOR to pay. */
export function couponDiscount(coupon: Pick<CouponRecord, 'kind' | 'value'>, priceMinor: number): number {
  const raw = coupon.kind === 'percent' ? Math.floor((priceMinor * coupon.value) / 100) : coupon.value;
  return Math.max(0, Math.min(raw, priceMinor - MIN_CHARGE_MINOR));
}
