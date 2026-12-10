import {
  ACCESS_STATUSES,
  ENTITLEMENT_KEYS,
  LIMIT_KEYS,
  type EntitlementKey,
  type LimitKey,
  type PlanRecord,
  type Resolution,
  type ResolutionInput,
} from './entitlement.types';

export const FREE_PLAN_CODE = 'free';

/**
 * Pure entitlement resolution (spec/08 sections 1.1 and 5):
 * 1. a live override for the key wins (support grants, promotions, revocations);
 * 2. in launch mode (billing off) a capability marked freeInLaunchMode is allowed;
 * 3. otherwise the highest-ranked plan in force decides, falling back to Free.
 * Expiry is evaluated here, on every check, against `now`.
 */
export function resolveEntitlements(input: ResolutionInput, now: Date): Resolution {
  const free = input.plans.find((plan) => plan.code === FREE_PLAN_CODE);
  if (!free) throw new Error('Plan catalogue has no free plan');

  const byId = new Map(input.plans.map((plan) => [plan.id, plan]));
  const inForce = input.memberships
    .filter(
      (m) =>
        (ACCESS_STATUSES as readonly string[]).includes(m.status) &&
        m.startsAt.getTime() <= now.getTime() &&
        m.endsAt.getTime() > now.getTime() &&
        byId.has(m.planId),
    )
    .sort((a, b) => (byId.get(b.planId)?.rank ?? 0) - (byId.get(a.planId)?.rank ?? 0) || b.endsAt.getTime() - a.endsAt.getTime());
  const membership = inForce[0] ?? null;
  const plan: PlanRecord = membership ? (byId.get(membership.planId) as PlanRecord) : free;

  const freeInLaunch = new Map(input.config.map((row) => [row.key, row.freeInLaunchMode]));
  const overrides = new Map<string, boolean>();
  // Newest first: the most recent live override for a key wins.
  for (const row of [...input.overrides].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())) {
    if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) continue;
    if (!overrides.has(row.entitlementKey)) overrides.set(row.entitlementKey, row.granted);
  }

  const entitlements = {} as Record<EntitlementKey, boolean>;
  for (const key of ENTITLEMENT_KEYS) {
    const override = overrides.get(key);
    if (override !== undefined) entitlements[key] = override;
    else if (!input.billingEnabled && freeInLaunch.get(key) === true) entitlements[key] = true;
    else entitlements[key] = plan.entitlements.includes(key);
  }

  const limits = {} as Record<LimitKey, number | null>;
  const launchPlans = input.plans.filter((p) => p.isActive);
  for (const key of LIMIT_KEYS) {
    limits[key] = input.billingEnabled ? limitOf(plan, key) : mostGenerous(launchPlans, key);
  }

  return {
    billingEnabled: input.billingEnabled,
    plan: { code: plan.code, name: plan.name },
    membership: membership
      ? {
          status: membership.status,
          planCode: membership.planCode,
          endsAt: membership.endsAt.toISOString(),
          autoRenew: membership.autoRenew,
        }
      : null,
    entitlements,
    limits,
  };
}

/** A missing limit means unlimited (null). */
function limitOf(plan: PlanRecord, key: LimitKey): number | null {
  const value = plan.limits[key];
  return typeof value === 'number' ? value : null;
}

/** Launch mode gives every member the most generous active plan's limit. */
function mostGenerous(plans: PlanRecord[], key: LimitKey): number | null {
  let best: number | null = 0;
  for (const plan of plans) {
    const value = limitOf(plan, key);
    if (value === null) return null;
    if (best !== null && value > best) best = value;
  }
  return best;
}

/** Plans (active, by rank) that would grant `key`, for the paywall details. */
export function plansGranting(plans: PlanRecord[], key: EntitlementKey): string[] {
  return plans
    .filter((plan) => plan.isActive && plan.entitlements.includes(key))
    .sort((a, b) => a.rank - b.rank)
    .map((plan) => plan.code);
}
