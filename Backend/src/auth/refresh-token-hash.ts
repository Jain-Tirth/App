import * as bcrypt from 'bcrypt';
import { createHash, timingSafeEqual } from 'node:crypto';

const PREFIX = 'sha256:';

/**
 * How a refresh token is stored. bcrypt reads only the first 72 bytes, and the first 72 characters of every JWT
 * for one member are identical (header and the start of the payload), so a bcrypt hash cannot tell two tokens of
 * the same member apart: a rotated-away token would still match. A SHA-256 of the whole token can. The token is a
 * long random-signed value, so a fast hash is enough here; there is nothing to brute force.
 */
export function hashRefreshToken(token: string): string {
  return PREFIX + createHash('sha256').update(token).digest('hex');
}

/** Compares a presented token with the stored value. Older sessions stored a bcrypt hash; they still work until the next refresh. */
export async function refreshTokenMatches(token: string, stored: string): Promise<boolean> {
  if (!stored.startsWith(PREFIX)) return bcrypt.compare(token, stored);
  const expected = Buffer.from(hashRefreshToken(token));
  const actual = Buffer.from(stored);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
