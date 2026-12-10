import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { env } from '../config/env';

export const STEP_UP_FLAG = 'admin.newDeviceStepUp.enabled';
export const STEP_UP_CODE_MINUTES = 10;
export const STEP_UP_MAX_ATTEMPTS = 5;

const key = () => createHmac('sha256', env.admin.jwtSecret).update('admin-device-step-up-v1').digest('hex');

export const hashDevice = (adminId: string, deviceId: string) => createHmac('sha256', key()).update(`device:${adminId}:${deviceId}`).digest('hex');
export const hashCode = (challengeId: string, code: string) => createHmac('sha256', key()).update(`code:${challengeId}:${code}`).digest('hex');
export const newChallenge = () => ({ id: randomUUID(), code: String(randomInt(0, 1_000_000)).padStart(6, '0') });

export function codeMatches(challengeId: string, code: string, stored: string): boolean {
  const a = Buffer.from(hashCode(challengeId, code.trim()), 'hex');
  const b = Buffer.from(stored, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The visitor's country, only when a trusted proxy in front of the API adds one (Cloudflare's CF-IPCountry; Cloudflare overwrites it, so a caller cannot forge it. X-Country is ignored: any client can send it).
 * Without a trusted proxy the header could be forged, so it is ignored and only the device rule applies.
 */
export function proxyCountry(request: Pick<Request, 'headers'>, trustProxyHops = env.security.trustProxyHops): string | null {
  if (trustProxyHops <= 0) return null;
  const raw = request.headers['cf-ipcountry'];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim().toUpperCase();
  return value && /^[A-Z]{2}$/.test(value) && value !== 'XX' ? value : null;
}

export const maskEmail = (email: string) => email.replace(/^(.)(.*)(@.*)$/, (_m, first: string, rest: string, domain: string) => `${first}${'*'.repeat(Math.max(1, rest.length))}${domain}`);
