import { isIP } from 'node:net';

function ipv4ToNumber(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = value * 256 + Number(part);
  }
  return value;
}

/** `::ffff:1.2.3.4` is the same machine as `1.2.3.4`; Node reports IPv4 clients this way on dual-stack sockets. */
export function normalizeIp(ip: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip.trim());
  return (mapped ? mapped[1] : ip.trim()).toLowerCase();
}

/** Reads a list of exact addresses and IPv4 CIDR ranges; anything else is a startup error, not silently ignored. */
export function parseAllowlist(entries: readonly string[]): { exact: Set<string>; ranges: { base: number; mask: number }[] } {
  const exact = new Set<string>();
  const ranges: { base: number; mask: number }[] = [];
  for (const entry of entries) {
    const [address, bits] = entry.split('/');
    if (bits === undefined) {
      if (isIP(normalizeIp(address)) === 0) throw new Error(`ADMIN_IP_ALLOWLIST: "${entry}" is not an IP address.`);
      exact.add(normalizeIp(address));
      continue;
    }
    const base = ipv4ToNumber(address);
    const length = Number(bits);
    if (base === null || !Number.isInteger(length) || length < 0 || length > 32 || bits.trim() === '') {
      throw new Error(`ADMIN_IP_ALLOWLIST: "${entry}" is not an IPv4 range like 203.0.113.0/24.`);
    }
    const mask = length === 0 ? 0 : (0xffffffff << (32 - length)) >>> 0;
    ranges.push({ base: (base & mask) >>> 0, mask });
  }
  return { exact, ranges };
}

export function isAllowed(ip: string, list: ReturnType<typeof parseAllowlist>): boolean {
  const normalized = normalizeIp(ip);
  if (list.exact.has(normalized)) return true;
  const value = ipv4ToNumber(normalized);
  return value !== null && list.ranges.some((range) => ((value & range.mask) >>> 0) === range.base);
}
