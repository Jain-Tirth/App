import { isOlder, parseVersion } from './version';

describe('versions', () => {
  it('reads plain major.minor.patch only', () => {
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3]);
    expect(parseVersion(' 10.0.21 ')).toEqual([10, 0, 21]);
    for (const bad of ['1.2', '1.2.3-beta', 'v1.2.3', '', '1.2.x', '1.2.3.4']) expect(parseVersion(bad)).toBeNull();
  });

  it('compares numerically, not as text', () => {
    expect(isOlder('1.9.0', '1.10.0')).toBe(true);
    expect(isOlder('1.10.0', '1.9.0')).toBe(false);
    expect(isOlder('2.0.0', '2.0.0')).toBe(false);
    expect(isOlder('1.0.9', '1.1.0')).toBe(true);
  });

  it('never blocks a version it cannot read', () => {
    expect(isOlder('garbage', '1.0.0')).toBe(false);
    expect(isOlder('1.0.0', 'garbage')).toBe(false);
  });
});
