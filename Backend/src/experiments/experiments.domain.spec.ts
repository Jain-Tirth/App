import { cleanProps, pickVariant, variantsProblem, zScore } from './experiments.domain';

describe('experiments domain', () => {
  it('only accepts variants the surface knows, unique, weighted 1-100', () => {
    expect(variantsProblem('ranking', [{ name: 'random', weight: 50 }, { name: 'newest', weight: 50 }])).toBeNull();
    expect(variantsProblem('ranking', [{ name: 'random', weight: 50 }])).toMatch(/2 to 5/);
    expect(variantsProblem('paywall', [{ name: 'control', weight: 50 }, { name: 'newest', weight: 50 }])).toMatch(/not a paywall variant/);
    expect(variantsProblem('ranking', [{ name: 'random', weight: 50 }, { name: 'random', weight: 50 }])).toMatch(/twice/);
    expect(variantsProblem('ranking', [{ name: 'random', weight: 0 }, { name: 'newest', weight: 50 }])).toMatch(/weight/);
  });

  it('assigns a member to the same variant every time and follows the weights', () => {
    const variants = [{ name: 'control', weight: 80 }, { name: 'longest_first', weight: 20 }];
    expect(pickVariant('pay-1', 'user-a', variants)).toBe(pickVariant('pay-1', 'user-a', variants));
    const counts: Record<string, number> = { control: 0, longest_first: 0 };
    for (let i = 0; i < 5000; i += 1) counts[pickVariant('pay-1', `user-${i}`, variants)] += 1;
    expect(counts.longest_first / 5000).toBeGreaterThan(0.17);
    expect(counts.longest_first / 5000).toBeLessThan(0.23);
  });

  it('splits members independently across experiments', () => {
    const v = [{ name: 'random', weight: 50 }, { name: 'newest', weight: 50 }];
    let same = 0;
    for (let i = 0; i < 2000; i += 1) if (pickVariant('exp-a', `u${i}`, v) === pickVariant('exp-b', `u${i}`, v)) same += 1;
    expect(same / 2000).toBeGreaterThan(0.44);
    expect(same / 2000).toBeLessThan(0.56);
  });

  it('keeps only short scalar event properties', () => {
    expect(cleanProps({ plan: 'prime', days: 30, ok: true, nested: { a: 1 }, list: [1], 'bad key': 1, long: 'x'.repeat(100) })).toEqual({
      plan: 'prime', days: 30, ok: true, long: 'x'.repeat(60),
    });
    expect(cleanProps(null)).toEqual({});
    expect(cleanProps([1, 2])).toEqual({});
  });

  it('computes a two-proportion z score', () => {
    expect(zScore(50, 1000, 50, 1000)).toBe(0);
    expect(zScore(50, 1000, 80, 1000)!).toBeGreaterThan(2.5);
    expect(zScore(0, 0, 1, 10)).toBeNull();
  });
});
