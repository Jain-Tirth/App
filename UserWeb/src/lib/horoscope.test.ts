import { describe, expect, it } from 'vitest';
import { NAKSHATRA_CHOICES, RASHI_CHOICES, formatBirthDate, nakshatraLabel, rashiLabel, rashisFor, starFitsSign, padasFor, placeProblem } from './horoscope';

describe('horoscope choices', () => {
  it('lists 12 rashis and 27 nakshatras with unique codes', () => {
    expect(new Set(RASHI_CHOICES.map((c) => c.value)).size).toBe(12);
    expect(new Set(NAKSHATRA_CHOICES.map((c) => c.value)).size).toBe(27);
  });

  it('offers only the signs a star can lie in', () => {
    expect(rashisFor('').length).toBe(12);
    expect(rashisFor('ashwini').map((c) => c.value)).toEqual(['mesha']);
    expect(rashisFor('krittika').map((c) => c.value)).toEqual(['mesha', 'vrishabha']);
    expect(rashisFor('purvaBhadrapada').map((c) => c.value)).toEqual(['kumbha', 'meena']);
    expect(starFitsSign('revati', 'mesha')).toBe(false);
    expect(starFitsSign('unknown', 'mesha')).toBe(false);
  });

  it('labels codes and passes empty values through', () => {
    expect(rashiLabel('vrishabha')).toBe('Vrishabha (Taurus)');
    expect(nakshatraLabel('purvaPhalguni')).toBe('Purva Phalguni');
    expect(rashiLabel(null)).toBeNull();
  });
});

describe('formatBirthDate', () => {
  it('keeps the calendar day whatever the time zone', () => {
    const local = (y: number, m: number, d: number) =>
      new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    expect(formatBirthDate('1995-05-05')).toBe(local(1995, 5, 5));
    // New Year's Day is where a UTC parse would slip back into the previous year west of Greenwich.
    expect(formatBirthDate('2000-01-01')).toBe(local(2000, 1, 1));
    expect(formatBirthDate('2000-01-01')).toContain('2000');
  });
});

describe('padasFor', () => {
  it('offers only the quarters of the star that lie in the chosen sign', () => {
    expect(padasFor('krittika', 'mesha')).toEqual([1]);
    expect(padasFor('krittika', 'vrishabha')).toEqual([2, 3, 4]);
    expect(padasFor('ashwini', 'mesha')).toEqual([1, 2, 3, 4]);
    expect(padasFor('krittika', '')).toEqual([1, 2, 3, 4]);
    expect(padasFor('', 'mesha')).toEqual([]);
  });
});

describe('placeProblem', () => {
  it('accepts no place, or a complete one inside range', () => {
    expect(placeProblem({ birthLatitude: '', birthLongitude: '' })).toBeNull();
    expect(placeProblem({ birthLatitude: '23.0225', birthLongitude: '72.5714' })).toBeNull();
    expect(placeProblem({ birthLatitude: '-90', birthLongitude: '180' })).toBeNull();
  });

  it('asks for both coordinates, numbers, and values in range', () => {
    expect(placeProblem({ birthLatitude: '23', birthLongitude: '' })).toMatch(/both/);
    expect(placeProblem({ birthLatitude: 'abc', birthLongitude: '72' })).toMatch(/Latitude/);
    expect(placeProblem({ birthLatitude: '91', birthLongitude: '72' })).toMatch(/Latitude/);
    expect(placeProblem({ birthLatitude: '23', birthLongitude: '181' })).toMatch(/Longitude/);
    expect(placeProblem({ birthLatitude: '23', birthLongitude: ' ' })).toMatch(/both/);
  });
});
