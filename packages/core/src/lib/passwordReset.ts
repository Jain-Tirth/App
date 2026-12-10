/**
 * Pure helpers for the forgot and reset password screens. Nothing here stores
 * or logs the code or a password.
 */

export const RESET_CODE_LENGTH = 6;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 20;
const EMAIL_MAX_LENGTH = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** True for an address that looks like name@host.tld after trimming. */
export function isValidEmail(value: string): boolean {
  const email = value.trim();
  return email.length > 0 && email.length <= EMAIL_MAX_LENGTH && EMAIL_SHAPE.test(email);
}

/** Keeps only digits, at most six: a paste of "The code is 123 456" becomes "123456". */
export function normaliseResetCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, RESET_CODE_LENGTH);
}

export function isCompleteResetCode(code: string): boolean {
  return /^\d{6}$/.test(code);
}

/** Same rule as registration: 8 to 20 characters. */
export function isValidNewPassword(password: string): boolean {
  return password.length >= PASSWORD_MIN_LENGTH && password.length <= PASSWORD_MAX_LENGTH;
}

/** Whole minutes from a Retry-After value in seconds, rounded up, at least 1; null when unusable. */
export function retryAfterMinutes(seconds: number | null | undefined): number | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return null;
  return Math.max(1, Math.ceil(seconds / 60));
}

/** "1 minute", "5 minutes" or, when the value is missing or invalid, "a few minutes". */
export function waitMinutesText(seconds: number | null | undefined): string {
  const minutes = retryAfterMinutes(seconds);
  if (minutes === null) return 'a few minutes';
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}
