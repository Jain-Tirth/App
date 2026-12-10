import { plansGranting, resolveEntitlements } from './entitlement-resolver';
import { ENTITLEMENT_KEYS, type PlanRecord, type ResolutionInput } from './entitlement.types';

const NOW = new Date('2026-12-06T10:00:00.000Z');
const DAY = 86_400_000;

function plan(code: string, rank: number, entitlements: string[], limits: Record<string, number | null>, isActive = true): PlanRecord {
  return { id: `${code}-id`, code, name: { en: code }, description: {}, entitlements, limits, rank, isActive, sortOrder: rank };
}

const FREE = plan('free', 0, [], { 'recommendations.daily': 9, 'shortlist.maxProfiles': 200, 'whoViewed.historyDays': 0 });
const PRIME = plan('prime', 10, ['chat.start', 'contact.reveal'], { 'recommendations.daily': 15, 'shortlist.maxProfiles': 1000, 'whoViewed.historyDays': 30 });
const ELITE = plan('elite', 20, ['chat.start', 'contact.reveal', 'assisted.rm'], { 'recommendations.daily': 25 }, false);

function input(over: Partial<ResolutionInput> = {}): ResolutionInput {
  return {
    billingEnabled: true,
    config: ENTITLEMENT_KEYS.map((key) => ({ key, description: key, freeInLaunchMode: true })),
    plans: [FREE, PRIME, ELITE],
    memberships: [],
    overrides: [],
    ...over,
  };
}

function membership(planId: string, status: 'active' | 'grace' | 'expired' | 'cancelled' | 'refunded', endsInDays: number, startedDaysAgo = 1) {
  return {
    id: `${planId}-${status}`,
    planId,
    planCode: planId.replace('-id', ''),
    status,
    source: 'razorpay' as const,
    startsAt: new Date(NOW.getTime() - startedDaysAgo * DAY),
    endsAt: new Date(NOW.getTime() + endsInDays * DAY),
    autoRenew: false,
  };
}

describe('resolveEntitlements', () => {
  it('launch mode: every capability marked freeInLaunchMode is allowed for a free member', () => {
    const result = resolveEntitlements(input({ billingEnabled: false }), NOW);
    expect(Object.values(result.entitlements).every(Boolean)).toBe(true);
    expect(result.plan.code).toBe('free');
    expect(result.billingEnabled).toBe(false);
  });

  it('launch mode: a capability flipped to paid follows the plan matrix', () => {
    const config = ENTITLEMENT_KEYS.map((key) => ({ key, description: key, freeInLaunchMode: key !== 'contact.reveal' }));
    const free = resolveEntitlements(input({ billingEnabled: false, config }), NOW);
    expect(free.entitlements['contact.reveal']).toBe(false);
    expect(free.entitlements['chat.start']).toBe(true);
    const prime = resolveEntitlements(input({ billingEnabled: false, config, memberships: [membership('prime-id', 'active', 10)] }), NOW);
    expect(prime.entitlements['contact.reveal']).toBe(true);
  });

  it('launch mode: limits are the most generous active plan (inactive Elite ignored)', () => {
    const result = resolveEntitlements(input({ billingEnabled: false }), NOW);
    expect(result.limits).toEqual({ 'recommendations.daily': 15, 'shortlist.maxProfiles': 1000, 'whoViewed.historyDays': 30 });
  });

  it('billing on: a free member gets only the free plan', () => {
    const result = resolveEntitlements(input(), NOW);
    expect(result.entitlements['chat.start']).toBe(false);
    expect(result.limits['recommendations.daily']).toBe(9);
  });

  it.each(['active', 'grace', 'cancelled'] as const)('billing on: a %s membership in its period grants the plan', (status) => {
    const result = resolveEntitlements(input({ memberships: [membership('prime-id', status, 5)] }), NOW);
    expect(result.plan.code).toBe('prime');
    expect(result.entitlements['chat.start']).toBe(true);
    expect(result.membership?.status).toBe(status);
  });

  it.each(['expired', 'refunded'] as const)('billing on: a %s membership grants nothing', (status) => {
    const result = resolveEntitlements(input({ memberships: [membership('prime-id', status, 5)] }), NOW);
    expect(result.plan.code).toBe('free');
    expect(result.membership).toBeNull();
  });

  it('expiry is evaluated against now: an active row past endsAt grants nothing', () => {
    const result = resolveEntitlements(input({ memberships: [membership('prime-id', 'active', -1, 30)] }), NOW);
    expect(result.plan.code).toBe('free');
  });

  it('a membership that has not started yet grants nothing', () => {
    const result = resolveEntitlements(input({ memberships: [membership('prime-id', 'active', 40, -5)] }), NOW);
    expect(result.plan.code).toBe('free');
  });

  it('the highest-ranked plan wins when two are in force', () => {
    const result = resolveEntitlements(
      input({ memberships: [membership('prime-id', 'active', 50), membership('elite-id', 'active', 5)] }),
      NOW,
    );
    expect(result.plan.code).toBe('elite');
    expect(result.entitlements['assisted.rm']).toBe(true);
  });

  it('a missing plan limit means unlimited', () => {
    const result = resolveEntitlements(input({ memberships: [membership('elite-id', 'active', 5)] }), NOW);
    expect(result.limits['shortlist.maxProfiles']).toBeNull();
  });

  it('a live grant override wins over the plan; the newest override wins; expired ones are ignored', () => {
    const t = (d: number) => new Date(NOW.getTime() + d * DAY);
    const result = resolveEntitlements(
      input({
        overrides: [
          { entitlementKey: 'chat.start', granted: true, expiresAt: t(3), createdAt: t(-2) },
          { entitlementKey: 'contact.reveal', granted: true, expiresAt: t(-1), createdAt: t(-5) },
          { entitlementKey: 'discovery.boost', granted: true, expiresAt: null, createdAt: t(-3) },
          { entitlementKey: 'discovery.boost', granted: false, expiresAt: null, createdAt: t(-1) },
        ],
      }),
      NOW,
    );
    expect(result.entitlements['chat.start']).toBe(true);
    expect(result.entitlements['contact.reveal']).toBe(false);
    expect(result.entitlements['discovery.boost']).toBe(false);
  });

  it('a revoke override beats launch mode', () => {
    const result = resolveEntitlements(
      input({ billingEnabled: false, overrides: [{ entitlementKey: 'chat.start', granted: false, expiresAt: null, createdAt: NOW }] }),
      NOW,
    );
    expect(result.entitlements['chat.start']).toBe(false);
  });

  it('refuses a catalogue with no free plan', () => {
    expect(() => resolveEntitlements(input({ plans: [PRIME] }), NOW)).toThrow('no free plan');
  });
});

describe('plansGranting', () => {
  it('lists active plans that include the key, cheapest rank first', () => {
    expect(plansGranting([ELITE, PRIME, FREE], 'chat.start')).toEqual(['prime']);
    expect(plansGranting([ELITE, PRIME, FREE], 'assisted.rm')).toEqual([]);
  });
});
