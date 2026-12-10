import { routeForNotificationUrl } from '../lib/notifications';

export interface ShownPush {
  title: string;
  options: { body: string; tag: string; icon: string; badge: string; data: { route: string } };
}

const FALLBACK_ROUTE = '/notifications';

/**
 * Turns a decrypted push payload ({ title, body, url, tag } from the backend)
 * into what the service worker shows. Anything malformed still shows a generic
 * notice that opens the notification centre, never a raw payload.
 */
export function pushToNotification(raw: string | null): ShownPush {
  let parsed: Record<string, unknown> = {};
  try {
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    if (value && typeof value === 'object') parsed = value as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  const text = (key: string, max: number) =>
    typeof parsed[key] === 'string' ? (parsed[key] as string).slice(0, max) : '';
  const title = text('title', 120) || 'Dhobi Matrimony';
  const body = text('body', 240) || 'You have a new notification.';
  const route = routeForNotificationUrl(text('url', 512)) ?? FALLBACK_ROUTE;
  const tag = text('tag', 64) || 'notification';
  return {
    title,
    options: { body, tag, icon: '/android-chrome-192x192.png', badge: '/favicon-32x32.png', data: { route } },
  };
}

/** Only same-origin app routes may be opened from a notification click. */
export function clickRoute(data: unknown): string {
  const route = data && typeof data === 'object' ? (data as { route?: unknown }).route : undefined;
  return typeof route === 'string' && route.startsWith('/') && !route.startsWith('//') ? route : FALLBACK_ROUTE;
}
