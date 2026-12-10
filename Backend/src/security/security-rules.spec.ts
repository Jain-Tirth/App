import { ALERT_RULES, SECURITY_TYPES, classify } from './security-rules';

const c = (method: string, path: string, status: number, code = 'X') => classify({ method, path, status, code });

describe('security signal classification', () => {
  it('counts a failed sign-in and any failed request in the 4xx total', () => {
    expect(c('POST', '/api/v1/auth/login', 401)).toEqual(['auth.login_failed', 'http.4xx']);
    expect(c('POST', '/api/v1/admin/login', 401)).toEqual(['auth.login_failed', 'http.4xx']);
  });

  it('counts refresh rejections and wrong one-time codes separately', () => {
    expect(c('POST', '/api/v1/auth/refresh', 401)).toContain('auth.refresh_failed');
    expect(c('POST', '/api/v1/auth/otp/verify', 400)).toContain('auth.otp_failed');
    expect(c('POST', '/api/v1/auth/otp/verify', 401)).toContain('auth.otp_failed');
    expect(c('GET', '/api/v1/auth/login', 401)).not.toContain('auth.login_failed');
  });

  it('counts rate limiting on auth routes only', () => {
    expect(c('POST', '/api/v1/auth/otp/resend', 429)).toContain('auth.throttled');
    expect(c('GET', '/api/v1/discovery/search', 429)).not.toContain('auth.throttled');
  });

  it('counts forged payment webhooks by code', () => {
    expect(c('POST', '/api/v1/billing/webhooks/razorpay', 401, 'WEBHOOK_SIGNATURE_INVALID')).toContain('payments.webhook_signature_invalid');
  });

  it('counts refused admin requests, but not the admin sign-in form itself', () => {
    expect(c('GET', '/api/v1/admin/profiles', 403)).toContain('admin.denied');
    expect(c('GET', '/api/v1/admin/operations/state', 401)).toContain('admin.denied');
    expect(c('POST', '/api/v1/admin/login', 401)).not.toContain('admin.denied');
  });

  it('counts server errors, but not a planned maintenance answer', () => {
    expect(c('GET', '/api/v1/x', 500)).toEqual(['http.5xx']);
    expect(c('GET', '/api/v1/x', 503, 'MAINTENANCE')).toEqual([]);
    expect(c('GET', '/api/v1/x', 200)).toEqual([]);
  });
});

describe('alert rules', () => {
  it('has exactly one rule for every signal, with sane numbers and a meaning', () => {
    expect(ALERT_RULES.map((r) => r.type).sort()).toEqual([...SECURITY_TYPES].sort());
    for (const rule of ALERT_RULES) {
      expect(rule.windowMinutes).toBeGreaterThan(0);
      expect(rule.threshold).toBeGreaterThan(0);
      expect(rule.meaning.length).toBeGreaterThan(20);
    }
  });
});
