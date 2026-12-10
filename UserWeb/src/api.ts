import type {
  TicketStatus,
  BiodataOptions,
  Horoscope,
  HoroscopeInput,
  HoroscopeMatch,
  CouponQuote,
  MyReferrals,
  EliteMe,
  EventMember,
  IncomingCall,
  LiveEvent,
  RoomToken,
  VideoCall,
  MySuccessStory,
  NewSuccessStory,
  OwnershipStart,
  OwnershipStarted,
  OwnershipStatus,
  PublicSuccessStory,
  SuccessStoryStatus,
  JanampatriLink,
  JanampatriTicket,
  ViewedHoroscope,
  SupportMessage,
  SupportTicket,
  TicketCategory,
  SavedSearch,
  ViewersResponse,
  AccountSettingsResponse,
  DeleteRequestAccepted,
  ExportRequestAccepted,
  ConsentDocumentsResponse,
  ConsentInput,
  ConsentRecordsResponse,
  CurrentConsentsResponse,
  KycDocumentType,
  KycPurpose,
  KycUploadTicket,
  KycVerification,
  LoginResponse,
  AppNotification,
  ChatMessage,
  Conversation,
  ConversationStatus,
  ReportReason,
  NotificationChannel,
  NotificationPreferences,
  QuietHours,
  DiscoveryCard,
  DiscoverySearchResponse,
  InterestListResponse,
  InterestStatus,
  InterestView,
  ProfileDetail,
  ProfileChecklist,
  ProfileResponse,
  RecordedConsent,
  RegisterPayload,
  RegisterResponse,
  Shortlist,
  ShortlistProfilePage,
  VerifyOtpResponse,
  Invoice,
  InvoiceSummary,
  MyEntitlements,
  OrderTicket,
  PaymentProof,
  PlanCatalogue,
} from './types';
import { env } from './config/env';
import { APP_VERSION } from './config/version';
import { ApiError } from './apiError';
import { buildSearchParams } from './lib/discovery';
import { readScheduledPurgeAt, type SettingsPatch } from './lib/accountSettings';

export { ApiError } from './apiError';

const DEFAULT_TIMEOUT_MS = 20_000;

let notApprovedListener: (() => void) | null = null;

/** Registers the one app-level reaction to PROFILE_NOT_APPROVED (refresh the profile, re-route). */
export function onProfileNotApproved(listener: (() => void) | null): void {
  notApprovedListener = listener;
}

let deletionPendingListener: ((scheduledPurgeAt: string | null) => void) | null = null;

/**
 * Registers the one app-level reaction to a 403 ACCOUNT_DELETION_PENDING from
 * any call: the app shows the deleted-pending screen with the purge date.
 */
