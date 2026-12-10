import { api } from '../api';

export type AnalyticsEventName = 'app_open' | 'paywall_viewed' | 'checkout_started' | 'recommendation_opened';
const OPEN_KEY = 'analytics_app_open_sent';

/** Fire and forget: analytics must never break or slow down a screen. */
export function track(token: string, name: AnalyticsEventName, props?: Record<string, string | number | boolean>): void {
  api.recordEvent(token, name, props).catch(() => undefined);
}

/** One "app_open" per browser session (sessionStorage), used for the weekly retention cohorts. */
export function trackAppOpen(token: string, storage: Pick<Storage, 'getItem' | 'setItem'> = sessionStorage): boolean {
  try {
    if (storage.getItem(OPEN_KEY)) return false;
    storage.setItem(OPEN_KEY, '1');
  } catch {
    // Storage blocked: still count this open.
  }
  track(token, 'app_open');
  return true;
}

/** The paywall variant decides the price order; unknown variants fall back to the normal order. */
export function orderPrices<T extends { durationDays: number }>(prices: T[], variant: string | undefined): T[] {
  if (variant === 'longest_first') return [...prices].sort((a, b) => b.durationDays - a.durationDays);
  return prices;
}
