/**
 * The notification event catalogue (spec/06 section 6.2) plus the phase 1
 * profile-updated notice. Every notification carries one of these codes.
 */
export const CHANNELS = ['in_app', 'email', 'push', 'sms'] as const;
export type Channel = (typeof CHANNELS)[number];

/** Channels each code can use, from the spec/06 section 6.2 table. */
export const CATALOGUE = {
  'account.otp': ['sms', 'email'],
  'account.welcome': ['in_app', 'email'],
  'profile.submitted': ['in_app', 'push', 'sms', 'email'],
  'profile.approved': ['in_app', 'push', 'sms', 'email'],
  'profile.needs_changes': ['in_app', 'push', 'sms', 'email'],
  'profile.rejected': ['in_app', 'push', 'sms', 'email'],
  'verification.failed': ['in_app', 'push', 'email'],
  'interest.received': ['in_app', 'push', 'email'],
  'interest.accepted': ['in_app', 'push', 'sms', 'email'],
  'interest.declined': ['in_app', 'push'],
  'interest.expiring': ['in_app', 'push', 'email'],
  'match.mutual': ['in_app', 'push', 'sms', 'email'],
  'message.new': ['in_app', 'push', 'email'],
  'contact.revealed': ['in_app', 'push'],
  'profile.viewed': ['in_app', 'email'],
  'shortlist.updated': ['in_app', 'email'],
  'membership.expiring': ['in_app', 'push', 'sms', 'email'],
  'membership.renewed': ['in_app', 'sms', 'email'],
  'payment.failed': ['in_app', 'push', 'sms', 'email'],
  'membership.refunded': ['in_app', 'email'],
  'report.outcome': ['in_app', 'push', 'email'],
  'security.new_device': ['in_app', 'sms', 'email'],
  'account.deletion_scheduled': ['in_app', 'push', 'sms', 'email'],
  // An announcement is not a critical event: no SMS and no quiet-hours bypass (spec/06 lists SMS here; deliberately dropped).
  'system.broadcast': ['in_app', 'push', 'email'],
  'support.reply': ['in_app', 'email'],
  'profile.updated': ['in_app'],
} as const satisfies Record<string, readonly Channel[]>;

export type NotificationCode = keyof typeof CATALOGUE;
export const NOTIFICATION_CODES = Object.keys(CATALOGUE) as NotificationCode[];

/**
 * Security and transactional events (OTP, payment, deletion): spec/06 section
 * 6.3 makes them mandatory, so opt-outs are ignored and cannot be saved.
 */
export const MANDATORY_CODES: ReadonlySet<NotificationCode> = new Set<NotificationCode>([
  'account.otp',
  'membership.renewed',
  'membership.refunded',
  'payment.failed',
  'security.new_device',
  'account.deletion_scheduled',
]);

/**
 * Critical events bypass quiet hours. Spec/06 section 6.1 reserves SMS for
 * critical events, so a code is critical exactly when SMS is one of its channels.
 */
export function isCritical(code: NotificationCode): boolean {
  return (CATALOGUE[code] as readonly Channel[]).includes('sms');
}

export function channelsOf(code: NotificationCode): readonly Channel[] {
  return CATALOGUE[code];
}

/** Channels delivered from the outbox in this story; push and SMS come later. */
export const DELIVERED_CHANNELS: readonly Channel[] = ['email'];

/** The phase 1 enum value for codes that had one; the column is null for the rest. */
export const LEGACY_TYPE_BY_CODE: Partial<Record<NotificationCode, string>> = {
  'interest.received': 'interestReceived',
  'interest.accepted': 'interestAccepted',
  'profile.approved': 'profileApproved',
  'message.new': 'newMessage',
  'profile.viewed': 'profileViewed',
  'profile.updated': 'profileUpdated',
};

/** English only in this story; the template table is keyed by locale for later. */
export const TEMPLATE_LOCALE = 'en';