export function onAccountDeletionPending(
  listener: ((scheduledPurgeAt: string | null) => void) | null,
): void {
  deletionPendingListener = listener;
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

function headerValue(response: Response, name: string): string | null {
  return response.headers?.get?.(name) ?? null;
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

async function send(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (cause) {
    const aborted = cause instanceof Error && cause.name === 'AbortError';
    throw new ApiError({ code: aborted ? 'TIMEOUT' : 'NETWORK_ERROR', status: 0 });
  } finally {
    clearTimeout(timer);
  }
}

function toApiError(response: Response, text: string): ApiError {
  const retryAfter = parseRetryAfter(headerValue(response, 'retry-after'));
  const headerRequestId = headerValue(response, 'x-request-id');
  const parsed = parseJson(text);

  if (parsed.ok && parsed.value && typeof parsed.value === 'object') {
    const body = parsed.value as {
      code?: unknown;
      details?: unknown;
      requestId?: unknown;
    };
    if (typeof body.code === 'string' && body.code.length > 0) {
      return new ApiError({
        code: body.code,
        status: response.status,
        details: body.details ?? null,
        retryAfter,
        requestId: typeof body.requestId === 'string' ? body.requestId : headerRequestId,
      });
    }
  }

  return new ApiError({
    code: 'NON_JSON_RESPONSE',
    status: response.status,
    retryAfter,
    requestId: headerRequestId,
  });
}

/** Runs the app-level reactions that any failed call can trigger, then hands the error back. */
function reactToError(apiError: ApiError): ApiError {
  if (apiError.code === 'PROFILE_NOT_APPROVED') notApprovedListener?.();
  if (apiError.code === 'ACCOUNT_DELETION_PENDING') {
    deletionPendingListener?.(readScheduledPurgeAt(apiError.details));
  }
  return apiError;
}

/**
 * Fetches the export archive with the Bearer token and returns it as a Blob, so
 * the caller can save it without ever rendering or parsing it.
 */
async function fetchBlob(path: string, token: string): Promise<Blob> {
  const response = await send(
    `${env.apiBaseUrl}${path}`,
    { headers: { Authorization: `Bearer ${token}` } },
    DEFAULT_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw reactToError(toApiError(response, await response.text()));
  }
  return response.blob();
}

export async function request<T>(
  path: string,
  options: RequestInit & { timeoutMs?: number } = {},
  token?: string,
): Promise<T> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, headers, ...init } = options;
  const response = await send(
    `${env.apiBaseUrl}${path}`,
    {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        // Lets the server ask a build that is too old to update (minimum-version gate).
        'X-App-Platform': 'web',
        'X-App-Version': APP_VERSION,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...((headers as Record<string, string> | undefined) ?? {}),
      },
    },
    timeoutMs,
  );

  const text = await response.text();

  if (!response.ok) {
    throw reactToError(toApiError(response, text));
  }

  if (response.status === 204 || text.trim() === '') {
    return undefined as T;
  }

  const parsed = parseJson(text);
  if (!parsed.ok) {
    throw new ApiError({
      code: 'NON_JSON_RESPONSE',
      status: response.status,
      requestId: headerValue(response, 'x-request-id'),
    });
  }
  return parsed.value as T;
}

