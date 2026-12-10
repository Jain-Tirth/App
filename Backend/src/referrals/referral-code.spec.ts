import { REFERRAL_CODE_PATTERN, newReferralCode, normalizeReferralCode } from './referral-code';

describe('referral codes', () => {
  it('are 8 unambiguous characters', () => {
    for (let i = 0; i < 200; i += 1) {
      const code = newReferralCode();
      expect(code).toMatch(REFERRAL_CODE_PATTERN);
      expect(code).not.toMatch(/[01OIL]/);
    }
  });
  it('normalize what members type and reject anything else', () => {
    expect(normalizeReferralCode(' abcd2345 ')).toBe('ABCD2345');
    expect(normalizeReferralCode('ABC')).toBeNull();
    expect(normalizeReferralCode('ABCD234!')).toBeNull();
    expect(normalizeReferralCode(42)).toBeNull();
  });
});
