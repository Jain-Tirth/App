import { describe, expect, it } from 'vitest';
import { daysLeft, formatMoney, intervalLabel, summarisePlan } from './billing';
import type { MyEntitlements } from '../types';

const NOW = new Date('2026-12-06T00:00:00Z');
const plan = (code: string) => ({ code, name: { en: code === 'prime' ? 'Prime' : 'Free' } });

describe('formatMoney', () => {
  it('shows rupees from minor units', () => {
    expect(formatMoney(49900, 'INR')).toBe('₹499.00');
    expect(formatMoney(5, 'INR')).toBe('₹0.05');
    expect(formatMoney(1000, 'USD')).toBe('USD 10.00');
  });
});

describe('intervalLabel and daysLeft', () => {
  it('names intervals', () => {
    expect(intervalLabel('quarter')).toBe('3 months');
  });
  it('rounds up and never goes negative', () => {
    expect(daysLeft('2026-12-16T00:00:00Z', NOW)).toBe(10);
    expect(daysLeft('2026-12-06T10:00:00Z', NOW)).toBe(1);
    expect(daysLeft('2026-11-01T00:00:00Z', NOW)).toBe(0);
  });
});

describe('summarisePlan', () => {
  const base = { billingEnabled: true, plan: plan('prime') };
  it('a free member sees the launch note only while billing is off', () => {
    expect(summarisePlan({ billingEnabled: false, plan: plan('free'), membership: null }, NOW).detail).toMatch(/free while we launch/i);
    expect(summarisePlan({ billingEnabled: true, plan: plan('free'), membership: null }, NOW).detail).toBeNull();
  });
  it('an active plan can be cancelled', () => {
    const me: MyEntitlements = { ...base, membership: { status: 'active', planCode: 'prime', endsAt: '2026-12-16T00:00:00Z', autoRenew: false } };
    const s = summarisePlan(me, NOW);
    expect(s.canCancel).toBe(true);
    expect(s.detail).toContain('10 days left');
  });
  it('a cancelled plan says access continues and offers no second cancel', () => {
    const me: MyEntitlements = { ...base, membership: { status: 'cancelled', planCode: 'prime', endsAt: '2026-12-16T00:00:00Z', autoRenew: false } };
    const s = summarisePlan(me, NOW);
    expect(s.canCancel).toBe(false);
    expect(s.detail).toMatch(/not renewing.*keep your features/i);
  });
});
