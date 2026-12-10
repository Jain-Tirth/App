import { readFileSync } from 'fs';
import { join } from 'path';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const yaml = require('js-yaml');

describe('openapi.yaml', () => {
  const text = readFileSync(join(__dirname, '..', 'openapi.yaml'), 'utf8');

  it('parses as valid YAML', () => {
    expect(() => yaml.load(text)).not.toThrow();
  });

  it('documents the discovery paths', () => {
    const doc = yaml.load(text) as { paths: Record<string, unknown> };
    const paths = Object.keys(doc.paths).filter((p) => /discover|search|profiles/i.test(p));
    expect(paths.length).toBeGreaterThanOrEqual(3);
  });

  it('documents the four password reset endpoints with their error codes', () => {
    const doc = yaml.load(text) as {
      paths: Record<string, { post: { responses: Record<string, unknown> } }>;
    };

    for (const path of ['/auth/forgot-password', '/admin/auth/forgot-password']) {
      expect(Object.keys(doc.paths[path].post.responses)).toEqual(['202', '400', '429', '503']);
    }

    for (const path of ['/auth/reset-password', '/admin/auth/reset-password']) {
      expect(Object.keys(doc.paths[path].post.responses)).toEqual(['200', '400', '503']);
    }

    for (const code of [
      'INVALID_RESET_CODE',
      'PASSWORD_UNCHANGED',
      'RATE_LIMITED',
      'PASSWORD_RESET_UNAVAILABLE',
    ]) {
      expect(text).toContain(code);
    }
  });

  it('documents the phase 3 endpoints', () => {
    const doc = yaml.load(text) as { paths: Record<string, unknown> };
    for (const path of [
      '/profiles/{profileRef}/horoscope/match',
      '/billing/coupons/check',
      '/referrals/me',
      '/success-stories',
      '/public/success-stories',
      '/account/ownership-transfer',
      '/ownership-transfer/accept',
      '/auth/login/otp/request',
      '/auth/email/verify',
      '/experiments/me',
      '/admin/analytics/cohorts',
      '/elite/me',
      '/admin/elite/clients/{userId}/introductions',
    ]) {
      expect(doc.paths[path]).toBeDefined();
    }
  });
});
