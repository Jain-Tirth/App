import type { PushKeys } from './web-push.crypto';

export const PUSH_SENDER = Symbol('PUSH_SENDER');

export interface PushTarget extends PushKeys {
  endpoint: string;
}

/** What the service worker shows. `url` is the backend /app/... deep link. */
export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export interface PushSender {
  readonly enabled: boolean;
  /** The VAPID public key browsers subscribe with; null when push is off. */
  readonly publicKey: string | null;
  send(target: PushTarget, payload: PushPayload, options: { urgent: boolean }): Promise<void>;
}

/**
 * The push service refused or could not be reached. `gone` (404 or 410) means
 * the subscription is dead and must be revoked, never retried.
 */
export class PushDeliveryError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'PushDeliveryError';
  }

  get gone(): boolean {
    return this.status === 404 || this.status === 410;
  }
}

/**
 * The browser push services an endpoint may point at. A subscription to any
 * other host is refused: the server POSTs to the endpoint, so an open list
 * would let a member make the API call arbitrary URLs (SSRF).
 */
export const PUSH_SERVICE_HOSTS: readonly RegExp[] = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.push\.apple\.com$/,
];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
  return PUSH_SERVICE_HOSTS.some((host) => host.test(url.hostname));
}
