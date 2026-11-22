/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import { AdminApiError } from './adminApiError';
import {
  GENERIC_MESSAGE,
  PASSWORD_RESET_ERROR_MESSAGES,
  describeForgotPasswordError,
  describeResetPasswordError,
} from './messages';

// A quantity followed by "characters" or "minutes" is not a status number.
const FORBIDDEN: Array<[string, RegExp]> = [
  ['curly brace', /[{}]/],
  ['Error:', /Error:/],
  ['HTTP', /HTTP/],
  ['status number', /\b[1-5]\d{2}\b(?!\s+(?:characters|minutes))/],
  ['UPPER_SNAKE code', /[A-Z]{2,}_[A-Z_]+/],
  ['undefined', /undefined/],
];

function expectClean(text: string) {
  expect(text.length).toBeGreaterThan(10);
  for (const [label, pattern] of FORBIDDEN) {
    expect(pattern.test(text), `${label} in "${text}"`).toBe(false);
  }
}

const CODES = [
  ...Object.keys(PASSWORD_RESET_ERROR_MESSAGES),
  'VALIDATION_ERROR',
  'RATE_LIMITED',
  'SOMETHING_NEW',
];

describe('password reset error messages (admin)', () => {
  it('fixes the exact sentences', () => {
    const error = (code: string, status = 400) => new AdminApiError({ code, status });
    expect(describeResetPasswordError(error('INVALID_RESET_CODE')).message).toBe(
      'That code is not correct or has expired. Check the code or request a new one.',
    );
    expect(describeResetPasswordError(error('PASSWORD_UNCHANGED')).message).toBe(
      'Choose a password that is different from your current one.',
    );
    for (const describe of [describeForgotPasswordError, describeResetPasswordError]) {
      expect(describe(error('PASSWORD_RESET_UNAVAILABLE', 503)).message).toBe(
        'Password reset is not available right now. Please try again later or contact support.',
      );
    }
  });

  it('turns Retry-After seconds into whole minutes', () => {
    const limited = (retryAfter: number | null) =>
      describeResetPasswordError(new AdminApiError({ code: 'RATE_LIMITED', status: 429, retryAfter })).message;
    expect(limited(1200)).toBe('Too many attempts. Please wait 20 minutes before trying again.');
    expect(limited(61)).toBe('Too many attempts. Please wait 2 minutes before trying again.');
    expect(limited(null)).toBe('Too many attempts. Please wait a few minutes before trying again.');
    expect(
      describeForgotPasswordError(new AdminApiError({ code: 'RATE_LIMITED', status: 429, retryAfter: 30 })).message,
    ).toBe('Too many attempts. Please wait 1 minute before trying again.');
  });

  it('keys the validation case on the issues, not a fields map', () => {
    const view = describeResetPasswordError(
      new AdminApiError({
        code: 'VALIDATION_ERROR',
        status: 400,
        issues: ['newPassword must be shorter than or equal to 20 characters'],
      }),
    );
    expect(view).toEqual({ message: 'Use 8 to 20 characters.', field: 'newPassword' });
    expect(
      describeForgotPasswordError(new AdminApiError({ code: 'VALIDATION_ERROR', status: 400 })).message,
    ).toBe('Enter a valid email address.');
  });

  it('keeps every message clean for every code and status', () => {
    for (const text of Object.values(PASSWORD_RESET_ERROR_MESSAGES)) expectClean(text);
    for (const status of [0, 400, 401, 403, 404, 429, 500, 503]) {
      for (const code of CODES) {
        for (const retryAfter of [null, 1, 90, 7200]) {
          const error = new AdminApiError({ code, status, retryAfter, issues: ['newPassword is short'] });
          expectClean(describeForgotPasswordError(error).message);
          expectClean(describeResetPasswordError(error).message);
        }
      }
    }
  });

  it('answers an unknown code or a foreign error with the generic message only', () => {
    expect(describeResetPasswordError(new AdminApiError({ code: 'WEIRD_CODE', status: 418 })).message).toBe(
      GENERIC_MESSAGE,
    );
    expect(describeForgotPasswordError(new Error('boom {"x":1}')).message).toBe(GENERIC_MESSAGE);
  });
});

describe('password reset pages render no raw errors', () => {
  const SOURCES = import.meta.glob<string>(
    ['../pages/ForgotPasswordPage.tsx', '../pages/ResetPasswordPage.tsx', '../components/FormAlert.tsx'],
    { query: '?raw', import: 'default', eager: true },
  );
  const read = (file: string) => SOURCES[`../${file}`] ?? '';
  const FILES = ['pages/ForgotPasswordPage.tsx', 'pages/ResetPasswordPage.tsx', 'components/FormAlert.tsx'];

  it.each(FILES)('%s never reads or renders .message of a caught value', (file) => {
    expect(Object.keys(SOURCES)).toHaveLength(3);
    const source = read(file);
    expect(source.length).toBeGreaterThan(0);
    expect(source).not.toMatch(/\b(?:err|error|e|ex|cause)\.message\b/);
    expect(source).not.toMatch(/\.message\s*\}/);
  });

  it.each(['pages/ForgotPasswordPage.tsx', 'pages/ResetPasswordPage.tsx'])(
    '%s maps the caught value before setting error state',
    (file) => {
      const source = read(file);
      expect(source).toMatch(/describe(?:Forgot|Reset)PasswordError\(err\)/);
    },
  );
});
