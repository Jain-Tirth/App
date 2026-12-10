import { isAllowed, normalizeIp, parseAllowlist } from './ip-allowlist';

describe('admin IP allowlist', () => {
  const list = parseAllowlist(['203.0.113.7', '198.51.100.0/24', '10.0.0.0/8', '2001:db8::1']);

  it('allows exact addresses and ranges, and nothing near them', () => {
    expect(isAllowed('203.0.113.7', list)).toBe(true);
    expect(isAllowed('203.0.113.8', list)).toBe(false);
    expect(isAllowed('198.51.100.255', list)).toBe(true);
    expect(isAllowed('198.51.101.1', list)).toBe(false);
    expect(isAllowed('10.200.3.4', list)).toBe(true);
    expect(isAllowed('11.0.0.1', list)).toBe(false);
    expect(isAllowed('2001:db8::1', list)).toBe(true);
    expect(isAllowed('2001:db8::2', list)).toBe(false);
  });

  it('treats an IPv4 client reported as an IPv6-mapped address as the same client', () => {
    expect(normalizeIp('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(isAllowed('::ffff:203.0.113.7', list)).toBe(true);
    expect(isAllowed('::ffff:203.0.113.9', list)).toBe(false);
  });

  it('refuses empty or garbage client addresses', () => {
    expect(isAllowed('', list)).toBe(false);
    expect(isAllowed('not-an-ip', list)).toBe(false);
    expect(isAllowed('999.1.1.1', list)).toBe(false);
  });

  it('a /0 range allows every IPv4 address and a /32 only one', () => {
    expect(isAllowed('8.8.8.8', parseAllowlist(['0.0.0.0/0']))).toBe(true);
    const one = parseAllowlist(['8.8.8.8/32']);
    expect(isAllowed('8.8.8.8', one)).toBe(true);
    expect(isAllowed('8.8.8.9', one)).toBe(false);
  });

  it('fails loudly on a malformed entry instead of silently allowing or blocking', () => {
    expect(() => parseAllowlist(['203.0.113.0/33'])).toThrow('ADMIN_IP_ALLOWLIST');
    expect(() => parseAllowlist(['hello'])).toThrow('not an IP address');
    expect(() => parseAllowlist(['300.0.0.1/24'])).toThrow('IPv4 range');
    expect(() => parseAllowlist(['10.0.0.0/'])).toThrow('IPv4 range');
  });
});
