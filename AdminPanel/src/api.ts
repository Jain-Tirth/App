import type {
  AdminLoginResponse,
  AdminStepUpChallenge,
  ClearCooldownBody,
  DashboardStats,
  DecisionBody,
  PendingProfile,
  ReopenBody,
  ReopenResult,
  ReviewWorkspace,
  SignedDocument,
} from './types';
import { getDeviceId } from './lib/deviceId';

import type {
  BillingConfig,
  BroadcastSegment,
  BroadcastSummary,
  FeatureFlag,
  MaintenanceState,
  MemberBilling,
  NewPrice,
  SellerDetails,
  Coupon,
  NewCoupon,
  ReferralSummary,
  AdminSuccessStory,
  StoryStatus,
  Experiment,
  ExperimentSurface,
  EliteClientRow,
  LiveEventDetail,
  LiveEventRow,
  EliteClientDetail,
  EliteMeetingRow,
  Funnel,
  Cohort,
  MinVersions,
  OpsState,
  Plan,
  Price,
  ReportDetail,
  ReportQueue,
  ReportStatus,
  SecurityAlert,
  TaxonomyKind,
  TaxonomyValue,
  TicketDetail,
  TicketStatus,
  TicketSummary,
} from './opsTypes';
import { env } from './config/env';
import { AdminApiError } from './errors/adminApiError';

export { AdminApiError } from './errors/adminApiError';

const API_BASE = env.apiBaseUrl;
const REOPEN_TIMEOUT_MS = 20_000;

async function request<T>(
  path: string,
  options: RequestInit = {},
  token?: string,
): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(errorBody || 'Request failed');
  }

  return response.json() as Promise<T>;
}

function errorCodeOf(text: string): string {
  try {
    const body: unknown = JSON.parse(text);
    if (body && typeof body === 'object' && 'code' in body) {
      const code = (body as { code: unknown }).code;
      if (typeof code === 'string' && code.length > 0) return code;
    }
  } catch {
    // Not JSON: reported as NON_JSON_RESPONSE below.
  }
  return 'NON_JSON_RESPONSE';
}

/** The sentences of `details.issues` in a validation error body; used as keys only. */
function issuesOf(text: string): string[] {
  try {
    const body: unknown = JSON.parse(text);
    const details = body && typeof body === 'object' ? (body as { details?: unknown }).details : null;
    const issues =
      details && typeof details === 'object' ? (details as { issues?: unknown }).issues : null;
    return Array.isArray(issues) ? issues.filter((issue): issue is string => typeof issue === 'string') : [];
  } catch {
    return [];
  }
}

