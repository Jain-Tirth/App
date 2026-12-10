import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import { plansGranting, resolveEntitlements } from './entitlement-resolver';
import {
  ENTITLEMENT_KEYS,
  ENTITLEMENT_REPOSITORY,
  type AuditTrail,
  type EntitlementKey,
  type EntitlementRepository,
  type LimitKey,
  type Resolution,
} from './entitlement.types';

export const ENTITLEMENT_CLOCK = Symbol('ENTITLEMENT_CLOCK');

/**
 * The one place access to a gated capability is decided (spec/08 section 1.1):
 * feature code calls `can` or `assert` with a stable key, never a plan name.
 * Every call resolves from the database, so a configuration change needs no release.
 */
@Injectable()
export class EntitlementsService {
  constructor(
    @Inject(ENTITLEMENT_REPOSITORY) private readonly repository: EntitlementRepository,
    @Inject(ENTITLEMENT_CLOCK) private readonly clock: () => Date,
  ) {}

  async resolve(userId: string): Promise<Resolution> {
    const now = this.clock();
    return resolveEntitlements(await this.repository.load(userId, now), now);
  }

  async can(userId: string, key: EntitlementKey): Promise<boolean> {
    return (await this.resolve(userId)).entitlements[key];
  }

  async limit(userId: string, key: LimitKey): Promise<number | null> {
    return (await this.resolve(userId)).limits[key];
  }

  /** Throws 403 ENTITLEMENT_REQUIRED with the plans that would unlock `key`. */
  async assert(userId: string, key: EntitlementKey): Promise<void> {
    const now = this.clock();
    const input = await this.repository.load(userId, now);
    if (resolveEntitlements(input, now).entitlements[key]) return;
    throw new ApiException(
      HttpStatus.FORBIDDEN,
      'ENTITLEMENT_REQUIRED',
      'This feature needs a membership plan.',
      { key, plans: plansGranting(input.plans, key) },
    );
  }

  async catalogue() {
    const { billingEnabled, plans, prices } = await this.repository.activePlansWithPrices();
    return {
      billingEnabled,
      plans: plans.map((plan) => ({
        code: plan.code,
        name: plan.name,
        description: plan.description,
        entitlements: plan.entitlements,
        limits: plan.limits,
        prices: prices
          .filter((price) => price.planId === plan.id)
          .map((price) => ({
            id: price.id,
            currency: price.currency,
            amountMinor: price.amountMinor,
            interval: price.interval,
            durationDays: price.durationDays,
            taxIncluded: price.taxIncluded,
            taxRate: Number(price.taxRate),
          })),
      })),
    };
  }

  config() {
    return this.repository.config();
  }

  async setBillingEnabled(enabled: boolean, adminId: string, audit: AuditTrail) {
    await this.repository.setBillingEnabled(enabled, adminId, audit, this.clock());
    return this.repository.config();
  }

  async setFreeInLaunchMode(key: string, free: boolean, adminId: string, audit: AuditTrail) {
    if (!(ENTITLEMENT_KEYS as readonly string[]).includes(key)) {
      throw new ApiException(HttpStatus.NOT_FOUND, 'ENTITLEMENT_NOT_FOUND', 'That entitlement does not exist.');
    }
    const found = await this.repository.setFreeInLaunchMode(key as EntitlementKey, free, adminId, audit, this.clock());
    if (!found) {
      throw new ApiException(HttpStatus.NOT_FOUND, 'ENTITLEMENT_NOT_FOUND', 'That entitlement does not exist.');
    }
    return this.repository.config();
  }
}
