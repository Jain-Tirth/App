import type { NotificationChannel, NotificationPreference } from '../types';

/**
 * Notification deep links are written by the backend as /app/... paths
 * (spec/06 section 6). This maps them onto the UserWeb routes. Anything that
 * is not a known, same-origin /app path returns null so the item is shown
 * without a link instead of navigating somewhere unexpected.
 */
export function routeForNotificationUrl(url: string | null | undefined): string | null {
  if (typeof url !== 'string' || !url.startsWith('/app')) return null;
  if (url.startsWith('//')) return null;
  const [path, query = ''] = url.split('?', 2);
  const params = new URLSearchParams(query);

  if (path === '/app' || path === '/app/') return '/app';
  if (path === '/app/settings') return '/settings';
  if (path === '/app/notifications') return '/notifications';
  if (path === '/app/chat') return '/chat';
  if (path === '/app/billing') return '/billing';
  if (path === '/app/biodata') return '/biodata';
  if (path === '/app/viewers') return '/discover/more';

  const support = /^\/app\/support\/([0-9a-f-]{36})$/i.exec(path);
  if (support) return `/support/${support[1]}`;
  if (path === '/app/support') return '/support';

  const chat = /^\/app\/chat\/([A-Za-z0-9-]{1,64})$/.exec(path);
  if (chat) return `/chat/${chat[1]}`;

  const profile = /^\/app\/profile\/([A-Za-z0-9_-]{1,64})$/.exec(path);
  if (profile) return `/profile/${profile[1]}`;

  if (path === '/app/interests') {
    const tab = params.get('tab');
    if (tab === 'sent' || tab === 'received') return `/interests?tab=${tab}`;
    if (tab === 'accepted') return '/interests?status=accepted';
    return '/interests';
  }
  return null;
}

export const CHANNEL_LABELS: Record<NotificationChannel, string> = {
  in_app: 'In app',
  email: 'Email',
  push: 'Push',
  sms: 'SMS',
};

export const CHANNEL_ORDER: readonly NotificationChannel[] = ['in_app', 'email', 'push', 'sms'];

/** "interest.received" becomes "Interest received"; "match.mutual" becomes "Match mutual". */
export function labelForCode(code: string): string {
  const known: Record<string, string> = {
    'account.otp': 'Sign-in codes',
    'account.welcome': 'Welcome',
    'profile.submitted': 'Profile submitted for review',
    'profile.approved': 'Profile approved',
    'profile.needs_changes': 'Profile needs changes',
    'profile.rejected': 'Profile not approved',
    'verification.failed': 'Verification failed',
    'interest.received': 'Interest received',
    'interest.accepted': 'Interest accepted',
    'interest.declined': 'Interest not accepted',
    'interest.expiring': 'Interest expiring',
    'match.mutual': 'Mutual match',
    'message.new': 'New message',
    'contact.revealed': 'Contact details shared',
    'profile.viewed': 'Profile viewed',
    'shortlist.updated': 'Shortlisted profile updated',
    'membership.expiring': 'Membership expiring',
    'membership.renewed': 'Membership renewed',
    'payment.failed': 'Payment failed',
    'report.outcome': 'Report outcome',
    'security.new_device': 'New device sign-in',
    'account.deletion_scheduled': 'Account deletion scheduled',
    'system.broadcast': 'Announcements',
    'profile.updated': 'Profile updated',
  };
  if (known[code]) return known[code];
  const words = code.replace(/[._]+/g, ' ').trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '';
}

export interface PreferenceRow {
  code: string;
  mandatory: boolean;
  channels: Partial<Record<NotificationChannel, boolean>>;
}

/** Groups the flat (code, channel) list into one row per code, keeping server order. */
export function groupPreferences(items: readonly NotificationPreference[]): PreferenceRow[] {
  const rows = new Map<string, PreferenceRow>();
  for (const item of items) {
    let row = rows.get(item.code);
    if (!row) {
      row = { code: item.code, mandatory: item.mandatory, channels: {} };
      rows.set(item.code, row);
    }
    row.channels[item.channel] = item.enabled;
  }
  return [...rows.values()];
}

/** Only the choices that differ from the loaded state, never a mandatory code. */
export function diffPreferences(
  before: readonly PreferenceRow[],
  after: readonly PreferenceRow[],
): Array<{ code: string; channel: NotificationChannel; enabled: boolean }> {
  const original = new Map(before.map((row) => [row.code, row]));
  const changes: Array<{ code: string; channel: NotificationChannel; enabled: boolean }> = [];
  for (const row of after) {
    if (row.mandatory) continue;
    const old = original.get(row.code);
    for (const channel of CHANNEL_ORDER) {
      const value = row.channels[channel];
      if (value === undefined) continue;
      if (old?.channels[channel] !== value) changes.push({ code: row.code, channel, enabled: value });
    }
  }
  return changes;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** HH:MM in 24-hour time, as the backend QuietHoursDto requires. */
export function isValidTime(value: string): boolean {
  return TIME.test(value);
}

/** Shortens "22:00:00" from Postgres to "22:00" for the time input. */
export function toTimeInput(value: string): string {
  return value.length >= 5 ? value.slice(0, 5) : value;
}
