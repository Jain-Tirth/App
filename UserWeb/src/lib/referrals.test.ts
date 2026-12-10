import { describe, expect, it } from 'vitest';
import { inviteMessage, referralCodeFrom } from './referrals';

describe('referralCodeFrom', () => {
  it('accepts an 8-character code in any case', () => {
    expect(referralCodeFrom(' abcd2345 ')).toBe('ABCD2345');
  });
  it('ignores anything else', () => {
    expect(referralCodeFrom(null)).toBeNull();
    expect(referralCodeFrom('')).toBeNull();
    expect(referralCodeFrom('ABC')).toBeNull();
    expect(referralCodeFrom('ABCD1234')).toBeNull();
    expect(referralCodeFrom('<script>')).toBeNull();
  });
});

describe('inviteMessage', () => {
  it('includes the link', () => expect(inviteMessage('https://x.test/signup?ref=ABCD2345')).toContain('https://x.test/signup?ref=ABCD2345'));
});
