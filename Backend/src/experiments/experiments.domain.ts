import { createHash } from 'node:crypto';

export type Surface = 'ranking' | 'paywall';

/**
 * The variants each surface knows how to show. An experiment may only use these names, so a running test can never ask
 * the app for behaviour it does not have. The first name of each list is the control.
 */
export const SURFACE_VARIANTS: Record<Surface, readonly string[]> = {
  ranking: ['random', 'newest', 'complete'],
  paywall: ['control', 'longest_first'],
};

export const ANALYTICS_EVENTS = ['app_open', 'paywall_viewed', 'checkout_started', 'recommendation_opened'] as const;
export type AnalyticsEventName = (typeof ANALYTICS_EVENTS)[number];

export interface Variant {
  name: string;
  weight: number;
}

/** Problems with a proposed variant list, or null when it is usable for the surface. */
export function variantsProblem(surface: Surface, variants: Variant[]): string | null {
  if (variants.length < 2 || variants.length > 5) return 'An experiment needs 2 to 5 variants.';
  const allowed = SURFACE_VARIANTS[surface];
  const names = new Set<string>();
  for (const v of variants) {
    if (!allowed.includes(v.name)) return `"${v.name}" is not a ${surface} variant. Use one of: ${allowed.join(', ')}.`;
    if (names.has(v.name)) return `"${v.name}" is listed twice.`;
    names.add(v.name);
    if (!Number.isInteger(v.weight) || v.weight < 1 || v.weight > 100) return 'Each weight must be a whole number from 1 to 100.';
  }
  return null;
}

/**
 * Stable assignment: the same member always lands in the same variant of an experiment, with probability proportional
 * to the weights, and different experiments split members independently.
 */
export function pickVariant(experimentKey: string, userId: string, variants: Variant[]): string {
  const total = variants.reduce((sum, v) => sum + v.weight, 0);
  const digest = createHash('sha256').update(`${experimentKey}:${userId}`).digest();
  const bucket = digest.readUInt32BE(0) % total;
  let edge = 0;
  for (const v of variants) {
    edge += v.weight;
    if (bucket < edge) return v.name;
  }
  return variants[variants.length - 1].name;
}

/** Keeps only short scalar properties (at most 8 keys, strings up to 60 characters), dropping everything else. */
export function cleanProps(props: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!props || typeof props !== 'object' || Array.isArray(props)) return out;
  for (const [key, value] of Object.entries(props as Record<string, unknown>).slice(0, 8)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,29}$/.test(key)) continue;
    if (typeof value === 'string') out[key] = value.slice(0, 60);
    else if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean') out[key] = value;
  }
  return out;
}

/** Two-proportion z score of variant B against control A (null when either side has no members). */
export function zScore(aConv: number, aTotal: number, bConv: number, bTotal: number): number | null {
  if (aTotal === 0 || bTotal === 0) return null;
  const p = (aConv + bConv) / (aTotal + bTotal);
  const se = Math.sqrt(p * (1 - p) * (1 / aTotal + 1 / bTotal));
  if (se === 0) return 0;
  return (bConv / bTotal - aConv / aTotal) / se;
}
