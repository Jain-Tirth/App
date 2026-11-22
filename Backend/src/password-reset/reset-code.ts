import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/** The all-zero id the unknown-email path hashes against. */
export const NIL_ACCOUNT_ID = '00000000-0000-0000-0000-000000000000';

/** Six digits from the CSPRNG (never Math.random), leading zeros kept. */
export function generateResetCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/**
 * Keyed HMAC of the code bound to the account, hex encoded. The key is
 * server-side only, so a leaked table cannot be brute-forced offline over the
 * 10^6 code space.
 */
export function hashResetCode(key: string, userId: string, code: string): string {
  return createHmac('sha256', key).update(`code:${userId}:${code}`).digest('hex');
}

/** Keyed hash of an email for rate-limit counting; the address is not stored. */
export function emailRateKey(key: string, kind: string, email: string): string {
  return createHmac('sha256', key).update(`email:${kind}:${email}`).digest('hex');
}

/** Constant-time comparison of two hex digests of equal length. */
export function codeHashMatches(
  key: string,
  userId: string,
  code: string,
  storedHash: string,
): boolean {
  const candidate = Buffer.from(hashResetCode(key, userId, code), 'hex');
  const stored = Buffer.from(storedHash, 'hex');

  return candidate.length === stored.length && timingSafeEqual(candidate, stored);
}
