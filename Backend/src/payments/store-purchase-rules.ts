/**
 * RevenueCat reports App Store and Google Play purchases to us. This file only reads an event into the few fields the API
 * needs, and decides what an event type means for the membership; it never touches the database.
 */

export type StoreName = 'apple' | 'google';

export interface StoreEvent {
  id: string;
  type: string;
  /** Candidate member ids, most specific first: the app sets RevenueCat's app user id to the member id. */
  userCandidates: string[];
  productId: string | null;
  store: StoreName | null;
  /** The store's id for the whole subscription (stays the same across renewals). */
  subscriptionId: string | null;
  purchasedAt: Date | null;
  expiresAt: Date | null;
  gracePeriodEndsAt: Date | null;
  eventAt: Date;
  cancelReason: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ms = (value: unknown): Date | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? new Date(value) : null);
const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value !== '' ? value.slice(0, max) : null);

export function parseStoreEvent(body: unknown): StoreEvent | null {
  const event = (body as { event?: Record<string, unknown> } | null)?.event;
  if (!event || typeof event !== 'object') return null;
  const id = text(event.id, 128);
  const type = text(event.type, 64);
  const eventAt = ms(event.event_timestamp_ms);
  if (!id || !type || !eventAt) return null;
  const store = event.store === 'APP_STORE' || event.store === 'MAC_APP_STORE' ? 'apple' : event.store === 'PLAY_STORE' ? 'google' : null;
  const aliases = Array.isArray(event.aliases) ? event.aliases : [];
  const candidates = [event.app_user_id, event.original_app_user_id, ...aliases].filter((value): value is string => typeof value === 'string' && UUID.test(value));
  return {
    id,
    type,
    userCandidates: [...new Set(candidates.map((value) => value.toLowerCase()))],
    productId: text(event.product_id, 128),
    store,
    subscriptionId: text(event.original_transaction_id, 128) ?? text(event.transaction_id, 128),
    purchasedAt: ms(event.purchased_at_ms),
    expiresAt: ms(event.expiration_at_ms),
    gracePeriodEndsAt: ms(event.grace_period_expiration_at_ms),
    eventAt,
    cancelReason: text(event.cancel_reason, 32),
  };
}

export type MembershipEffect = 'activate' | 'cancel' | 'refund' | 'expire' | 'grace' | 'ignore';

/** What an event type does to the membership. Anything not listed changes nothing. */
export function effectOf(event: Pick<StoreEvent, 'type' | 'cancelReason'>): MembershipEffect {
  switch (event.type) {
    case 'INITIAL_PURCHASE':
    case 'RENEWAL':
    case 'NON_RENEWING_PURCHASE':
    case 'UNCANCELLATION':
    case 'PRODUCT_CHANGE':
      return 'activate';
    case 'CANCELLATION':
      // A refund through the store's support ends access at once; an ordinary cancel keeps it to the end of the period.
      return event.cancelReason === 'CUSTOMER_SUPPORT' ? 'refund' : 'cancel';
    case 'EXPIRATION':
      return 'expire';
    case 'BILLING_ISSUE':
      return 'grace';
    default:
      return 'ignore';
  }
}

/** The shared secret in the Authorization header, with or without a "Bearer " prefix. */
export function bearerValue(header: string | undefined): string {
  return (header ?? '').replace(/^Bearer\s+/i, '').trim();
}
