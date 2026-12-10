import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { BiodataOptions, Language, Template } from './biodata.types';

export interface SharePayload {
  userId: string;
  options: BiodataOptions;
  expiresAt: number;
}

/** Signs a share link: `base64url(json).hmac`. The key is derived from the JWT secret, never the secret itself. */
export function signShareToken(payload: SharePayload, secret: string): string {
  const body = Buffer.from(JSON.stringify({ u: payload.userId, t: payload.options.template, l: payload.options.language, c: payload.options.includeContact, e: payload.expiresAt })).toString('base64url');
  return `${body}.${shareMac(body, secret)}`;
}

function shareMac(body: string, secret: string): string {
  const key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), Buffer.from('dhobi-biodata-share-v1'), 32));
  return createHmac('sha256', key).update(body).digest('base64url');
}

/** Returns the payload only for an untampered, unexpired token; null otherwise (one outcome, no oracle). */
export function verifyShareToken(token: string, secret: string, now: number): SharePayload | null {
  const [body, mac, extra] = token.split('.');
  if (!body || !mac || extra !== undefined) return null;
  const expected = Buffer.from(shareMac(body, secret));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const raw = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { u?: unknown; t?: unknown; l?: unknown; c?: unknown; e?: unknown };
    if (typeof raw.u !== 'string' || typeof raw.t !== 'string' || typeof raw.l !== 'string' || typeof raw.c !== 'boolean' || typeof raw.e !== 'number') return null;
    if (raw.e <= now) return null;
    return { userId: raw.u, options: { template: raw.t as Template, language: raw.l as Language, includeContact: raw.c }, expiresAt: raw.e };
  } catch {
    return null;
  }
}
