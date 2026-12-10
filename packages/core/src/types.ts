export type ProfileCreatedBy =
  | 'myself'
  | 'son'
  | 'daughter'
  | 'brother'
  | 'sister'
  | 'friend'
  | 'relative';

export type Gender = 'male' | 'female';

export type ConsentLanguage = 'en' | 'hi' | 'gu';

export interface ConsentInput {
  code: string;
  version: string;
  documentHash: string;
}

export interface ConsentDocument {
  code: string;
  version: string;
  hash: string;
  effectiveAt?: string;
  text: string;
}

export interface ConsentDocumentsResponse {
  language: ConsentLanguage;
  documents: ConsentDocument[];
}

export interface CurrentConsent extends ConsentDocument {
  accepted: boolean;
  grantedAt?: string | null;
  expiresAt?: string | null;
  expired: boolean;
  requiresReconsent: boolean;
}

export interface CurrentConsentsResponse {
  language: ConsentLanguage;
  consents: CurrentConsent[];
}

export interface ConsentRecord {
  id: string;
  code: string;
  version: string;
  language: ConsentLanguage;
  grantedAt: string;
  expiresAt: string;
  revokedAt?: string | null;
  source: 'registration' | 'api' | 'renewal';
}

export interface ConsentRecordsResponse {
  total: number;
  records: ConsentRecord[];
}

export type RecordedConsent = ConsentRecord;

export interface RegisterPayload {
  fullName: string;
  email: string;
  password: string;
  countryCode: string;
  mobileNumber: string;
  profileCreatedBy: ProfileCreatedBy;
  language?: ConsentLanguage;
  consents: ConsentInput[];
  /** Invite code from a referral link; ignored by the server when unknown. */
  referralCode?: string;
}

export type KycStatus =
  | 'consentGiven'
  | 'documentUploaded'
  | 'needsReview'
  | 'changesNeeded'
  | 'failed'
  | 'approved';

export type KycPurpose = 'kycPhoto' | 'kycId';

export type KycDocumentType =
  | 'aadhaar'
  | 'pan'
  | 'drivingLicence'
  | 'rationCard'
  | 'voterId'
  | 'other';

export interface KycMedia {
  mediaId: string;
  purpose: KycPurpose;
  contentType: string;
  sizeBytes: number;
  attachedAt: string;
}

export interface KycVerification {
  id: string;
  status: KycStatus;
  documentType: KycDocumentType | null;
  idNumberLast4: string | null;
  media: KycMedia[];
  createdAt?: string;
  updatedAt?: string;
}

export interface KycUploadTicket {
  mediaId: string;
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresAt: string;
}

export type ReviewDecisionKind = 'approved' | 'rejected' | 'changesRequested';

export interface ReviewDecision {
  decision: ReviewDecisionKind;
  reasonCode: string | null;
  notes: string | null;
  sections: string[];
  decidedAt: string | null;
}

export type ProfileReviewStatus =
  | 'draft'
  | 'submitted'
  | 'approved'
  | 'needsChanges'
  | 'rejected';

export interface RegisterResponse {
  message: string;
  userId: string;
  mobile: string;
  /** The masked email the code was sent to, e.g. a***@example.com. */
  otpSentTo?: string;
  otpExpiresAt: string;
  otpToken: string;
  otpCode?: string;
}

/** GET /profiles/me/checklist: items still missing before the profile can be submitted. */
export interface ProfileChecklist {
  status: ProfileReviewStatus;
  missing: string[];
}

