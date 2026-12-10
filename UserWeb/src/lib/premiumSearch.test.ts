import { describe, expect, it } from 'vitest';
import { EMPTY_ADVANCED, describeFilters, toFilters, toQuery, validateAdvanced, viewedAgo } from './premiumSearch';

describe('advanced search form', () => {
  it('accepts an empty form and sends nothing', () => {
    expect(validateAdvanced(EMPTY_ADVANCED)).toEqual([]);
    expect(toFilters(EMPTY_ADVANCED)).toEqual({});
  });

  it('explains out-of-range and backwards values in plain words', () => {
    expect(validateAdvanced({ ...EMPTY_ADVANCED, ageMin: '15' })).toEqual(['Age from should be a whole number from 18 to 80.']);
    expect(validateAdvanced({ ...EMPTY_ADVANCED, heightMinCm: '1.5' })[0]).toContain('Height from');
    expect(validateAdvanced({ ...EMPTY_ADVANCED, ageMin: '40', ageMax: '30' })).toEqual(['Age from cannot be more than age to.']);
    expect(validateAdvanced({ ...EMPTY_ADVANCED, heightMinCm: '190', heightMaxCm: '150' })).toEqual(['Height from cannot be more than height to.']);
  });

  it('sends only what was filled in, with numbers as numbers and spaces trimmed', () => {
    expect(toFilters({ ...EMPTY_ADVANCED, city: ' Surat ', ageMin: '25', verifiedOnly: true })).toEqual({ city: 'Surat', ageMin: 25, verifiedOnly: true });
  });

  it('builds a query string and keeps the cursor out of the filters', () => {
    expect(toQuery({ city: 'Surat', ageMin: 25 }, 'abc')).toBe('city=Surat&ageMin=25&cursor=abc');
  });
});

describe('describeFilters', () => {
  it('reads like a sentence a member would write', () => {
    expect(describeFilters({ city: 'Vadodara', ageMin: 25, ageMax: 30, profession: 'engineer', withPhoto: true })).toBe('Vadodara, age 25-30, engineer, with photo');
    expect(describeFilters({ ageMin: 28, heightMaxCm: 170, diet: 'vegetarian', maritalStatus: 'divorced' })).toBe('Divorced, Vegetarian, age 28+, height up to 170 cm');
  });
});

describe('viewedAgo', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  it('uses the unit a person would say', () => {
    expect(viewedAgo('2026-12-07T11:59:40Z', now)).toBe('just now');
    expect(viewedAgo('2026-12-07T11:30:00Z', now)).toBe('30 minutes ago');
    expect(viewedAgo('2026-12-07T10:00:00Z', now)).toBe('2 hours ago');
    expect(viewedAgo('2026-12-06T10:00:00Z', now)).toBe('yesterday');
    expect(viewedAgo('2026-12-03T12:00:00Z', now)).toBe('4 days ago');
  });
});
