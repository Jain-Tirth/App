import { describe, expect, it } from 'vitest';
import { ApiError } from '../apiError';
import {
  CODE_MESSAGES,
  CONTEXT_CODE_BUILDERS,
  CONTEXT_CODE_MESSAGES,
  GENERIC_MESSAGE,
  describeError,
  type ErrorContext,
} from './messages';

// A quantity followed by "characters" or "minutes" is not a status number.
const FORBIDDEN: RegExp[] = [
  /[{}]/,
  /Error:/,
  /HTTP/,
  /\b[1-5]\d{2}\b(?!\s+(?:characters|minutes))/,
  /[A-Z]{2,}_[A-Z_]+/,
  /undefined/,
];

const CONTEXTS: ErrorContext[] = ['forgotPassword', 'resetPassword'];

function say(
  code: string,
  status: number,
  context: ErrorContext,
  details: unknown = null,
  retryAfter: number | null = null,
) {
  return describeError(new ApiError({ code, status, details, retryAfter, requestId: 'req-9' }), context);
}

function expectClean(text: string) {
  for (const pattern of FORBIDDEN) expect(pattern.test(text), `${pattern} in "${text}"`).toBe(false);
  expect(text).not.toContain('req-9');
}

describe('reset password messages', () => {
  it('fixes the exact sentences', () => {
    expect(say('INVALID_RESET_CODE', 400, 'resetPassword').message).toBe(
      'That code is not correct or has expired. Check the code or request a new one.',
    );
    expect(say('PASSWORD_UNCHANGED', 400, 'resetPassword').message).toBe(
      'Choose a password that is different from your current one.',
    );
    expect(say('PASSWORD_RESET_UNAVAILABLE', 503, 'forgotPassword').message).toBe(
      'Password reset is not available right now. Please try again later or contact support.',
    );
    expect(say('PASSWORD_RESET_UNAVAILABLE', 503, 'resetPassword').message).toBe(
      'Password reset is not available right now. Please try again later or contact support.',
    );
    expect(say('VALIDATION_ERROR', 400, 'forgotPassword').message).toBe('Enter a valid email address.');
  });

  it('turns Retry-After seconds into minutes in both contexts', () => {
    for (const context of CONTEXTS) {
      expect(say('RATE_LIMITED', 429, context, null, 1200).message).toBe(
        'Too many attempts. Please wait 20 minutes before trying again.',
      );
      expect(say('RATE_LIMITED', 429, context, null, 61).message).toBe(
        'Too many attempts. Please wait 2 minutes before trying again.',
      );
      expect(say('RATE_LIMITED', 429, context, null, null).message).toBe(
        'Too many attempts. Please wait a few minutes before trying again.',
      );
    }
  });

  it('keys the reset validation case on the issues, not a fields map', () => {
    const passwordIssue = say('VALIDATION_ERROR', 400, 'resetPassword', {
      issues: ['newPassword must be longer than or equal to 8 characters'],
    });
    expect(passwordIssue.message).toBe('Use 8 to 20 characters.');
    expect(passwordIssue.fields).toEqual({ newPassword: 'Use 8 to 20 characters.' });
    const codeIssue = say('VALIDATION_ERROR', 400, 'resetPassword', {
      issues: ['code must be longer than or equal to 1 characters'],
    });
    expect(codeIssue.fields).toEqual({ code: 'Enter the 6 digit code.' });
    expect(say('VALIDATION_ERROR', 400, 'resetPassword', { issues: ['surprise is odd'] }).message).toBe(
      'Some details look incorrect. Please check what you entered and try again.',
    );
  });

  it('has table entries for the new codes', () => {
    for (const code of ['INVALID_RESET_CODE', 'PASSWORD_UNCHANGED', 'PASSWORD_RESET_UNAVAILABLE']) {
      expect(CODE_MESSAGES[code], code).toBeTypeOf('function');
    }
    expect(CONTEXT_CODE_BUILDERS['resetPassword:RATE_LIMITED']).toBeTypeOf('function');
    expect(CONTEXT_CODE_MESSAGES['forgotPassword:VALIDATION_ERROR']).toBeTypeOf('string');
  });

  it('stays clean for every code in both contexts and several statuses', () => {
    const codes = [...Object.keys(CODE_MESSAGES), 'SOMETHING_NEW'];
    for (const context of CONTEXTS) {
      for (const code of codes) {
        for (const status of [0, 400, 401, 403, 404, 409, 429, 500, 503]) {
          for (const retryAfter of [null, 1, 90, 7200]) {
            const details = { issues: ['newPassword is short'], retryAfterSeconds: 90 };
            expectClean(say(code, status, context, details, retryAfter).message);
          }
        }
      }
    }
  });

  it('answers an unknown code or a foreign error with the generic message only', () => {
    for (const context of CONTEXTS) {
      expect(say('SOMETHING_NEW', 418, context).message).toBe(GENERIC_MESSAGE);
      expect(describeError(new Error('boom {"x":1}'), context).message).toBe(GENERIC_MESSAGE);
    }
  });
});
