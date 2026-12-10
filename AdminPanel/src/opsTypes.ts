/** Shapes of the phase 2 admin APIs (operations, support, taxonomy, broadcasts, security, billing). */

export interface MaintenanceState {
  enabled: boolean;
  message: string;
  until: string | null;
}

export interface MinVersions {
  web: string;
  android: string;
  ios: string;
}

export interface OpsState {
  maintenance: MaintenanceState;
  minVersion: MinVersions;
}

export interface FeatureFlag {
  key: string;
  description: string;
  enabled: boolean;
  updatedAt: string;
}

export const TICKET_STATUSES = ['open', 'pending', 'resolved', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export interface TicketSummary {
  id: string;
  category: string;
  subject: string;
  status: TicketStatus;
  priority: boolean;
  assignedTo: string | null;
  createdAt: string;
  updatedAt: string;
  memberFirstName: string;
}

export interface TicketMessage {
  id: string;
  authorKind: 'member' | 'admin';
  body: string;
  createdAt: string;
}

export interface TicketDetail extends Omit<TicketSummary, 'memberFirstName'> {
  userId: string;
  messages: TicketMessage[];
}

export const TAXONOMY_KINDS = ['religion', 'community', 'education', 'occupation', 'language'] as const;
export type TaxonomyKind = (typeof TAXONOMY_KINDS)[number];

export interface TaxonomyValue {
  id: string;
  kind: TaxonomyKind;
  value: string;
  labels: Record<string, string>;
  isActive: boolean;
  sortOrder: number;
}

export const BROADCAST_SEGMENTS = ['all', 'prime', 'free'] as const;
export type BroadcastSegment = (typeof BROADCAST_SEGMENTS)[number];

export interface BroadcastSummary {
  id: string;
  title: string;
  segment: BroadcastSegment;
  status: string;
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  createdAt: string;
  finishedAt: string | null;
}

export interface SecurityAlert {
  id: string;
  type: string;
  windowStart: string;
  windowMinutes: number;
  count: number;
  threshold: number;
  status: 'open' | 'acknowledged';
  createdAt: string;
  acknowledgedAt: string | null;
  meaning: string;
}

export interface EntitlementConfig {
  key: string;
  description: string;
  freeInLaunchMode: boolean;
}

export interface BillingConfig {
  billingEnabled: boolean;
  entitlements: EntitlementConfig[];
}

export interface Plan {
  code: string;
  name: Record<string, string>;
  entitlements: string[];
  limits: Record<string, number | null>;
  rank: number;
  isActive: boolean;
}

export interface Price {
  id: string;
  planCode: string;
  currency: string;
  amountMinor: number;
  interval: string;
  durationDays: number;
  taxIncluded: boolean;
  taxRate: string;
  isActive: boolean;
}

export interface MemberOrder {
  id: string;
  planCode: string;
  status: string;
  amountMinor: number;
  currency: string;
  createdAt: string;
  paidAt: string | null;
  refundedMinor: number;
}

export interface MemberMembership {
  id: string;
  planCode: string;
  source: string;
  status: string;
  startsAt: string;
  endsAt: string | null;
}

export const PRICE_INTERVALS = ['month', 'quarter', 'halfYear', 'year'] as const;
export type PriceInterval = (typeof PRICE_INTERVALS)[number];

export interface NewPrice {
  amountMinor: number;
  interval: PriceInterval;
  durationDays: number;
  taxRate: number;
  taxIncluded: boolean;
  isActive: boolean;
}

/** Printed on every tax invoice. */
export interface SellerDetails {
  legalName: string;
  address: string;
  state: string;
  gstin: string;
}

export interface MemberBilling {
  orders: MemberOrder[];
  memberships: MemberMembership[];
}

export const REPORT_STATUSES = ['open', 'upheld', 'dismissed'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export interface ReportSummary {
  id: string;
  reasonCode: string;
  priority: 'critical' | 'high' | 'medium';
  status: ReportStatus;
  createdAt: string;
  resolvedAt: string | null;
  targetUserId: string | null;
  targetFirstName: string | null;
  hiddenForReportsAt: string | null;
  standingReporters: number;
}

export interface ReportQueue {
  items: ReportSummary[];
  threshold: number;
  windowDays: number;
}

export interface EvidenceMessage {
  id: string;
  senderId: string;
  createdAt: string;
  deletedAt: string | null;
  text: string | null;
}

export interface ModerationStep {
  action: 'autoHide' | 'unhide' | 'reportUpheld' | 'reportDismissed';
  actorId: string | null;
  reportId: string | null;
  note: string | null;
  createdAt: string;
}

export interface ReportDetail extends Omit<ReportSummary, 'standingReporters'> {
  details: string | null;
  evidence: { messages?: EvidenceMessage[] };
  resolutionNote: string | null;
  reporterId: string | null;
  history: ModerationStep[];
}

export interface Coupon {
  id: string;
  code: string;
  kind: 'percent' | 'amount';
  value: number;
  planCodes: string[] | null;
  validFrom: string;
  validUntil: string | null;
  maxRedemptions: number | null;
  perUserLimit: number;
  isActive: boolean;
  description: string | null;
  redemptions: number;
  discountGivenMinor: number;
}
export interface NewCoupon {
  code: string;
  kind: 'percent' | 'amount';
  value: number;
  planCodes?: string[];
  validUntil?: string;
  maxRedemptions?: number;
  description?: string;
}
export interface ReferralSummary {
  totals: { visits: number; joined: number; approved: number; membersWithCodes: number };
  topReferrers: Array<{ userId: string; name: string; profileUid: string | null; joined: number; approved: number }>;
}

export const STORY_STATUSES = ['pendingReview', 'published', 'rejected', 'awaitingPartner', 'declined', 'withdrawn'] as const;
export type StoryStatus = (typeof STORY_STATUSES)[number];

export interface AdminSuccessStory {
  id: string;
  displayNames: string;
  story: string;
  weddingMonth: string | null;
  city: string | null;
  status: StoryStatus;
  createdAt: string;
  publishedAt: string | null;
  rejectReason: string | null;
  submitterProfileRef: string | null;
  partnerProfileRef: string | null;
}

export const EXPERIMENT_SURFACES = { ranking: ['random', 'newest', 'complete'], paywall: ['control', 'longest_first'] } as const;
export type ExperimentSurface = keyof typeof EXPERIMENT_SURFACES;

export interface ExperimentResult {
  variant: string;
  weight: number;
  assigned: number;
  opened: number;
  paywall: number;
  checkout: number;
  interested: number;
  paid: number;
  paidRate: number;
  paidZ: number | null;
}

export interface Experiment {
  id: string;
  key: string;
  surface: ExperimentSurface;
  description: string;
  variants: Array<{ name: string; weight: number }>;
  status: 'draft' | 'running' | 'stopped';
  startedAt: string | null;
  stoppedAt: string | null;
  createdAt: string;
  results: ExperimentResult[];
}

export interface Funnel {
  days: number;
  registered: number;
  verified: number;
  submitted: number;
  approved: number;
  sentInterest: number;
  matched: number;
  paid: number;
}

export interface Cohort {
  week: string;
  size: number;
  approved: number;
  paid: number;
  week1: number;
  week2: number;
  week3: number;
  week4: number;
}

export interface EliteClientRow {
  userId: string;
  status: 'active' | 'paused' | 'ended';
  startedAt: string;
  rmId: string | null;
  rmName: string | null;
  name: string;
  gender: string | null;
  profileRef: string | null;
  openIntroductions?: number;
  introduced?: number;
  nextMeetingAt?: string | null;
}

export interface EliteIntroductionRow {
  id: string;
  status: 'awaitingClient' | 'awaitingCandidate' | 'introduced' | 'declined' | 'withdrawn';
  note: string;
  declinedBy: 'client' | 'candidate' | null;
  createdAt: string;
  candidateName: string;
  candidateProfileRef: string | null;
}

export interface EliteMeetingRow {
  id: string;
  scheduledAt: string;
  durationMinutes: number;
  mode: 'phone' | 'video' | 'in_person';
  agenda: string;
  notes: string;
  status: 'scheduled' | 'done' | 'cancelled';
}

export interface EliteClientDetail {
  client: EliteClientRow;
  introductions: EliteIntroductionRow[];
  meetings: EliteMeetingRow[];
}

// ---------- live events (phase 3 story 7) ----------

export interface LiveEventRow {
  id: string;
  title: string;
  description: string;
  startsAt: string;
  durationMinutes: number;
  capacity: number;
  status: 'scheduled' | 'cancelled' | 'ended';
  registered: number;
  reports: number;
}

export interface LiveEventParticipant {
  userId: string;
  name: string;
  profileRef: string | null;
  status: 'registered' | 'withdrawn' | 'removed';
  muted: boolean;
}

export interface LiveEventDetail {
  event: Omit<LiveEventRow, 'registered' | 'reports'>;
  participants: LiveEventParticipant[];
  reports: Array<{ id: string; reasonCode: string; priority: string; status: string; details: string | null; createdAt: string; targetProfileRef: string | null }>;
}
