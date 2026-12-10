import type { Request } from 'express';
import { getClientIp } from './request-context';

function request(ip: string | undefined, headers: Record<string, string> = {}, remoteAddress = '10.0.0.5'): Request {
  return { ip, headers, socket: { remoteAddress } } as unknown as Request;
}

describe('getClientIp', () => {
  it('ignores a forged X-Forwarded-For and uses the address Express resolved', () => {
    expect(getClientIp(request('198.51.100.20', { 'x-forwarded-for': '203.0.113.9' }))).toBe('198.51.100.20');
  });

  it('falls back to the socket address when Express has none', () => {
    expect(getClientIp(request(undefined))).toBe('10.0.0.5');
  });

  it('returns an empty string when nothing is known', () => {
    expect(getClientIp({ headers: {} } as unknown as Request)).toBe('');
  });
});
