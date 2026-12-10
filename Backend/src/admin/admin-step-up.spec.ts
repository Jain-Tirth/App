import { codeMatches, hashCode, hashDevice, maskEmail, newChallenge, proxyCountry } from './admin-step-up';

describe('admin step-up helpers (SEC-17)', () => {
  it('ignores a country header unless a trusted proxy is configured (it could be forged)', () => {
    const headers = { 'cf-ipcountry': 'in' };
    expect(proxyCountry({ headers }, 0)).toBeNull();
    expect(proxyCountry({ headers }, 1)).toBe('IN');
    expect(proxyCountry({ headers: { 'x-country': 'GB' } }, 1)).toBeNull();
    expect(proxyCountry({ headers: { 'cf-ipcountry': 'XX' } }, 1)).toBeNull();
    expect(proxyCountry({ headers: { 'cf-ipcountry': 'India' } }, 1)).toBeNull();
    expect(proxyCountry({ headers: {} }, 1)).toBeNull();
  });

  it('binds the code to its challenge and checks it in constant time', () => {
    const { id, code } = newChallenge();
    expect(code).toMatch(/^\d{6}$/);
    const stored = hashCode(id, code);
    expect(codeMatches(id, code, stored)).toBe(true);
    expect(codeMatches(id, ` ${code} `, stored)).toBe(true);
    expect(codeMatches(id, code === '000000' ? '000001' : '000000', stored)).toBe(false);
    expect(codeMatches(newChallenge().id, code, stored)).toBe(false);
  });

  it('hashes device ids per admin, so a device id copied from one admin means nothing for another', () => {
    expect(hashDevice('admin-a', 'device-1234567890')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDevice('admin-a', 'device-1234567890')).not.toBe(hashDevice('admin-b', 'device-1234567890'));
  });

  it('masks the email the code was sent to', () => {
    expect(maskEmail('priya@example.com')).toBe('p****@example.com');
    expect(maskEmail('a@example.com')).toBe('a*@example.com');
  });
});
