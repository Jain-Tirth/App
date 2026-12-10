import type { Request } from 'express';

export interface ClientRequestContext {
  ip: string;
  userAgent: string;
  language?: string;
}

/**
 * The caller's address as Express resolved it. Express honours `trust proxy` (set from TRUST_PROXY_HOPS in main.ts),
 * so behind N trusted proxies it takes the right X-Forwarded-For entry and otherwise the socket address. The raw header
 * is never read here: any client can send it, so trusting its first value let callers forge audit IPs and dodge per-IP limits.
 */
export function getClientIp(request: Request): string {
  return request.ip ?? request.socket?.remoteAddress ?? '';
}

export function getUserAgent(request: Request): string {
  const userAgent = request.headers['user-agent'];
  return typeof userAgent === 'string' ? userAgent : '';
}

export function getRequestedLanguage(
  request: Request,
  explicitLanguage?: string,
): string | undefined {
  return explicitLanguage ?? parseAcceptLanguage(request.headers['accept-language']);
}

export function parseAcceptLanguage(
  header: string | string[] | undefined,
): string | undefined {
  if (!header) {
    return undefined;
  }

  const value = Array.isArray(header) ? header.join(',') : header;
  const first = value.split(',')[0]?.split(';')[0]?.trim().toLowerCase();

  if (!first) {
    return undefined;
  }

  return first.split('-')[0];
}

export function getClientRequestContext(
  request: Request,
  language?: string,
): ClientRequestContext {
  return {
    ip: getClientIp(request),
    userAgent: getUserAgent(request),
    language: getRequestedLanguage(request, language),
  };
}
