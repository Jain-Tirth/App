/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminApiError, opsApi } from './api';
import { GENERIC_MESSAGE, LOGIN_ERROR_MESSAGES, OPS_ERROR_MESSAGES, describeLoginError, describeOpsError } from './errors/messages';
import { rupees } from './pages/BillingPage';
import { GSTIN, toPaise } from './pages/BillingForms';

vi.mock('./config/env', () => ({ env: { apiBaseUrl: 'http://api.test/api/v1' } }));

function mockFetch(impl: (url: string, init: RequestInit) => Response) {
  const fn = vi.fn(async (url: string, init: RequestInit) => impl(url, init));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('opsApi', () => {
  it('sends each change with its method, path, body and token', async () => {
    const fetchMock = mockFetch(() => new Response('{}', { status: 200 }));
    await opsApi.setMaintenance('tok', { enabled: true, message: 'Back at 6' });
    await opsApi.setFlag('tok', 'chat.voice', { enabled: false });
    await opsApi.replyToTicket('tok', 't-1', 'Hello');
    await opsApi.sendBroadcast('tok', { title: 'Hi', message: 'News', segment: 'prime' });
    await opsApi.acknowledgeAlert('tok', 'a-1');
    await opsApi.refund('tok', { orderId: 'o-1', amountMinor: 5000, reason: 'Duplicate charge' });
    const calls = fetchMock.mock.calls.map(([url, init]) => [init.method, url.replace('http://api.test/api/v1', ''), init.body ? JSON.parse(init.body as string) : null]);
    expect(calls).toEqual([
      ['PUT', '/admin/operations/maintenance', { enabled: true, message: 'Back at 6' }],
      ['PUT', '/admin/operations/flags/chat.voice', { enabled: false }],
      ['POST', '/admin/operations/support/tickets/t-1/replies', { message: 'Hello' }],
      ['POST', '/admin/operations/broadcasts', { title: 'Hi', message: 'News', segment: 'prime' }],
      ['POST', '/admin/security/alerts/a-1/acknowledge', null],
      ['POST', '/admin/billing/refunds', { orderId: 'o-1', amountMinor: 5000, reason: 'Duplicate charge' }],
    ]);
    expect(fetchMock.mock.calls.every(([, init]) => (init.headers as Record<string, string>).Authorization === 'Bearer tok')).toBe(true);
  });

  it('escapes path segments so a key cannot reach another route', async () => {
    const fetchMock = mockFetch(() => new Response('{}', { status: 200 }));
    await opsApi.setFlag('tok', '../billing', { enabled: true });
    expect(fetchMock.mock.calls[0][0]).toBe('http://api.test/api/v1/admin/operations/flags/..%2Fbilling');
  });

  it('accepts a 204 with no body (a deleted flag)', async () => {
    mockFetch(() => new Response(null, { status: 204 }));
    await expect(opsApi.deleteFlag('tok', 'old.flag')).resolves.toBeUndefined();
  });

  it('adds filters only when given', async () => {
    const fetchMock = mockFetch(() => new Response('{"items":[]}', { status: 200 }));
    await opsApi.tickets('tok');
    await opsApi.tickets('tok', 'open');
    await opsApi.alerts('tok', 'open');
    expect(fetchMock.mock.calls.map(([url]) => url.replace('http://api.test/api/v1', ''))).toEqual([
      '/admin/operations/support/tickets',
      '/admin/operations/support/tickets?status=open',
      '/admin/security/alerts?status=open',
    ]);
  });

  it('fails with a coded error and never the server text', async () => {
    mockFetch(() => new Response(JSON.stringify({ code: 'REFUND_EXCEEDS_PAID', message: 'internal detail' }), { status: 409 }));
    const error = await opsApi.refund('tok', { orderId: 'o', reason: 'xxxxx' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AdminApiError);
    expect(describeOpsError(error)).toBe(OPS_ERROR_MESSAGES.REFUND_EXCEEDS_PAID);
    expect(describeOpsError(error)).not.toContain('internal detail');
  });
});

describe('describeOpsError', () => {
  it('maps unknown codes and non-API failures to the generic sentence', () => {
    expect(describeOpsError(new AdminApiError({ code: 'SOMETHING_NEW', status: 500 }))).toBe(GENERIC_MESSAGE);
    expect(describeOpsError(new Error('boom'))).toBe(GENERIC_MESSAGE);
  });

  it('has a sentence for every code the phase 2 admin APIs raise', () => {
    for (const code of ['TICKET_CLOSED', 'TAXONOMY_EXISTS', 'BROADCAST_NO_RECIPIENTS', 'ALERT_NOT_FOUND', 'NOT_A_GRANT', 'ORDER_NOT_PAID', 'REFUND_FAILED', 'ADMIN_NETWORK_DENIED']) {
      expect(OPS_ERROR_MESSAGES[code]).toMatch(/\.$/);
    }
  });
});

describe('rupees', () => {
  it('shows paise as rupees', () => {
    expect(rupees(49900)).toBe('₹499.00');
  });
});

describe('phase 2 admin screens render no raw errors', () => {
  const sources = import.meta.glob('./pages/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
  const pages = ['BillingForms', 'LoginPage', 'ReportsPage', 'OperationsPage', 'SupportQueuePage', 'BroadcastsPage', 'TaxonomyPage', 'SecurityAlertsPage', 'BillingPage'];
  it.each(pages)('%s never reads .message of a caught value', (page) => {
    const source = sources[`./pages/${page}.tsx`];
    expect(source).toBeDefined();
    expect(source).not.toMatch(/\b(?:err|error|caught|e|ex|cause)\.message\b/);
  });
});

describe('describeLoginError', () => {
  it('says the same thing for any 401, so it never reveals which part was wrong', () => {
    expect(describeLoginError(new AdminApiError({ code: 'UNAUTHORIZED', status: 401 }))).toBe(LOGIN_ERROR_MESSAGES.UNAUTHORIZED);
    expect(describeLoginError(new AdminApiError({ code: 'ANYTHING', status: 401 }))).toBe(LOGIN_ERROR_MESSAGES.UNAUTHORIZED);
  });
  it('maps throttling and network failures, and falls back to the generic sentence', () => {
    expect(describeLoginError(new AdminApiError({ code: 'RATE_LIMITED', status: 429 }))).toBe(LOGIN_ERROR_MESSAGES.RATE_LIMITED);
    expect(describeLoginError(new AdminApiError({ code: 'NETWORK_ERROR', status: 0 }))).toBe(LOGIN_ERROR_MESSAGES.NETWORK_ERROR);
    expect(describeLoginError(new Error('{"statusCode":500}'))).toBe(GENERIC_MESSAGE);
  });
});

describe('billing form rules', () => {
  it('reads rupees as paise and refuses anything else', () => {
    expect(toPaise('499')).toBe(49900);
    expect(toPaise(' 499.5 ')).toBe(49950);
    expect(toPaise('0.01')).toBe(1);
    for (const bad of ['', '0', '-5', '4.999', '1e3', 'abc', '100000.01']) expect(toPaise(bad)).toBeNull();
  });
  it('accepts an empty or well-formed GSTIN only', () => {
    expect(GSTIN.test('')).toBe(true);
    expect(GSTIN.test('24ABCDE1234F1Z5')).toBe(true);
    expect(GSTIN.test('24abcde1234f1z5')).toBe(false);
    expect(GSTIN.test('24ABCDE1234F1Z')).toBe(false);
  });
});
