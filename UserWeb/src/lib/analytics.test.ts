import { describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({ api: { recordEvent: vi.fn(() => Promise.resolve()) } }));

import { api } from '../api';
import { orderPrices, trackAppOpen } from './analytics';

describe('analytics helpers', () => {
  it('sends app_open once per session', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(trackAppOpen('t', storage)).toBe(true);
    expect(trackAppOpen('t', storage)).toBe(false);
    expect(api.recordEvent).toHaveBeenCalledTimes(1);
    expect(api.recordEvent).toHaveBeenCalledWith('t', 'app_open', undefined);
  });

  it('orders prices by the paywall variant', () => {
    const prices = [{ durationDays: 30 }, { durationDays: 90 }, { durationDays: 180 }];
    expect(orderPrices(prices, 'longest_first').map((p) => p.durationDays)).toEqual([180, 90, 30]);
    expect(orderPrices(prices, 'control')).toBe(prices);
    expect(orderPrices(prices, undefined)).toBe(prices);
  });
});