function retryAfterOf(response: Response): number | null {
  const value = response.headers?.get?.('retry-after') ?? null;
  if (!value) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/**
 * Used by the typed calls (reopen, clear cooldown, password reset). Failures
 * become an `AdminApiError` with a code and no raw text; the 20 second timeout
 * is the one network policy of these calls. The token is absent for the
 * password reset calls, which run before sign in.
 */
async function requestTyped<T>(path: string, options: RequestInit, token?: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REOPEN_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch (cause) {
    const aborted = cause instanceof Error && cause.name === 'AbortError';
    throw new AdminApiError({ code: aborted ? 'TIMEOUT' : 'NETWORK_ERROR', status: 0 });
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (!response.ok) {
    throw new AdminApiError({
      code: errorCodeOf(text),
      status: response.status,
      retryAfter: retryAfterOf(response),
      issues: issuesOf(text),
    });
  }
  // 204 No Content (a deleted flag) has no body to parse.
  if (response.status === 204 || text === '') return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new AdminApiError({ code: 'NON_JSON_RESPONSE', status: response.status });
  }
}

function decide(
  token: string,
  userId: string,
  action: 'approve' | 'reject' | 'request-changes',
  body: DecisionBody,
) {
  return request(
    `/admin/profiles/${userId}/${action}`,
    { method: 'PATCH', body: JSON.stringify(body) },
    token,
  );
}

export const api = {
  /** Fails with an `AdminApiError`; the page maps it with `describeLoginError`. */
  login(email: string, password: string) {
    return requestTyped<AdminLoginResponse | AdminStepUpChallenge>('/admin/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, deviceId: getDeviceId() }),
    });
  },
  /** SEC-17: the emailed code for a sign-in from a new device. */
  verifyLogin(challengeId: string, code: string) {
    return requestTyped<AdminLoginResponse>('/admin/login/verify', {
      method: 'POST',
      body: JSON.stringify({ challengeId, code, deviceId: getDeviceId() }),
    });
  },
  /** Always answers 202 for any email; `resetCode` exists in the development environment only. */
  forgotPassword(email: string) {
    return requestTyped<{ message: string; resetCode?: string }>('/admin/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },
  resetPassword(email: string, code: string, newPassword: string) {
    return requestTyped<{ message: string }>('/admin/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email, code, newPassword }),
    });
  },
  getStats(token: string) {
    return request<DashboardStats>('/admin/stats', {}, token);
  },
  getPendingProfiles(token: string) {
    return request<{ total: number; profiles: PendingProfile[] }>(
      '/admin/profiles/pending',
      {},
      token,
    );
  },
  getWorkspace(token: string, userId: string) {
    return request<ReviewWorkspace>(`/admin/profiles/${userId}`, {}, token);
  },
  /** Each call is an audited ID view on the server. */
  /**
   * Each call is an audited ID view. Past the hourly limit (SEC-17) the server answers ID_VIEW_REASON_REQUIRED
   * until a reason is given; the reason is kept in the audit log.
   */
  openIdDocument(token: string, userId: string, reason?: string) {
    const query = reason ? `?reason=${encodeURIComponent(reason)}` : '';
    return requestTyped<SignedDocument>(`/admin/profiles/${encodeURIComponent(userId)}/id-document${query}`, { method: 'GET' }, token);
  },
  approveProfile(token: string, userId: string, body: DecisionBody = {}) {
    return decide(token, userId, 'approve', body);
  },
  rejectProfile(token: string, userId: string, body: DecisionBody) {
    return decide(token, userId, 'reject', body);
  },
  requestChanges(token: string, userId: string, body: DecisionBody) {
    return decide(token, userId, 'request-changes', body);
  },
  clearInterestCooldown(token: string, body: ClearCooldownBody) {
    return requestTyped<{ cleared: true }>(
      '/admin/interests/cooldown/clear',
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },
  reopenProfile(token: string, userId: string, body: ReopenBody) {
    return requestTyped<ReopenResult>(
      `/admin/profiles/${userId}/reopen`,
      { method: 'POST', body: JSON.stringify(body) },
      token,
    );
  },
};

const get = <T>(path: string, token: string) => requestTyped<T>(path, { method: 'GET' }, token);
const send = <T>(method: string, path: string, token: string, body?: unknown) =>
  requestTyped<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, token);
const id = encodeURIComponent;

/**
 * Phase 2 admin calls. Every one fails with an `AdminApiError` (code, no raw text) that pages map
 * with `describeOpsError`; every change is audited on the server.
 */
export const opsApi = {
  state: (token: string) => get<OpsState>('/admin/operations/state', token),
  setMaintenance: (token: string, body: { enabled: boolean; message?: string; until?: string }) =>
    send<MaintenanceState>('PUT', '/admin/operations/maintenance', token, body),
  setMinVersion: (token: string, body: Partial<MinVersions>) =>
    send<MinVersions>('PUT', '/admin/operations/min-version', token, body),

  flags: (token: string) => get<{ items: FeatureFlag[] }>('/admin/operations/flags', token),
  setFlag: (token: string, key: string, body: { enabled: boolean; description?: string }) =>
    send<FeatureFlag>('PUT', `/admin/operations/flags/${id(key)}`, token, body),
  deleteFlag: (token: string, key: string) => send<void>('DELETE', `/admin/operations/flags/${id(key)}`, token),

  tickets: (token: string, status?: TicketStatus) =>
    get<{ items: TicketSummary[] }>(`/admin/operations/support/tickets${status ? `?status=${status}` : ''}`, token),
  ticket: (token: string, ticketId: string) => get<TicketDetail>(`/admin/operations/support/tickets/${id(ticketId)}`, token),
  replyToTicket: (token: string, ticketId: string, message: string) =>
    send<{ status: TicketStatus }>('POST', `/admin/operations/support/tickets/${id(ticketId)}/replies`, token, { message }),
  setTicketStatus: (token: string, ticketId: string, status: TicketStatus) =>
    send<{ id: string; status: TicketStatus }>('PATCH', `/admin/operations/support/tickets/${id(ticketId)}`, token, { status }),

  taxonomy: (token: string, kind?: TaxonomyKind) =>
    get<{ items: TaxonomyValue[] }>(`/admin/operations/taxonomy${kind ? `?kind=${kind}` : ''}`, token),
  createTaxonomy: (token: string, body: { kind: TaxonomyKind; value: string; sortOrder?: number }) =>
    send<TaxonomyValue>('POST', '/admin/operations/taxonomy', token, body),
  updateTaxonomy: (token: string, valueId: string, body: { isActive?: boolean; sortOrder?: number }) =>
    send<TaxonomyValue>('PATCH', `/admin/operations/taxonomy/${id(valueId)}`, token, body),

  broadcasts: (token: string) => get<{ items: BroadcastSummary[] }>('/admin/operations/broadcasts', token),
  sendBroadcast: (token: string, body: { title: string; message: string; segment: BroadcastSegment }) =>
    send<BroadcastSummary>('POST', '/admin/operations/broadcasts', token, body),

  alerts: (token: string, status?: 'open' | 'acknowledged') =>
    get<{ items: SecurityAlert[] }>(`/admin/security/alerts${status ? `?status=${status}` : ''}`, token),
  evaluateAlerts: (token: string) =>
    send<{ raised: Array<{ id: string; type: string; count: number }> }>('POST', '/admin/security/evaluate', token),
  acknowledgeAlert: (token: string, alertId: string) =>
    send<{ status: 'acknowledged' }>('POST', `/admin/security/alerts/${id(alertId)}/acknowledge`, token),

  reports: (token: string, status: ReportStatus) => get<ReportQueue>(`/admin/reports?status=${status}`, token),
  report: (token: string, reportId: string) => get<ReportDetail>(`/admin/reports/${id(reportId)}`, token),
  resolveReport: (token: string, reportId: string, outcome: 'upheld' | 'dismissed', note: string) =>
    send<{ id: string; status: ReportStatus; unhidden: boolean }>('POST', `/admin/reports/${id(reportId)}/resolve`, token, { outcome, note }),
  unhideMember: (token: string, userId: string, note: string) =>
    send<{ userId: string; hidden: false }>('POST', `/admin/members/${id(userId)}/unhide`, token, { note }),

  billingConfig: (token: string) => get<BillingConfig>('/admin/billing/config', token),
  setBillingEnabled: (token: string, billingEnabled: boolean) =>
    send<BillingConfig>('PATCH', '/admin/billing/settings', token, { billingEnabled }),
  setFreeInLaunchMode: (token: string, key: string, freeInLaunchMode: boolean) =>
    send<BillingConfig>('PATCH', `/admin/billing/entitlements/${id(key)}`, token, { freeInLaunchMode }),
  plans: (token: string) => get<{ plans: Plan[]; prices: Price[] }>('/admin/billing/plans', token),
  setPriceActive: (token: string, priceId: string, isActive: boolean) =>
    send<Price>('PATCH', `/admin/billing/prices/${id(priceId)}`, token, { isActive }),
  createPrice: (token: string, planCode: string, body: NewPrice) =>
    send<{ id: string }>('POST', `/admin/billing/plans/${id(planCode)}/prices`, token, body),
  seller: (token: string) => get<SellerDetails>('/admin/billing/seller', token),
  coupons: (token: string) => get<{ coupons: Coupon[] }>('/admin/billing/coupons', token),
  createCoupon: (token: string, body: NewCoupon) => send<{ id: string; code: string }>('POST', '/admin/billing/coupons', token, body),
  setCouponActive: (token: string, couponId: string, isActive: boolean) =>
    send<{ id: string; isActive: boolean }>('PATCH', `/admin/billing/coupons/${id(couponId)}`, token, { isActive }),
  referralSummary: (token: string) => get<ReferralSummary>('/admin/referrals/summary', token),
  eliteClients: (token: string, scope: 'mine' | 'all') => get<{ items: EliteClientRow[] }>(`/admin/elite/clients?scope=${scope}`, token),
  enrolElite: (token: string, profileRef: string) => send<{ userId: string }>('POST', '/admin/elite/clients', token, { profileRef }),
  eliteClient: (token: string, userId: string) => get<EliteClientDetail>(`/admin/elite/clients/${id(userId)}`, token),
  setEliteStatus: (token: string, userId: string, status: 'active' | 'paused' | 'ended') =>
    send<{ status: string }>('PATCH', `/admin/elite/clients/${id(userId)}`, token, { status }),
  proposeIntro: (token: string, userId: string, candidateProfileRef: string, note: string) =>
    send<{ id: string }>('POST', `/admin/elite/clients/${id(userId)}/introductions`, token, { candidateProfileRef, note }),
  scheduleMeeting: (token: string, userId: string, body: { scheduledAt: string; mode: string; durationMinutes: number; agenda: string }) =>
    send<{ id: string }>('POST', `/admin/elite/clients/${id(userId)}/meetings`, token, body),
  updateMeeting: (token: string, meetingId: string, body: { status?: string; notes?: string }) =>
    send<EliteMeetingRow>('PATCH', `/admin/elite/meetings/${id(meetingId)}`, token, body),
  recoverContact: (token: string, member: string, body: { newEmail: string; countryCode?: string; mobileNumber?: string; identityProof: string; proofNote: string }) =>
    send<{ userId: string; email: string; revertWindowHours: number }>('POST', `/admin/users/${id(member)}/recover-contact`, token, body),
  liveEvents: (token: string) => get<{ items: LiveEventRow[] }>('/admin/events', token),
  createLiveEvent: (token: string, body: { title: string; description: string; startsAt: string; durationMinutes: number; capacity: number }) =>
    send<{ id: string }>('POST', '/admin/events', token, body),
  liveEvent: (token: string, eventId: string) => get<LiveEventDetail>(`/admin/events/${id(eventId)}`, token),
  setLiveEventStatus: (token: string, eventId: string, status: 'scheduled' | 'cancelled' | 'ended') =>
    send<{ id: string }>('PATCH', `/admin/events/${id(eventId)}`, token, { status }),
  moderateParticipant: (token: string, eventId: string, userId: string, action: 'mute' | 'unmute' | 'remove') =>
    send<{ userId: string }>('POST', `/admin/events/${id(eventId)}/participants/${id(userId)}/${action === 'remove' ? 'remove' : 'mute'}`, token, action === 'remove' ? undefined : { muted: action === 'mute' }),
  experiments: (token: string) => get<{ items: Experiment[] }>('/admin/experiments', token),
  createExperiment: (token: string, body: { key: string; surface: ExperimentSurface; description: string; variants: Array<{ name: string; weight: number }> }) =>
    send<{ id: string; status: 'draft' }>('POST', '/admin/experiments', token, body),
  setExperiment: (token: string, experimentId: string, action: 'start' | 'stop') =>
    send<{ id: string; status: string }>('POST', `/admin/experiments/${id(experimentId)}/${action}`, token),
  funnel: (token: string, days: number) => get<Funnel>(`/admin/analytics/funnel?days=${days}`, token),
  cohorts: (token: string, weeks: number) => get<{ weeks: number; items: Cohort[] }>(`/admin/analytics/cohorts?weeks=${weeks}`, token),
  successStories: (token: string, status: StoryStatus) =>
    get<{ items: AdminSuccessStory[] }>(`/admin/success-stories?status=${encodeURIComponent(status)}`, token),
  approveStory: (token: string, storyId: string) => send<{ id: string; status: StoryStatus }>('POST', `/admin/success-stories/${id(storyId)}/approve`, token),
  rejectStory: (token: string, storyId: string, reason: string) =>
    send<{ id: string; status: StoryStatus }>('POST', `/admin/success-stories/${id(storyId)}/reject`, token, { reason }),
  setSeller: (token: string, body: SellerDetails) => send<SellerDetails>('PATCH', '/admin/billing/seller', token, body),
  member: (token: string, userId: string) => get<MemberBilling>(`/admin/billing/members/${id(userId)}`, token),
  grant: (token: string, body: { userId: string; planCode: string; days: number; reason: string }) =>
    send<unknown>('POST', '/admin/billing/grants', token, body),
  revokeGrant: (token: string, membershipId: string, reason: string) =>
    send<unknown>('POST', `/admin/billing/grants/${id(membershipId)}/revoke`, token, { reason }),
  refund: (token: string, body: { orderId: string; amountMinor?: number; reason: string }) =>
    send<unknown>('POST', '/admin/billing/refunds', token, body),
};
