import { advancedConditions } from './advanced-filters';
import { buildSearchQuery } from './discovery-queries';
import { splitFilters } from './premium-discovery.service';

function build(filters: Parameters<typeof advancedConditions>[0]) {
  const values: unknown[] = [];
  const conditions = advancedConditions(filters, (value) => {
    values.push(value);
    return `$${values.length}`;
  });
  return { conditions, values };
}

describe('advanced filters', () => {
  it('turns no filters into no conditions', () => {
    expect(build({})).toEqual({ conditions: [], values: [] });
  });

  it('binds every value and never writes it into the SQL text', () => {
    const hostile = "x' OR '1'='1";
    const { conditions, values } = build({ education: hostile, profession: '100%_', language: hostile, ageMin: 25, heightMaxCm: 180 });
    const sql = conditions.join(' ');
    expect(sql).not.toContain('OR \'1\'');
    expect(sql).not.toContain('100%');
    expect(values).toEqual([25, 180, hostile, '100%_', hostile]);
  });

  it('matches text with position(), so % and _ are ordinary characters', () => {
    const { conditions } = build({ education: 'B.E.' });
    expect(conditions[0]).toContain('position(');
    expect(conditions[0]).not.toMatch(/LIKE/i);
  });

  it('bounds age by date of birth in both directions and height in centimetres', () => {
    const { conditions } = build({ ageMin: 25, ageMax: 30, heightMinCm: 150, heightMaxCm: 180 });
    expect(conditions[0]).toContain('"dateOfBirth" <=');
    expect(conditions[1]).toContain('"dateOfBirth" >');
    expect(conditions[2]).toContain('"heightCm" >=');
    expect(conditions[3]).toContain('"heightCm" <=');
  });

  it('adds switches only when they are true', () => {
    expect(build({ verifiedOnly: false, withPhoto: false }).conditions).toEqual([]);
    expect(build({ verifiedOnly: true, withPhoto: true }).conditions).toEqual(['p."idVerified" = true', 'photo."id" IS NOT NULL']);
  });

  it('sits inside the hard filters, never replacing them', () => {
    const query = buildSearchQuery({
      callerId: 'me',
      ageMinimums: { male: 21, female: 18 },
      filters: { city: 'Vadodara' },
      advanced: { ageMin: 25, withPhoto: true },
      createdAfter: new Date('2026-01-01T00:00:00Z'),
      after: null,
      fetch: 21,
    });
    expect(query.text).toContain('"profileReviewStatus" = \'approved\'');
    expect(query.text).toContain('MemberBlocks');
    expect(query.text).toContain('photo."id" IS NOT NULL');
    expect(query.text).toContain('p."createdAt" > $');
    expect(query.values.slice(0, 3)).toEqual(['me', 21, 18]);
    expect(query.values[query.values.length - 1]).toBe(21);
  });
});

describe('splitFilters', () => {
  it('separates basic from Prime filters and drops switches that are off', () => {
    const { basic, advanced } = splitFilters({ city: 'Surat', diet: 'vegetarian', ageMin: 24, verifiedOnly: false, withPhoto: true });
    expect(basic).toEqual({ city: 'Surat', diet: 'vegetarian' });
    expect(advanced).toEqual({ ageMin: 24, withPhoto: true });
  });
});
