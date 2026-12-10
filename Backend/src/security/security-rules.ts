/**
 * What counts as a security signal and when a count becomes an alert (spec SEC-43). The thresholds are
 * starting values for a young product, meant to be tuned against real traffic; they live here, in one place.
 */
export const SECURITY_TYPES = [
  'auth.login_failed',
  'auth.refresh_failed',
  'auth.otp_failed',
  'auth.throttled',
  'payments.webhook_signature_invalid',
  'admin.denied',
  'admin.bulk_id_view',
  'http.5xx',
  'http.4xx',
] as const;
export type SecurityType = (typeof SECURITY_TYPES)[number];

export interface AlertRule {
  type: SecurityType;
  windowMinutes: number;
  threshold: number;
  /** One sentence for whoever gets the alert: what it may mean and where to look first. */
  meaning: string;
}

export const ALERT_RULES: readonly AlertRule[] = [
  { type: 'auth.login_failed', windowMinutes: 5, threshold: 50, meaning: 'Many failed sign-ins: possible password guessing. Check the source addresses in the request logs.' },
  { type: 'auth.refresh_failed', windowMinutes: 5, threshold: 30, meaning: 'Many refresh-token rejections: possible stolen or replayed refresh tokens (a reused token is revoked and counts here).' },
  { type: 'auth.otp_failed', windowMinutes: 5, threshold: 40, meaning: 'Many wrong one-time codes: possible code guessing.' },
  { type: 'auth.throttled', windowMinutes: 10, threshold: 30, meaning: 'Many sign-in or code requests were rate limited: possible OTP abuse (cost and harassment risk).' },
  { type: 'payments.webhook_signature_invalid', windowMinutes: 10, threshold: 3, meaning: 'Payment webhooks with a bad signature: someone is forging payment events, or the webhook secret changed.' },
  { type: 'admin.denied', windowMinutes: 10, threshold: 10, meaning: 'Repeated refused admin requests: possible probing of the admin panel.' },
  { type: 'admin.bulk_id_view', windowMinutes: 60, threshold: 1, meaning: 'An admin opened more ID documents in an hour than the limit and gave a reason to go on: check the reasons in the admin audit log (VIEW_DOCUMENT).' },
  { type: 'http.5xx', windowMinutes: 5, threshold: 20, meaning: 'A spike of server errors: an outage or a failing dependency.' },
  { type: 'http.4xx', windowMinutes: 5, threshold: 500, meaning: 'A spike of client errors: scanning, scraping or a broken client release.' },
];

/** Events older than this are deleted (log-retention policy). */
export const EVENT_RETENTION_DAYS = 35;

/** The security signals one failed request counts as. Pure, so the mapping is tested without a server. */
export function classify(input: { method: string; path: string; status: number; code: string }): SecurityType[] {
  const { method, status, code } = input;
  // Express routes case-insensitively and ignores a trailing slash, so the rules must read the path the same way.
  const path = input.path.toLowerCase().replace(/\/+$/, '');
  const out: SecurityType[] = [];
  if (status === 503 && code === 'MAINTENANCE') return out;
  if (code === 'WEBHOOK_SIGNATURE_INVALID') out.push('payments.webhook_signature_invalid');
  if (method === 'POST' && status === 401) {
    if (/^\/api\/v1\/auth\/login$/.test(path) || /^\/api\/v1\/admin\/login$/.test(path)) out.push('auth.login_failed');
    if (/^\/api\/v1\/auth\/refresh$/.test(path)) out.push('auth.refresh_failed');
  }
  if (method === 'POST' && (status === 400 || status === 401) && /^\/api\/v1\/auth\/(otp\/verify|login\/otp\/verify|email\/verify)$/.test(path)) out.push('auth.otp_failed');
  if (status === 429 && /^\/api\/v1\/auth\//.test(path)) out.push('auth.throttled');
  if ((status === 401 || status === 403) && /^\/api\/v1\/admin(\/|$)/.test(path) && !/^\/api\/v1\/admin\/login$/.test(path)) out.push('admin.denied');
  if (status >= 500) out.push('http.5xx');
  else if (status >= 400 && status < 500) out.push('http.4xx');
  return out;
}