export interface AppNotification {
  id: string;
  /** Catalogue code, e.g. interest.received (spec/06 section 6.2). */
  code: string;
  /** Legacy phase 1 type; null for events added in phase 2. */
  type: string | null;
  title: string;
  body: string;
  /** Deep link written by the backend as an /app/... path. */
  url: string | null;
  data: { url?: string; profileRef?: string; fields?: string[] } | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface VerifyOtpResponse {
  message: string;
  user: {
    id: string;
    email: string;
    name: string;
    mobile: string;
    role: string;
    accountStatus: string;
    mobileVerified: boolean;
    profileCreatedBy: string | null;
  };
  tokens: {
    accessToken: string;
    refreshToken: string;
  };
}

export interface LoginResponse extends VerifyOtpResponse {}

export interface ProfileCompletion {
  percentage: number;
  completedSteps: number;
  totalSteps: number;
}

export interface ProfileResponse {
  profile: {
    id: string;
    userId: string;
    profileUid: string | null;
    profileComplete: number;
    user: {
      id: string;
      name: string;
      email: string;
      mobile: string;
      gender: string | null;
      profileCreatedBy: string | null;
      accountStatus: string;
      profileReviewStatus: ProfileReviewStatus;
      rejectionReason?: string | null;
      reviewDecision?: ReviewDecision | null;
    };
    personalDetails: Record<string, unknown>;
    religiousDetails: Record<string, unknown>;
    locationDetails: Record<string, unknown>;
    professionalDetails: Record<string, unknown>;
    additionalDetails: Record<string, unknown>;
  } | null;
  completion: ProfileCompletion;
}

/** Story 6 result card. Carries profileRef only; never an internal id or profileUid. */
export interface DiscoveryCard {
  profileRef: string;
  firstName: string;
  age: number;
  city: string | null;
  religion: string | null;
  community: string | null;
  profession: string | null;
  photoRef: string | null;
  verified: boolean;
}

/** Story 6 profile detail. No contact field exists in this phase. */
export interface ProfileDetail extends DiscoveryCard {
  heightCm: number | null;
  maritalStatus: string | null;
  diet: string | null;
  spokenLanguages: string[];
  subcommunity: string | null;
  state: string | null;
  country: string | null;
  education: string | null;
  employmentType: string | null;
  familyStatus: string | null;
  aboutMyself: string | null;
  lookingFor: string | null;
}

export interface DiscoverySearchResponse {
  items: DiscoveryCard[];
  nextCursor: string | null;
}

export type InterestStatus = 'pending' | 'accepted' | 'declined' | 'withdrawn';
export type InterestTab = 'sent' | 'received';
export type InterestAction = 'accept' | 'decline' | 'withdraw';

/** Result of send, accept, decline and withdraw. */
export interface InterestView {
  id: string;
  status: InterestStatus;
  canChat: boolean;
  createdAt: string;
  respondedAt: string | null;
}

/** A list row: the other member as a story 6 card, plus the interest. */
export interface InterestListItem extends InterestView {
  member: DiscoveryCard;
}

export interface InterestListResponse {
  items: InterestListItem[];
  nextCursor: string | null;
}

/** Story 8 named shortlist. `profileCount` counts stored memberships, hidden profiles included. */
export interface Shortlist {
  id: string;
  name: string;
  isDefault: boolean;
  profileCount: number;
  createdAt: string;
}

export interface ShortlistProfilePage {
  items: DiscoveryCard[];
  nextCursor: string | null;
}

/** Story 9. The server also returns profileVisibility; the UI ignores it. */
export interface AccountSettingsResponse {
  language: 'en' | 'hi' | 'gu';
  notifications: Record<string, boolean>;
  profileVisibility?: string;
}

export interface ExportRequestAccepted {
  requestId: string;
  status: 'pending';
  expiresAt: string;
  downloadPath: string;
}

export interface DeleteRequestAccepted {
  status: 'pending';
  requestedAt: string;
  scheduledPurgeAt: string;
}

export type NotificationChannel = 'in_app' | 'email' | 'push' | 'sms';

export interface NotificationPreference {
  code: string;
  channel: NotificationChannel;
  enabled: boolean;
  mandatory: boolean;
}

export interface QuietHours {
  start: string;
  end: string;
  timeZone: string;
}

/** GET and PUT /notifications/preferences. */
export interface NotificationPreferences {
  preferences: NotificationPreference[];
  quietHours: QuietHours;
}

export type ConversationStatus = 'active' | 'frozen' | 'closed';

export interface ChatMessage {
  id: string;
  conversationId: string;
  mine: boolean;
  type: 'text' | 'image' | 'system';
  /** Null once the sender deleted it. */
  content: string | null;
  deleted: boolean;
  clientMessageId: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface Conversation {
  id: string;
  status: ConversationStatus;
  counterpart: { profileRef: string; firstName: string };
  lastMessage: { preview: string | null; deleted: boolean; mine: boolean; createdAt: string } | null;
  lastMessageAt: string | null;
  unreadCount: number;
  canSend: boolean;
}

export type ReportReason = 'fakeProfile' | 'harassment' | 'inappropriatePhoto' | 'spam' | 'underage' | 'scam' | 'other';

// ---------- billing (story 7b) ----------

export interface PlanPrice {
  id: string;
  currency: string;
  amountMinor: number;
  interval: 'month' | 'quarter' | 'halfYear' | 'year';
  durationDays: number;
  taxIncluded: boolean;
  taxRate: number;
}

export interface PlanCatalogue {
  billingEnabled: boolean;
  plans: Array<{
    code: string;
    name: Record<string, string>;
    description: Record<string, string>;
    entitlements: string[];
    limits: Record<string, number | null>;
    prices: PlanPrice[];
  }>;
}

export interface MyEntitlements {
  billingEnabled: boolean;
  plan: { code: string; name: Record<string, string> };
  membership: { status: 'active' | 'grace' | 'expired' | 'cancelled' | 'refunded'; planCode: string; endsAt: string; autoRenew: boolean } | null;
}

export interface OrderTicket {
  orderId: string;
  provider: 'razorpay' | 'fake';
  providerOrderId: string;
  checkoutKey: string;
  amountMinor: number;
  currency: string;
  planCode: string;
}

export interface PaymentProof {
  orderId: string;
  providerPaymentId: string;
  signature: string;
}

export interface InvoiceSummary {
  id: string;
  invoiceNumber: string;
  issuedAt: string;
  planName: string;
  amountMinor: number;
  currency: string;
  refundedMinor: number;
}

export interface Invoice extends InvoiceSummary {
  financialYear: string;
  baseMinor: number;
  taxMinor: number;
  taxRate: string;
  planCode: string;
  periodStart: string;
  periodEnd: string;
  buyerName: string;
  buyerEmail: string;
  buyerGstin: string | null;
  seller: { legalName?: string; address?: string; state?: string; gstin?: string };
}

export interface BiodataOptions {
  template: 'classic' | 'modern' | 'minimal';
  language: 'en' | 'hi' | 'gu';
  includeContact: boolean;
}

export interface ViewerCard extends DiscoveryCard {
  viewedAt: string;
}

export type ViewersResponse =
  | { locked: false; days: number | null; items: ViewerCard[] }
  | { locked: true; days: number; count: number };

export interface SavedSearch {
  id: string;
  name: string;
  filters: Record<string, string | number | boolean>;
  createdAt: string;
  lastRunAt: string;
  newCount: number;
  newCountCapped: boolean;
}

export type TicketCategory = 'account' | 'payment' | 'profile' | 'safety' | 'technical' | 'other';
export type TicketStatus = 'open' | 'pending' | 'resolved' | 'closed';

export interface SupportTicket {
  id: string;
  category: TicketCategory;
  subject: string;
  status: TicketStatus;
  priority: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SupportMessage {
  id: string;
  authorKind: 'member' | 'admin';
  body: string;
  createdAt: string;
}

/** Phase 3 story 1: the member's horoscope section (GET/PUT /profiles/me/horoscope). */
export type BirthTimeAccuracy = 'exact' | 'approximate' | 'unknown';
export type Dosh = 'yes' | 'no' | 'dontKnow' | null;
export interface Horoscope {
  birthDate: string;
  birthCountry: string | null;
  birthState: string | null;
  birthCity: string | null;
  /** Private to the member; the server never sends these for another member. */
  birthLatitude?: number | null;
  birthLongitude?: number | null;
  birthTimezone?: string | null;
  birthTime: string | null;
  birthTimeAccuracy: BirthTimeAccuracy | null;
  rashi: string | null;
  nakshatra: string | null;
  nakshatraPada: number | null;
  manglik: Dosh;
  dosh: Dosh;
  chartStyle: 'northIndian' | 'southIndian';
  matchMust: boolean;
  visibility: 'premium' | 'public';
  source: 'manual' | 'uploaded' | 'computed' | null;
  janampatri: { contentType: string; uploadedAt: string } | null;
}
export type HoroscopeInput = Partial<Pick<Horoscope, 'chartStyle' | 'matchMust' | 'visibility'>> & {
  birthCountry?: string;
  birthState?: string;
  birthCity?: string;
  birthLatitude?: number;
  birthLongitude?: number;
  birthTimezone?: string;
  birthTime?: string;
  birthTimeAccuracy?: BirthTimeAccuracy;
  rashi?: string;
  nakshatra?: string;
  nakshatraPada?: number;
};
/** Another member's horoscope (GET /profiles/:profileRef/horoscope). */
/** Step 1 of a janampatri upload: where the browser PUTs the file. */
export interface JanampatriTicket {
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresAt: string;
}
/** A short-lived signed link to a janampatri file. */
export interface JanampatriLink {
  url: string;
  expiresAt: string;
  contentType: string;
}
export type ViewedHoroscope =
  | { available: false; matchMust: boolean }
  | { available: true; locked: true; matchMust: boolean }
  | ({ available: true; locked: false; janampatriAvailable: boolean } & Omit<Horoscope, 'visibility' | 'source' | 'janampatri'>);

export interface GunaMilanKoota {
  code: string;
  name: string;
  points: number | null;
  max: number;
  verdict: 'good' | 'average' | 'poor' | 'pending';
  explanation: string;
}
export interface GunaMilanResult {
  total: number | null;
  max: 36;
  band: { code: string; label: string } | null;
  kootas: GunaMilanKoota[];
  doshas: {
    manglik: { bride: string; groom: string; compatible: boolean };
    nadi: { dosha: boolean; note?: string };
    bhakoot: { dosha: boolean; note?: string };
  };
  confidence: 'high' | 'medium' | 'low';
  notes: string[];
  engineVersion: string;
}
export type HoroscopeMatch =
  | { enabled: false }
  | { enabled: true; available: false; missing: 'yours' | 'theirs' }
  | { enabled: true; available: true; locked: true }
  | { enabled: true; available: true; locked: false; result: GunaMilanResult; disclaimer: string };

/** What a coupon does to one price, as the server computed it. */
export interface CouponQuote {
  code: string;
  currency: string;
  listMinor: number;
  discountMinor: number;
  baseMinor: number;
  taxMinor: number;
  amountMinor: number;
}
export interface MyReferrals {
  code: string;
  link: string;
  visits: number;
  joined: number;
  approved: number;
}

export type SuccessStoryStatus = 'awaitingPartner' | 'pendingReview' | 'published' | 'rejected' | 'declined' | 'withdrawn';

export interface MySuccessStory {
  id: string;
  displayNames: string;
  story: string;
  weddingMonth: string | null;
  city: string | null;
  status: SuccessStoryStatus;
  rejectReason: string | null;
  createdAt: string;
  publishedAt: string | null;
  isSubmitter: boolean;
  partnerConsented: boolean;
}

export interface PublicSuccessStory {
  id: string;
  displayNames: string;
  story: string;
  weddingMonth: string | null;
  city: string | null;
  publishedAt: string;
}

export interface NewSuccessStory {
  partnerProfileRef: string;
  displayNames: string;
  story: string;
  weddingMonth?: string;
  city?: string;
}

export interface OwnershipStatus {
  profileCreatedBy: string | null;
  pending: { id: string; newEmail: string; newMobile: string; expiresAt: string; createdAt: string } | null;
}

export interface OwnershipStart {
  currentPassword: string;
  newEmail: string;
  countryCode: string;
  mobileNumber: string;
}

export interface OwnershipStarted {
  transferId: string;
  expiresAt: string;
  sentTo: string;
  /** Returned only outside production. */
  code?: string;
}

export interface EliteIntroduction {
  id: string;
  note: string;
  status: 'awaitingClient' | 'awaitingCandidate' | 'introduced';
  createdAt: string;
  asClient: boolean;
  otherProfileRef: string | null;
  otherName: string;
}

export interface EliteMeeting {
  id: string;
  scheduledAt: string;
  durationMinutes: number;
  mode: 'phone' | 'video' | 'in_person';
  agenda: string;
  status: 'scheduled';
}

export interface EliteMe {
  client: { status: 'active' | 'paused'; rmFirstName: string } | null;
  introductions: EliteIntroduction[];
  meetings: EliteMeeting[];
}

// ---------- video calls and live events (phase 3 stories 6 and 7) ----------

export interface RoomToken {
  provider: 'agora' | 'dev';
  appId: string;
  channel: string;
  uid: number;
  token: string;
  expiresAt: string;
  canPublish: boolean;
}

export interface VideoCall {
  id: string;
  conversationId: string;
  mode: 'video' | 'audio';
  status: 'ringing' | 'active' | 'declined' | 'missed' | 'cancelled' | 'ended';
  direction: 'outgoing' | 'incoming';
  createdAt: string;
  answeredAt: string | null;
  endedAt: string | null;
}

export interface IncomingCall {
  id: string;
  mode: 'video' | 'audio';
  createdAt: string;
  caller: { profileRef: string; firstName: string };
}

export interface LiveEvent {
  id: string;
  title: string;
  description: string;
  startsAt: string;
  durationMinutes: number;
  capacity: number;
  registered: number;
  registeredByMe: boolean;
}

export interface EventMember {
  profileRef: string;
  firstName: string;
  age: number | null;
  city: string | null;
}
