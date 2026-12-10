import { bearerValue, effectOf, parseStoreEvent } from './store-purchase-rules';

const USER = '0b9b1c5e-2c7a-4f5e-9d6e-3a1f5c2b7d10';
const event = (over: Record<string, unknown> = {}) => ({
  event: {
    id: 'evt-1', type: 'INITIAL_PURCHASE', app_user_id: USER, product_id: 'prime_month', store: 'APP_STORE',
    original_transaction_id: 'orig-1', purchased_at_ms: 1_800_000_000_000, expiration_at_ms: 1_802_600_000_000, event_timestamp_ms: 1_800_000_001_000,
    ...over,
  },
});

describe('parseStoreEvent', () => {
  it('reads the fields the API uses', () => {
    const parsed = parseStoreEvent(event());
    expect(parsed).toMatchObject({ id: 'evt-1', type: 'INITIAL_PURCHASE', userCandidates: [USER], productId: 'prime_month', store: 'apple', subscriptionId: 'orig-1' });
    expect(parsed?.expiresAt?.getTime()).toBe(1_802_600_000_000);
  });

  it('maps the Play Store, and keeps only real member ids (RevenueCat anonymous ids are not ours)', () => {
    const parsed = parseStoreEvent(event({ store: 'PLAY_STORE', app_user_id: '$RCAnonymousID:abc', aliases: ['$RCAnonymousID:abc', USER.toUpperCase()] }));
    expect(parsed?.store).toBe('google');
    expect(parsed?.userCandidates).toEqual([USER]);
  });

  it('refuses a body without an event id, type or time', () => {
    expect(parseStoreEvent({})).toBeNull();
    expect(parseStoreEvent(event({ id: '' }))).toBeNull();
    expect(parseStoreEvent(event({ event_timestamp_ms: 'soon' }))).toBeNull();
    expect(parseStoreEvent(null)).toBeNull();
  });
});

describe('effectOf', () => {
  it.each([
    ['INITIAL_PURCHASE', undefined, 'activate'],
    ['RENEWAL', undefined, 'activate'],
    ['CANCELLATION', 'UNSUBSCRIBE', 'cancel'],
    ['CANCELLATION', 'CUSTOMER_SUPPORT', 'refund'],
    ['EXPIRATION', undefined, 'expire'],
    ['BILLING_ISSUE', undefined, 'grace'],
    ['TEST', undefined, 'ignore'],
    ['SUBSCRIBER_ALIAS', undefined, 'ignore'],
  ])('%s %s -> %s', (type, cancelReason, expected) => {
    expect(effectOf({ type, cancelReason: cancelReason ?? null })).toBe(expected);
  });
});

describe('bearerValue', () => {
  it('accepts the secret with or without Bearer', () => {
    expect(bearerValue('Bearer s3cret')).toBe('s3cret');
    expect(bearerValue('s3cret')).toBe('s3cret');
    expect(bearerValue(undefined)).toBe('');
  });
});
