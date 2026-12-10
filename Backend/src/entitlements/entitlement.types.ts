/**
 * Entitlement keys and limit keys (spec/08 section 2.1). Keys are stable
 * strings; which plan grants them is database configuration.
 */
export const ENTITLEMENT_KEYS = [
  'interest.note',
  'chat.start',
  'contact.reveal',
  'discovery.whoViewed',
  'discovery.advancedFilters',
  'discovery.savedSearches',
  'discovery.boost',
  'biodata.templates',
  'horoscope.full',
  'video.call',
  'events.live',
  'assisted.rm',
  'support.priority',
] as const;
export type EntitlementKey = (typeof ENTITLEMENT_KEYS)[number];

export const LIMIT_KEYS = [
  'recommendations.daily',
  'shortlist.maxProfiles',
  'whoViewed.historyDays',
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

export const ENTITLEMENT_REPOSITORY = Symbol('ENTITLEMENT_REPOSITORY');

/** Membership statuses that still give access until endsAt (spec/08 section 5). */
export const ACCESS_STATUSES = ['active', 'grace', 'cancelled'] as const;

export type MembershipStatus = 'active' | 'grace' | 'expired' | 'cancelled' | 'refunded';
export type MembershipSource = 'razorpay' | 'adminGrant' | 'promo' | 'apple' | 'google' | 'revenuecat';

export interface PlanRecord {
  id: string;
  code: string;
  name: Record<string, string>;
  description: Record<string, string>;
  entitlements: string[];
  limits: Record<string, number | null>;
  rank: number;
  isActive: boolean;
  sortOrder: number;
}

export interface PriceRecord {
  id: string;
  planId: string;
  currency: string;
  amountMinor: number;
  interval: 'month' | 'quarter' | 'halfYear' | 'year';
  durationDays: number;
  taxIncluded: boolean;
  taxRate: string;
}

export interface MembershipRecord {
  id: string;
  planId: string;
  planCode: string;
  status: MembershipStatus;
  source: MembershipSource;
  startsAt: Date;
  endsAt: Date;
  autoRenew: boolean;
}

export interface OverrideRecord {
  entitlementKey: string;
  granted: boolean;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface EntitlementConfig {
  key: string;
  description: string;
  freeInLaunchMode: boolean;
}

/** Everything one resolution needs, loaded in one round trip set. */
export interface ResolutionInput {
  billingEnabled: boolean;
  config: EntitlementConfig[];
  plans: PlanRecord[];
  memberships: MembershipRecord[];
  overrides: OverrideRecord[];
}

export interface EntitlementRepository {
  load(userId: string, now: Date): Promise<ResolutionInput>;
  activePlansWithPrices(): Promise<{ billingEnabled: boolean; plans: PlanRecord[]; prices: PriceRecord[] }>;
  config(): Promise<{ billingEnabled: boolean; entitlements: EntitlementConfig[] }>;
  setBillingEnabled(enabled: boolean, adminId: string, audit: AuditTrail, now: Date): Promise<void>;
  setFreeInLaunchMode(key: EntitlementKey, free: boolean, adminId: string, audit: AuditTrail, now: Date): Promise<boolean>;
}

export interface AuditTrail {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}

export interface Resolution {
  billingEnabled: boolean;
  plan: { code: string; name: Record<string, string> };
  membership: { status: MembershipStatus; planCode: string; endsAt: string; autoRenew: boolean } | null;
  entitlements: Record<EntitlementKey, boolean>;
  limits: Record<LimitKey, number | null>;
}
