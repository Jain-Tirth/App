import { describe, expect, it } from 'vitest';
import {
  isCompleteResetCode,
  isValidEmail,
  isValidNewPassword,
  normaliseResetCode,
  retryAfterMinutes,
  waitMinutesText,
} from './passwordReset';

describe('isValidEmail', () => {
  it.each(['a@b.co', '  member@example.com  ', 'first.last+tag@mail.example.org'])('accepts %s', (v) => {
    expect(isValidEmail(v)).toBe(true);
  });
  it.each(['', '   ', 'plain', 'a@b', '@b.co', 'a b@c.com', 'a@@b.co', `${'x'.repeat(250)}@b.co`])(
    'rejects "%s"',
    (v) => {
      expect(isValidEmail(v)).toBe(false);
    },
  );
});

describe('normaliseResetCode', () => {
  it('strips spaces and non-digits', () => {
    expect(normaliseResetCode('123 456')).toBe('123456');
    expect(normaliseResetCode('12-34 ab56')).toBe('123456');
  });
  it('keeps only the digits of a pasted sentence', () => {
    expect(normaliseResetCode('The code is 123 456')).toBe('123456');
  });
  it('caps at 6 digits', () => {
    expect(normaliseResetCode('12345678')).toBe('123456');
  });
  it('gives an empty string for no digits', () => {
    expect(normaliseResetCode('abc')).toBe('');
  });
  it('knows a complete code', () => {
    expect(isCompleteResetCode('123456')).toBe(true);
    expect(isCompleteResetCode('12345')).toBe(false);
    expect(isCompleteResetCode('')).toBe(false);
  });
});

describe('isValidNewPassword', () => {
  it('accepts 8 to 20 characters', () => {
    expect(isValidNewPassword('a'.repeat(8))).toBe(true);
    expect(isValidNewPassword('a'.repeat(20))).toBe(true);
  });
  it('rejects fewer than 8 and more than 20', () => {
    expect(isValidNewPassword('a'.repeat(7))).toBe(false);
    expect(isValidNewPassword('a'.repeat(21))).toBe(false);
    expect(isValidNewPassword('')).toBe(false);
  });
});

describe('retryAfterMinutes and waitMinutesText', () => {
  it('rounds up to whole minutes with a minimum of 1', () => {
    expect(retryAfterMinutes(1)).toBe(1);
    expect(retryAfterMinutes(60)).toBe(1);
    expect(retryAfterMinutes(61)).toBe(2);
    expect(retryAfterMinutes(3599)).toBe(60);
    expect(retryAfterMinutes(0)).toBe(1);
  });
  it('returns null for a missing or invalid value', () => {
    expect(retryAfterMinutes(null)).toBeNull();
    expect(retryAfterMinutes(undefined)).toBeNull();
    expect(retryAfterMinutes(Number.NaN)).toBeNull();
    expect(retryAfterMinutes(-5)).toBeNull();
  });
  it('words the wait', () => {
    expect(waitMinutesText(30)).toBe('1 minute');
    expect(waitMinutesText(600)).toBe('10 minutes');
    expect(waitMinutesText(null)).toBe('a few minutes');
  });
});
