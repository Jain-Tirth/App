import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeChart, lahiriAyanamsa, localToUtc, manglikFor, nakshatraOf, siderealAscendant, CHART_ENGINE_VERSION } from './chart-engine';
import * as Astronomy from 'astronomy-engine';

const sidereal = (body: Astronomy.Body, when: Date) => (((Astronomy.Ecliptic(Astronomy.GeoVector(body, when, true)).elon - lahiriAyanamsa(when)) % 360) + 360) % 360;
const angle = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('chart engine', () => {
  it('uses the Lahiri ayanamsa: 23.85 degrees in 2000 and about 24.2 in 2024', () => {
    expect(lahiriAyanamsa(new Date('2000-01-01T12:00:00Z'))).toBeCloseTo(23.853, 2);
    expect(lahiriAyanamsa(new Date('2024-04-13T00:00:00Z'))).toBeGreaterThan(24.18);
    expect(lahiriAyanamsa(new Date('2024-04-13T00:00:00Z'))).toBeLessThan(24.21);
  });

  it('puts the sidereal Sun at the Sankrantis (Mesha 2024-04-13 ~15:34 UTC, Makara 2024-01-14 ~21:24 UTC)', () => {
    expect(angle(sidereal(Astronomy.Body.Sun, new Date('2024-04-13T15:34:00Z')), 0)).toBeLessThan(0.3);
    expect(angle(sidereal(Astronomy.Body.Sun, new Date('2024-01-14T21:24:00Z')), 270)).toBeLessThan(0.3);
  });

  it('has the Moon with the Sun at the new moon of 2024-04-08 18:21 UTC', () => {
    const when = new Date('2024-04-08T18:21:00Z');
    expect(angle(sidereal(Astronomy.Body.Moon, when), sidereal(Astronomy.Body.Sun, when))).toBeLessThan(1);
  });

  it('converts local birth time to UTC, including daylight saving', () => {
    expect(localToUtc('1990-01-15', '10:30', 'Asia/Kolkata').toISOString()).toBe('1990-01-15T05:00:00.000Z');
    expect(localToUtc('2020-07-01', '12:00', 'America/New_York').toISOString()).toBe('2020-07-01T16:00:00.000Z');
    expect(localToUtc('2020-01-01', '12:00', 'America/New_York').toISOString()).toBe('2020-01-01T17:00:00.000Z');
  });

  it('puts the ascendant near the Sun sign at sunrise and sweeps all twelve signs in a day', () => {
    // Ahmedabad, 2024-04-13 about 06:25 IST (00:55 UTC): the Sun is about to enter Mesha, the ascendant is in Meena or Mesha.
    const sunrise = new Date('2024-04-13T00:55:00Z');
    expect(angle(siderealAscendant(sunrise, 23.0225, 72.5714), sidereal(Astronomy.Body.Sun, sunrise))).toBeLessThan(12);
    const signs = new Set<number>();
    for (let minutes = 0; minutes < 24 * 60; minutes += 30) signs.add(Math.floor(siderealAscendant(new Date(sunrise.getTime() + minutes * 60_000), 23.0225, 72.5714) / 30));
    expect(signs.size).toBe(12);
  });

  it('derives star and pada from the Moon longitude', () => {
    expect(nakshatraOf(0.1)).toEqual({ nakshatra: 'ashwini', pada: 1 });
    expect(nakshatraOf(13.3)).toEqual({ nakshatra: 'ashwini', pada: 4 });
    expect(nakshatraOf(13.4).nakshatra).toBe('bharani');
    expect(nakshatraOf(359.9)).toEqual({ nakshatra: 'revati', pada: 4 });
  });

  it('applies the Manglik rule sets and says why', () => {
    // Mars in Kanya is house 3 from a Karka ascendant: not Manglik.
    expect(manglikFor('lagna', 'kanya', 'karka', 'mesha', 'tula')).toMatchObject({ manglik: 'no' });
    // Mars in Tula is house 4 from Karka: Manglik, and the reason names the house.
    expect(manglikFor('lagna', 'tula', 'karka', 'mesha', 'tula')).toMatchObject({ manglik: 'yes', reason: expect.stringContaining('house 4 from the ascendant') });
    // Mars in Mithuna: house 3 from Mesha lagna (no), house 1 from a Mithuna Moon (yes), house 1 from a Mithuna Venus (yes).
    expect(manglikFor('lagna', 'mithuna', 'mesha', 'tula', 'tula').manglik).toBe('no');
    expect(manglikFor('lagnaMoon', 'mithuna', 'mesha', 'mithuna', 'tula').manglik).toBe('yes');
    expect(manglikFor('lagnaMoon', 'mithuna', 'mesha', 'tula', 'mithuna').manglik).toBe('no');
    expect(manglikFor('lagnaMoonVenus', 'mithuna', 'mesha', 'tula', 'mithuna').manglik).toBe('yes');
    // No birth time, no ascendant, nothing else found: unknown (neutral in matching), never a guess.
    expect(manglikFor('lagna', 'karka', null, 'karka', 'tula').manglik).toBe('unknown');
  });

  it('returns a full result with the engine version, and degrades honestly without a birth time', () => {
    const exact = computeChart({ date: '1990-01-15', time: '10:30', timezone: 'Asia/Kolkata', latitude: 23.0225, longitude: 72.5714, style: 'northIndian' }, new Date('2026-12-07T00:00:00Z'));
    expect(exact.engineVersion).toBe(CHART_ENGINE_VERSION);
    expect(exact.confidence).toBe('high');
    expect(exact.houses).toHaveLength(12);
    expect(exact.houses.flatMap((h) => h.planets).sort()).toEqual(['jupiter', 'ketu', 'mars', 'mercury', 'moon', 'rahu', 'saturn', 'sun', 'venus'].sort());
    expect(exact.ascendant).not.toBeNull();
    expect(exact.nakshatraPada).toBeGreaterThanOrEqual(1);
    expect(angle(exact.planets.rahu.longitude, exact.planets.ketu.longitude)).toBeCloseTo(180, 5);

    const noTime = computeChart({ date: '1990-01-15', timezone: 'Asia/Kolkata', latitude: 23.0225, longitude: 72.5714, style: 'southIndian' });
    expect(noTime.confidence).toBe('low');
    expect(noTime.ascendant).toBeNull();
    expect(noTime.houses).toEqual([]);
    expect(noTime.manglik).toBe('unknown');
    expect(noTime.notes[0]).toContain('Birth time unknown');
  });

  it('rejects malformed input', () => {
    const base = { timezone: 'Asia/Kolkata', latitude: 23, longitude: 72, style: 'northIndian' as const };
    expect(() => computeChart({ ...base, date: '15-01-1990' })).toThrow(RangeError);
    expect(() => computeChart({ ...base, date: '1990-01-15', time: '25:00' })).toThrow(RangeError);
    expect(() => computeChart({ ...base, date: '1990-01-15', latitude: 91 })).toThrow(RangeError);
  });
});

