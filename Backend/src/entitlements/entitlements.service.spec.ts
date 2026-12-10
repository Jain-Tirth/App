import { ApiException } from '../common/api-error';
import { ENTITLEMENT_KEYS, type EntitlementRepository, type ResolutionInput } from './entitlement.types';
import { EntitlementsService } from './entitlements.service';

const NOW = new Date('2026-12-06T10:00:00.000Z');

function repo(billingEnabled: boolean): jest.Mocked<EntitlementRepository> {
  const data: ResolutionInput = {
    billingEnabled,
    config: ENTITLEMENT_KEYS.map((key) => ({ key, description: key, freeInLaunchMode: true })),
    plans: [
      { id: 'f', code: 'free', name: { en: 'Free' }, description: {}, entitlements: [], limits: {}, rank: 0, isActive: true, sortOrder: 0 },
      { id: 'p', code: 'prime', name: { en: 'Prime' }, description: {}, entitlements: ['chat.start'], limits: {}, rank: 10, isActive: true, sortOrder: 1 },
    ],
    memberships: [],
    overrides: [],
  };
  return {
    load: jest.fn().mockResolvedValue(data),
    activePlansWithPrices: jest.fn().mockResolvedValue({
      billingEnabled,
      plans: data.plans,
      prices: [
        { id: 'pp', planId: 'p', currency: 'INR', amountMinor: 49900, interval: 'month', durationDays: 30, taxIncluded: true, taxRate: '18.00' },
      ],
    }),
    config: jest.fn().mockResolvedValue({ billingEnabled, entitlements: data.config }),
    setBillingEnabled: jest.fn().mockResolvedValue(undefined),
    setFreeInLaunchMode: jest.fn().mockResolvedValue(true),
  };
}

const AUDIT = { requestId: 'r', ip: null, userAgent: null };

describe('EntitlementsService', () => {
  it('can() is true for everything in launch mode', async () => {
    const service = new EntitlementsService(repo(false), () => NOW);
    await expect(service.can('u', 'chat.start')).resolves.toBe(true);
    await expect(service.assert('u', 'contact.reveal')).resolves.toBeUndefined();
  });

  it('assert() throws 403 ENTITLEMENT_REQUIRED naming the plans that unlock the key', async () => {
    const service = new EntitlementsService(repo(true), () => NOW);
    const error = await service.assert('u', 'chat.start').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiException);
    expect(error).toMatchObject({ status: 403, code: 'ENTITLEMENT_REQUIRED', details: { key: 'chat.start', plans: ['prime'] } });
  });

  it('passes the clock to the repository so expiry is evaluated per request', async () => {
    const r = repo(true);
    await new EntitlementsService(r, () => NOW).resolve('u');
    expect(r.load).toHaveBeenCalledWith('u', NOW);
  });

  it('catalogue() returns plans with their prices and numeric tax rate', async () => {
    const result = await new EntitlementsService(repo(false), () => NOW).catalogue();
    expect(result.billingEnabled).toBe(false);
    expect(result.plans[1].prices).toEqual([
      { id: 'pp', currency: 'INR', amountMinor: 49900, interval: 'month', durationDays: 30, taxIncluded: true, taxRate: 18 },
    ]);
    expect(result.plans[0].prices).toEqual([]);
  });

  it('setFreeInLaunchMode() refuses an unknown key with 404 and writes nothing', async () => {
    const r = repo(false);
    const error = await new EntitlementsService(r, () => NOW)
      .setFreeInLaunchMode('nope.key', false, 'admin', AUDIT)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 404, code: 'ENTITLEMENT_NOT_FOUND' });
    expect(r.setFreeInLaunchMode).not.toHaveBeenCalled();
  });

  it('setBillingEnabled() writes with the clock and returns the config', async () => {
    const r = repo(true);
    const result = await new EntitlementsService(r, () => NOW).setBillingEnabled(true, 'admin', AUDIT);
    expect(r.setBillingEnabled).toHaveBeenCalledWith(true, 'admin', AUDIT, NOW);
    expect(result.billingEnabled).toBe(true);
  });
});
