/**
 * Profile fields whose change other members are told about. Only the field
 * names travel in a notification; old and new values are never stored or sent
 * (exact date of birth is premium data, see spec/03).
 */
export const TRACKED_PROFILE_FIELDS = [
  'dateOfBirth',
  'maritalStatus',
  'heightCm',
  'religion',
  'caste',
  'subcaste',
  'country',
  'state',
  'city',
  'education',
  'occupation',
  'annualIncomeRange',
] as const;

export type TrackedProfileField = (typeof TRACKED_PROFILE_FIELDS)[number];

export const TRACKED_FIELD_LABELS: Record<TrackedProfileField, string> = {
  dateOfBirth: 'Date of birth',
  maritalStatus: 'Marital status',
  heightCm: 'Height',
  religion: 'Religion',
  caste: 'Caste',
  subcaste: 'Subcaste',
  country: 'Country',
  state: 'State',
  city: 'City',
  education: 'Education',
  occupation: 'Occupation',
  annualIncomeRange: 'Annual income',
};

/** The tracked values of one member at one moment, as text (null when unset). */
export interface ProfileSnapshot {
  firstName: string;
  profileRef: string;
  reviewStatus: string;
  values: Record<TrackedProfileField, string | null>;
}

/** Tracked fields whose value differs between two snapshots, in a stable order. */
export function changedFields(
  before: ProfileSnapshot,
  after: ProfileSnapshot,
): TrackedProfileField[] {
  return TRACKED_PROFILE_FIELDS.filter(
    (field) => (before.values[field] ?? null) !== (after.values[field] ?? null),
  );
}

/** "Date of birth", "Date of birth and City", "Date of birth, City and Education". */
export function describeFields(fields: readonly TrackedProfileField[]): string {
  const labels = fields.map((field, index) =>
    index === 0 ? TRACKED_FIELD_LABELS[field] : TRACKED_FIELD_LABELS[field].toLowerCase(),
  );

  if (labels.length <= 1) {
    return labels.join('');
  }

  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

export type NotificationType =
  | 'interestReceived'
  | 'interestAccepted'
  | 'profileApproved'
  | 'newMessage'
  | 'profileViewed'
  | 'profileUpdated';

export interface NotificationView {
  id: string;
  /** Catalogue code (spec/06 section 6.2). */
  code: string;
  /** Phase 1 kind, null for codes it cannot name. */
  type: NotificationType | null;
  title: string;
  body: string;
  /** Deep link, an /app/... path (also in data.url). */
  url: string | null;
  data: Record<string, unknown> | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export const NOTIFICATIONS_LIST_LIMIT = 50;