/** Fetches a binary document (the biodata PDF) with the member's token; errors are the same envelope as JSON calls. */
export async function requestBlob(path: string, token: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Blob> {
  const response = await send(`${env.apiBaseUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } }, timeoutMs);
  if (!response.ok) throw reactToError(toApiError(response, await response.text()));
  return response.blob();
}

/**
 * Sends raw bytes to a presigned storage URL. Storage is a different origin
 * and must see only the headers the ticket names: no Bearer token and no JSON
 * content type.
 */
export async function putToStorage(
  url: string,
  headers: Record<string, string>,
  body: Blob,
  timeoutMs = 120_000,
): Promise<void> {
  const response = await send(url, { method: 'PUT', headers, body }, timeoutMs);
  if (!response.ok) {
    throw new ApiError({
      code: 'HTTP_ERROR',
      status: response.status,
      requestId: null,
    });
  }
}

function json(body: unknown): { body: string } {
  return { body: JSON.stringify(body) };
}

export interface InterestListQuery {
  status?: InterestStatus | '';
  limit?: number;
  cursor?: string | null;
}

function interestQuery(query: InterestListQuery): string {
  const params = new URLSearchParams();
  if (query.status) params.set('status', query.status);
  if (typeof query.limit === 'number') params.set('limit', String(query.limit));
  if (query.cursor) params.set('cursor', query.cursor);
  const text = params.toString();
  return text ? `?${text}` : '';
}

export const api = {
  register(payload: RegisterPayload) {
    return request<RegisterResponse>('/auth/register', { method: 'POST', ...json(payload) });
  },
  resendOtp(countryCode: string, mobileNumber: string) {
    return request<RegisterResponse>('/auth/otp/resend', {
      method: 'POST',
      ...json({ countryCode, mobileNumber }),
    });
  },
  verifyOtp(countryCode: string, mobileNumber: string, otpCode: string, otpToken: string) {
    return request<VerifyOtpResponse>('/auth/otp/verify', {
      method: 'POST',
      ...json({ countryCode, mobileNumber, otpCode, otpToken }),
    });
  },
  /** Ends this device's server session (clears the stored refresh token). */
  logout(token: string) {
    return request<{ message: string }>('/auth/logout', { method: 'POST' }, token);
  },
  getChecklist(token: string) {
    return request<ProfileChecklist>('/profiles/me/checklist', {}, token);
  },
  getNotifications(token: string) {
    return request<{ items: AppNotification[] }>('/notifications', {}, token);
  },
  getUnreadNotificationCount(token: string) {
    return request<{ count: number }>('/notifications/unread-count', {}, token);
  },
  markAllNotificationsRead(token: string) {
    return request<{ updated: number }>('/notifications/read-all', { method: 'POST' }, token);
  },
  markNotificationRead(token: string, id: string) {
    return request<{ ok: true }>(
      `/notifications/${encodeURIComponent(id)}/read`,
      { method: 'POST' },
      token,
    );
  },
  getEntitlements(token: string) {
    return request<MyEntitlements>('/entitlements/me', {}, token);
  },
  getPlans(token: string) {
    return request<PlanCatalogue>('/billing/plans', {}, token);
  },
  createOrder(token: string, planPriceId: string, gstin?: string, couponCode?: string) {
    return request<OrderTicket>(
      '/billing/orders',
      { method: 'POST', ...json({ planPriceId, ...(gstin ? { gstin } : {}), ...(couponCode ? { couponCode } : {}) }) },
      token,
    );
  },
  checkCoupon(token: string, planPriceId: string, code: string) {
    return request<CouponQuote>('/billing/coupons/check', { method: 'POST', ...json({ planPriceId, code }) }, token);
  },
  myReferrals(token: string) {
    return request<MyReferrals>('/referrals/me', {}, token);
  },
  recordReferralVisit(code: string) {
    return request<void>('/referrals/visits', { method: 'POST', ...json({ code }) });
  },
  mySuccessStories(token: string) {
    return request<{ items: MySuccessStory[] }>('/success-stories/mine', {}, token);
  },
  submitSuccessStory(token: string, story: NewSuccessStory) {
    return request<{ id: string; status: SuccessStoryStatus }>('/success-stories', { method: 'POST', ...json(story) }, token);
  },
  answerSuccessStory(token: string, id: string, action: 'consent' | 'decline' | 'withdraw') {
    return request<{ id: string; status: SuccessStoryStatus }>(`/success-stories/${encodeURIComponent(id)}/${action}`, { method: 'POST' }, token);
  },
  publicSuccessStories() {
    return request<{ items: PublicSuccessStory[] }>('/public/success-stories');
  },
  ownershipStatus(token: string) {
    return request<OwnershipStatus>('/account/ownership-transfer', {}, token);
  },
  startOwnershipTransfer(token: string, body: OwnershipStart) {
    return request<OwnershipStarted>('/account/ownership-transfer', { method: 'POST', ...json(body) }, token);
  },
  cancelOwnershipTransfer(token: string) {
    return request<void>('/account/ownership-transfer', { method: 'DELETE' }, token);
  },
  acceptOwnershipTransfer(body: { transferId: string; code: string; newPassword: string }) {
    return request<{ message: string; email: string }>('/ownership-transfer/accept', { method: 'POST', ...json(body) });
  },
  verifyPayment(token: string, proof: PaymentProof) {
    return request<{ status: 'paid'; alreadyApplied: boolean; membership: { planCode: string; startsAt: string; endsAt: string } }>(
      '/billing/verify',
      { method: 'POST', ...json(proof) },
      token,
    );
  },
  /** Development only (fake payment provider). */
  simulatePayment(token: string, orderId: string) {
    return request<PaymentProof>('/billing/dev/simulate-payment', { method: 'POST', ...json({ orderId }) }, token);
  },
  listInvoices(token: string) {
    return request<{ items: InvoiceSummary[] }>('/billing/invoices', {}, token);
  },
  getInvoice(token: string, id: string) {
    return request<Invoice>(`/billing/invoices/${encodeURIComponent(id)}`, {}, token);
  },
  cancelMembership(token: string) {
    return request<{ status: 'cancelled'; endsAt: string }>('/billing/membership/cancel', { method: 'POST' }, token);
  },
  getHoroscope(token: string) {
    return request<Horoscope>('/profiles/me/horoscope', {}, token);
  },
  saveHoroscope(token: string, input: HoroscopeInput) {
    return request<Horoscope>('/profiles/me/horoscope', { method: 'PUT', ...json(input) }, token);
  },
  viewHoroscope(token: string, profileRef: string) {
    return request<ViewedHoroscope>(`/profiles/${encodeURIComponent(profileRef)}/horoscope`, {}, token);
  },
  matchHoroscope(token: string, profileRef: string) {
    return request<HoroscopeMatch>(`/profiles/${encodeURIComponent(profileRef)}/horoscope/match`, {}, token);
  },
  requestJanampatriUpload(token: string, payload: { contentType: string; sizeBytes: number }) {
    return request<JanampatriTicket>('/profiles/me/horoscope/janampatri/uploads', { method: 'POST', ...json(payload) }, token);
  },
  completeJanampatriUpload(token: string, checksum: string) {
    return request<Horoscope>('/profiles/me/horoscope/janampatri/complete', { method: 'POST', ...json({ checksum }) }, token);
  },
  ownJanampatri(token: string) {
    return request<JanampatriLink>('/profiles/me/horoscope/janampatri', {}, token);
  },
  removeJanampatri(token: string) {
    return request<void>('/profiles/me/horoscope/janampatri', { method: 'DELETE' }, token);
  },
  viewJanampatri(token: string, profileRef: string) {
    return request<JanampatriLink>(`/profiles/${encodeURIComponent(profileRef)}/horoscope/janampatri`, {}, token);
  },
  getBiodataPreferences(token: string) {
    return request<BiodataOptions>('/biodata/preferences', {}, token);
  },
  saveBiodataPreferences(token: string, options: Partial<BiodataOptions>) {
    return request<BiodataOptions>('/biodata/preferences', { method: 'PUT', ...json(options) }, token);
  },
  biodataPdf(token: string, options: BiodataOptions, download = false) {
    const query = new URLSearchParams({ template: options.template, language: options.language, includeContact: String(options.includeContact) });
    if (download) query.set('download', 'true');
    return requestBlob(`/biodata/me/pdf?${query.toString()}`, token);
  },
  createBiodataLink(token: string, options: BiodataOptions) {
    return request<{ token: string; expiresAt: string }>('/biodata/share', { method: 'POST', ...json(options) }, token);
  },
  listConversations(token: string, cursor?: string) {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    return request<{ items: Conversation[]; nextCursor: string | null }>(`/chat/conversations${query}`, {}, token);
  },
  openConversation(token: string, profileRef: string) {
    return request<Conversation>('/chat/conversations', { method: 'POST', ...json({ profileRef }) }, token);
  },
  getConversation(token: string, id: string) {
    return request<Conversation>(`/chat/conversations/${encodeURIComponent(id)}`, {}, token);
  },
  getMessages(token: string, id: string, cursor: { before?: string; after?: string } = {}) {
    const params = new URLSearchParams();
    if (cursor.before) params.set('before', cursor.before);
    if (cursor.after) params.set('after', cursor.after);
    const query = params.toString();
    return request<{ items: ChatMessage[]; hasMore: boolean }>(
      `/chat/conversations/${encodeURIComponent(id)}/messages${query ? `?${query}` : ''}`,
      {},
      token,
    );
  },
  sendMessage(token: string, id: string, body: { clientMessageId: string; content: string; confirmContact?: boolean }) {
    return request<ChatMessage>(`/chat/conversations/${encodeURIComponent(id)}/messages`, { method: 'POST', ...json(body) }, token);
  },
  markConversationRead(token: string, id: string, upToMessageId?: string) {
    return request<{ updated: number; readAt: string }>(
      `/chat/conversations/${encodeURIComponent(id)}/read`,
      { method: 'POST', ...json(upToMessageId ? { upToMessageId } : {}) },
      token,
    );
  },
  deleteMessage(token: string, messageId: string) {
    return request<void>(`/chat/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE' }, token);
  },
  reportConversation(token: string, id: string, body: { reasonCode: ReportReason; details?: string; messageIds?: string[] }) {
    return request<{ reportId: string; status: ConversationStatus }>(
      `/chat/conversations/${encodeURIComponent(id)}/report`,
      { method: 'POST', ...json(body) },
      token,
    );
  },
  blockMember(token: string, profileRef: string) {
    return request<{ blocked: true }>('/blocks', { method: 'POST', ...json({ profileRef }) }, token);
  },
  unblockMember(token: string, profileRef: string) {
    return request<{ blocked: false }>(`/blocks/${encodeURIComponent(profileRef)}`, { method: 'DELETE' }, token);
  },
  listBlocks(token: string) {
    return request<{ items: Array<{ profileRef: string; firstName: string; blockedAt: string }> }>('/blocks', {}, token);
  },
  getPushConfig(token: string) {
    return request<{ enabled: boolean; publicKey: string | null }>('/push/config', {}, token);
  },
  subscribePush(token: string, body: { endpoint: string; keys: { p256dh: string; auth: string } }) {
    return request<{ id: string }>('/push/subscriptions', { method: 'POST', ...json(body) }, token);
  },
  unsubscribePush(token: string, endpoint: string) {
    return request<void>('/push/subscriptions', { method: 'DELETE', ...json({ endpoint }) }, token);
  },
  getNotificationPreferences(token: string) {
    return request<NotificationPreferences>('/notifications/preferences', {}, token);
  },
  updateNotificationPreferences(
    token: string,
    body: {
      preferences?: Array<{ code: string; channel: NotificationChannel; enabled: boolean }>;
      quietHours?: QuietHours;
    },
  ) {
    return request<NotificationPreferences>('/notifications/preferences', {
      method: 'PUT',
      ...json(body),
    }, token);
  },
  eliteMe(token: string) {
    return request<EliteMe>('/elite/me', {}, token);
  },
  answerIntroduction(token: string, id: string, accept: boolean) {
    return request<{ id: string; status: string }>(`/elite/introductions/${encodeURIComponent(id)}/${accept ? 'accept' : 'decline'}`, { method: 'POST' }, token);
  },
  revertContactChange(token: string) {
    return request<{ message: string }>('/account/contact-change/revert', { method: 'POST', ...json({ token }) });
  },
  videoStatus(token: string) {
    return request<{ enabled: boolean; provider: 'agora' | 'dev'; ringSeconds: number }>('/video/status', {}, token);
  },
  startCall(token: string, conversationId: string, mode: 'video' | 'audio') {
    return request<{ call: VideoCall; room: RoomToken }>('/video/calls', { method: 'POST', ...json({ conversationId, mode }) }, token);
  },
  incomingCalls(token: string) {
    return request<{ items: IncomingCall[] }>('/video/calls/incoming', {}, token);
  },
  getCall(token: string, id: string) {
    return request<VideoCall>(`/video/calls/${encodeURIComponent(id)}`, {}, token);
  },
  answerCall(token: string, id: string, accept: boolean) {
    return request<{ call: VideoCall; room: RoomToken } | VideoCall>(`/video/calls/${encodeURIComponent(id)}/${accept ? 'accept' : 'decline'}`, { method: 'POST' }, token);
  },
  endCall(token: string, id: string, ringing: boolean) {
    return request<VideoCall>(`/video/calls/${encodeURIComponent(id)}/${ringing ? 'cancel' : 'end'}`, { method: 'POST' }, token);
  },
  callToken(token: string, id: string) {
    return request<RoomToken>(`/video/calls/${encodeURIComponent(id)}/token`, { method: 'POST' }, token);
  },
  reportCall(token: string, id: string, input: { reasonCode: ReportReason; details?: string }) {
    return request<{ reportId: string; callEnded: boolean }>(`/video/calls/${encodeURIComponent(id)}/report`, { method: 'POST', ...json(input) }, token);
  },
  liveEvents(token: string) {
    return request<{ enabled: boolean; items: LiveEvent[] }>('/events', {}, token);
  },
  registerForEvent(token: string, id: string, register: boolean) {
    return request<{ registered: boolean }>(`/events/${encodeURIComponent(id)}/register`, { method: register ? 'POST' : 'DELETE' }, token);
  },
  eventGallery(token: string, id: string) {
    return request<{ items: EventMember[] }>(`/events/${encodeURIComponent(id)}/gallery`, {}, token);
  },
  eventToken(token: string, id: string) {
    return request<RoomToken>(`/events/${encodeURIComponent(id)}/token`, { method: 'POST' }, token);
  },
  reportEventMember(token: string, id: string, input: { profileRef: string; reasonCode: ReportReason; details?: string }) {
    return request<{ reportId: string }>(`/events/${encodeURIComponent(id)}/report`, { method: 'POST', ...json(input) }, token);
  },
  myExperiments(token: string) {
    return request<{ assignments: { ranking?: string; paywall?: string } }>('/experiments/me', {}, token);
  },
  recordEvent(token: string, name: string, props?: Record<string, string | number | boolean>) {
    return request<void>('/analytics/events', { method: 'POST', ...json({ name, ...(props ? { props } : {}) }) }, token);
  },
  mobileLoginStatus() {
    return request<{ enabled: boolean }>('/auth/login/otp/status');
  },
  requestMobileLogin(mobileNumber: string) {
    return request<{ message: string; expiresInMinutes: number; code?: string }>('/auth/login/otp/request', {
      method: 'POST',
      ...json({ countryCode: '+91', mobileNumber }),
    });
  },
  verifyMobileLogin(mobileNumber: string, code: string) {
    return request<LoginResponse>('/auth/login/otp/verify', { method: 'POST', ...json({ countryCode: '+91', mobileNumber, code }) });
  },
  emailVerificationStatus(token: string) {
    return request<{ email: string | null; verified: boolean }>('/auth/email/verification', {}, token);
  },
  requestEmailVerification(token: string) {
    return request<{ sentTo: string; expiresInMinutes: number; code?: string }>('/auth/email/verification', { method: 'POST' }, token);
  },
  verifyEmail(token: string, code: string) {
    return request<{ verified: true }>('/auth/email/verify', { method: 'POST', ...json({ code }) }, token);
  },
  login(email: string, password: string) {
    return request<LoginResponse>('/auth/login', {
      method: 'POST',
      ...json({ email, password }),
    });
  },
  /** Always answers 202 for any email; `resetCode` exists in the development environment only. */
  forgotPassword(email: string) {
    return request<{ message: string; resetCode?: string }>('/auth/forgot-password', {
      method: 'POST',
      ...json({ email }),
    });
  },
  resetPassword(email: string, code: string, newPassword: string) {
    return request<{ message: string }>('/auth/reset-password', {
      method: 'POST',
      ...json({ email, code, newPassword }),
    });
  },
  getMyProfile(token: string) {
    return request<ProfileResponse>('/profiles/me', {}, token);
  },
  discoveryRecommendations(token: string) {
    return request<{ items: DiscoveryCard[] }>('/discovery/recommendations', {}, token);
  },
  discoverySearch(token: string, query: Record<string, unknown>) {
    const qs = buildSearchParams(query).toString();
    return request<DiscoverySearchResponse>(`/discovery/search${qs ? `?${qs}` : ''}`, {}, token);
  },
  createTicket(token: string, input: { category: TicketCategory; subject: string; message: string }) {
    return request<SupportTicket>('/support/tickets', { method: 'POST', ...json(input) }, token);
  },
  listTickets(token: string) {
    return request<{ items: SupportTicket[] }>('/support/tickets', {}, token);
  },
  getTicket(token: string, id: string) {
    return request<SupportTicket & { messages: SupportMessage[] }>(`/support/tickets/${encodeURIComponent(id)}`, {}, token);
  },
  replyTicket(token: string, id: string, message: string) {
    return request<{ status: TicketStatus }>(`/support/tickets/${encodeURIComponent(id)}/replies`, { method: 'POST', ...json({ message }) }, token);
  },
  closeTicket(token: string, id: string) {
    return request<{ status: TicketStatus }>(`/support/tickets/${encodeURIComponent(id)}/close`, { method: 'POST' }, token);
  },
  advancedSearch(token: string, query: string) {
    return request<DiscoverySearchResponse>(`/discovery/advanced-search${query ? `?${query}` : ''}`, {}, token);
  },
  getViewers(token: string) {
    return request<ViewersResponse>('/discovery/viewers', {}, token);
  },
  listSavedSearches(token: string) {
    return request<{ items: SavedSearch[] }>('/discovery/saved-searches', {}, token);
  },
  saveSearch(token: string, name: string, filters: Record<string, string | number | boolean>) {
    return request<SavedSearch>('/discovery/saved-searches', { method: 'POST', ...json({ name, filters }) }, token);
  },
  deleteSavedSearch(token: string, id: string) {
    return request<void>(`/discovery/saved-searches/${encodeURIComponent(id)}`, { method: 'DELETE' }, token);
  },
  runSavedSearch(token: string, id: string, options: { onlyNew?: boolean; cursor?: string } = {}) {
    const params = new URLSearchParams();
    if (options.onlyNew) params.set('onlyNew', 'true');
    if (options.cursor) params.set('cursor', options.cursor);
    const qs = params.toString();
    return request<DiscoverySearchResponse>(`/discovery/saved-searches/${encodeURIComponent(id)}/results${qs ? `?${qs}` : ''}`, {}, token);
  },
  getProfileDetail(token: string, profileRef: string) {
    return request<ProfileDetail>(`/profiles/${encodeURIComponent(profileRef)}`, {}, token);
  },
  sendInterest(token: string, receiverProfileRef: string) {
    return request<InterestView>(
      '/interests',
      { method: 'POST', ...json({ receiverProfileRef }) },
      token,
    );
  },
  acceptInterest(token: string, id: string) {
    return request<InterestView>(
      `/interests/${encodeURIComponent(id)}/accept`,
      { method: 'POST' },
      token,
    );
  },
  declineInterest(token: string, id: string) {
    return request<InterestView>(
      `/interests/${encodeURIComponent(id)}/decline`,
      { method: 'POST' },
      token,
    );
  },
  withdrawInterest(token: string, id: string) {
    return request<InterestView>(
      `/interests/${encodeURIComponent(id)}/withdraw`,
      { method: 'POST' },
      token,
    );
  },
  listSentInterests(token: string, query: InterestListQuery = {}) {
    return request<InterestListResponse>(`/interests/sent${interestQuery(query)}`, {}, token);
  },
  listReceivedInterests(token: string, query: InterestListQuery = {}) {
    return request<InterestListResponse>(`/interests/received${interestQuery(query)}`, {}, token);
  },
  listShortlists(token: string) {
    return request<Shortlist[]>('/shortlists', {}, token);
  },
  createShortlist(token: string, name: string) {
    return request<Shortlist>('/shortlists', { method: 'POST', ...json({ name }) }, token);
  },
  renameShortlist(token: string, id: string, name: string) {
    return request<Shortlist>(
      `/shortlists/${encodeURIComponent(id)}`,
      { method: 'PATCH', ...json({ name }) },
      token,
    );
  },
  deleteShortlist(token: string, id: string) {
    return request<void>(`/shortlists/${encodeURIComponent(id)}`, { method: 'DELETE' }, token);
  },
  listShortlistProfiles(token: string, id: string, query: InterestListQuery = {}) {
    return request<ShortlistProfilePage>(
      `/shortlists/${encodeURIComponent(id)}/profiles${interestQuery(query)}`,
      {},
      token,
    );
  },
  addToShortlist(token: string, id: string, profileRef: string) {
    return request<{ added: true }>(
      `/shortlists/${encodeURIComponent(id)}/profiles/${encodeURIComponent(profileRef)}`,
      { method: 'PUT' },
      token,
    );
  },
  removeFromShortlist(token: string, id: string, profileRef: string) {
    return request<void>(
      `/shortlists/${encodeURIComponent(id)}/profiles/${encodeURIComponent(profileRef)}`,
      { method: 'DELETE' },
      token,
    );
  },
  submitProfile(token: string) {
    return request<{ status: string }>('/profiles/submit', { method: 'POST' }, token);
  },
  withdrawProfile(token: string) {
    return request<{ status: string }>('/profiles/withdraw', { method: 'POST' }, token);
  },
  saveStep1(
    token: string,
    payload: {
      gender: 'male' | 'female';
      dateOfBirth: string;
      heightCm?: number;
      weightKg?: number;
      physicalStatus?: 'normal' | 'physicallyChallenged';
      maritalStatus?: 'neverMarried' | 'widower' | 'awaitingDivorce' | 'divorced';
      eatingHabits?: 'vegetarian' | 'nonVegetarian' | 'eggetarian';
      residentStatus?: string;
    },
  ) {
    return request<ProfileResponse>('/profiles/step-1', { method: 'PUT', ...json(payload) }, token);
  },
  saveStep2(token: string, payload: Record<string, unknown>) {
    return request<ProfileResponse>('/profiles/step-2', { method: 'PUT', ...json(payload) }, token);
  },
  saveStep3(token: string, payload: Record<string, unknown>) {
    return request<ProfileResponse>('/profiles/step-3', { method: 'PUT', ...json(payload) }, token);
  },
  saveStep4(token: string, payload: Record<string, unknown>) {
    return request<ProfileResponse>('/profiles/step-4', { method: 'PUT', ...json(payload) }, token);
  },
  saveStep5(token: string, payload: Record<string, unknown>) {
    return request<ProfileResponse>('/profiles/step-5', { method: 'PUT', ...json(payload) }, token);
  },

  // Account (story 9)
  getSettings(token: string) {
    return request<AccountSettingsResponse>('/account/settings', {}, token);
  },
  updateSettings(token: string, patch: SettingsPatch) {
    return request<AccountSettingsResponse>(
      '/account/settings',
      { method: 'PATCH', ...json(patch) },
      token,
    );
  },
  logoutAll(token: string) {
    return request<{ message: string }>('/account/logout-all', { method: 'POST' }, token);
  },
  requestExport(token: string, password: string) {
    return request<ExportRequestAccepted>(
      '/account/export-request',
      { method: 'POST', ...json({ password }) },
      token,
    );
  },
  downloadExport(token: string, requestId: string) {
    return fetchBlob(`/account/export/${encodeURIComponent(requestId)}`, token);
  },
  requestDeletion(token: string, password: string) {
    return request<DeleteRequestAccepted>(
      '/account/delete-request',
      { method: 'POST', ...json({ password }) },
      token,
    );
  },
  cancelDeletion(token: string) {
    return request<{ message: string }>('/account/delete-request', { method: 'DELETE' }, token);
  },

  // Consents
  getConsentDocuments(language: string) {
    return request<ConsentDocumentsResponse>(
      `/consents/documents?language=${encodeURIComponent(language)}`,
    );
  },
  getCurrentConsents(token: string, language: string) {
    return request<CurrentConsentsResponse>(
      `/consents/current?language=${encodeURIComponent(language)}`,
      {},
      token,
    );
  },
  getConsentHistory(token: string) {
    return request<ConsentRecordsResponse>('/consents', {}, token);
  },
  recordConsent(token: string, input: ConsentInput & { language?: string }, renew: boolean) {
    return request<RecordedConsent>(
      renew ? '/consents/renew' : '/consents',
      { method: 'POST', ...json(input) },
      token,
    );
  },

  // KYC
  createKycVerification(token: string) {
    return request<KycVerification>('/kyc/verification', { method: 'POST' }, token);
  },
  getKycVerification(token: string) {
    return request<KycVerification>('/kyc/verification', {}, token);
  },
  requestKycUpload(
    token: string,
    payload: {
      purpose: KycPurpose;
      contentType: string;
      sizeBytes: number;
      fileName: string;
      documentType?: KycDocumentType;
    },
  ) {
    return request<KycUploadTicket>(
      '/kyc/verification/uploads',
      { method: 'POST', ...json(payload) },
      token,
    );
  },
  completeKycUpload(token: string, mediaId: string, checksum: string) {
    return request<KycVerification>(
      `/kyc/verification/uploads/${encodeURIComponent(mediaId)}/complete`,
      { method: 'POST', ...json({ checksum }) },
      token,
    );
  },
  discardKycUpload(token: string, mediaId: string) {
    return request<void>(
      `/kyc/verification/uploads/${encodeURIComponent(mediaId)}`,
      { method: 'DELETE' },
      token,
    );
  },
  getKycMediaUrl(token: string, mediaId: string) {
    return request<{ url: string; expiresAt: string }>(
      `/kyc/verification/media/${encodeURIComponent(mediaId)}/url`,
      {},
      token,
    );
  },
  restartKycVerification(token: string) {
    return request<KycVerification>('/kyc/verification/restart', { method: 'POST' }, token);
  },
};