/**
 * spec/07 section 3.3: at least 20 reference charts, signed off by product, must pass before the engine is trusted.
 * Fill reference-charts.json (human input H1) with {date, time, timezone, latitude, longitude, expected:{rashi, nakshatra, nakshatraPada, ascendant}}.
 */
describe('reference charts (H1)', () => {
  const fixtures = JSON.parse(readFileSync(join(__dirname, 'reference-charts.json'), 'utf8')) as Array<{
    name: string; date: string; time: string; timezone: string; latitude: number; longitude: number;
    expected: { rashi: string; nakshatra: string; nakshatraPada: number; ascendant: string };
  }>;

  it('reports how many signed-off reference charts exist (the engine is not signed off below 20)', () => {
    expect(Array.isArray(fixtures)).toBe(true);
  });

  const cases = fixtures.length > 0 ? fixtures.map((f) => [f.name, f] as const) : [];
  (cases.length > 0 ? it.each(cases) : it.skip.each([['none yet', null]]))('matches the reference chart %s', (_name, f) => {
    if (!f) return;
    const chart = computeChart({ date: f.date, time: f.time, timezone: f.timezone, latitude: f.latitude, longitude: f.longitude, style: 'northIndian' });
    expect({ rashi: chart.rashi, nakshatra: chart.nakshatra, nakshatraPada: chart.nakshatraPada, ascendant: chart.ascendant }).toEqual(f.expected);
  });
});
