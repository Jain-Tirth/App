import * as Astronomy from 'astronomy-engine';
import { NAKSHATRAS, RASHIS, type Nakshatra, type Rashi } from '../horoscope.codes';

/** Stored with every result (spec/07 section 3.3). Change it whenever the maths or a rule set changes. */
export const CHART_ENGINE_VERSION = 'computed-1.0.0-lahiri-wholesign';

export type ManglikRuleSet = 'lagna' | 'lagnaMoon' | 'lagnaMoonVenus';
export const MANGLIK_RULE_SETS: readonly ManglikRuleSet[] = ['lagna', 'lagnaMoon', 'lagnaMoonVenus'];
/** Houses (counted from the reference point) in which Mars makes a person Manglik. */
export const MANGLIK_HOUSES = [1, 2, 4, 7, 8, 12] as const;

export interface ChartInput {
  /** Birth date, YYYY-MM-DD. */
  date: string;
  /** Birth time HH:mm in the local time of the birthplace; absent when unknown. */
  time?: string;
  /** IANA zone of the birthplace, e.g. Asia/Kolkata. */
  timezone: string;
  latitude: number;
  longitude: number;
  style: 'northIndian' | 'southIndian';
  manglikRules?: ManglikRuleSet;
}

export type PlanetCode = 'sun' | 'moon' | 'mars' | 'mercury' | 'jupiter' | 'venus' | 'saturn' | 'rahu' | 'ketu';

export interface ChartResult {
  rashi: Rashi;
  nakshatra: Nakshatra;
  nakshatraPada: 1 | 2 | 3 | 4;
  manglik: 'yes' | 'no' | 'unknown';
  manglikReason: string;
  doshas: Array<{ code: string; present: boolean; note?: string }>;
  /** Whole-sign houses from the ascendant; empty when the birth time is unknown. */
  houses: Array<{ house: number; sign: Rashi; planets: PlanetCode[] }>;
  moonLongitude: number;
  ascendant: Rashi | null;
  planets: Record<PlanetCode, { longitude: number; sign: Rashi }>;
  style: ChartInput['style'];
  computedAt: string;
  engineVersion: string;
  confidence: 'high' | 'medium' | 'low';
  notes: string[];
}

const norm = (deg: number) => ((deg % 360) + 360) % 360;
const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (radians: number) => (radians * 180) / Math.PI;
const signOf = (longitude: number): Rashi => RASHIS[Math.floor(norm(longitude) / 30)];

/** Lahiri (Chitrapaksha) ayanamsa: 23 51' 11" at 2000-01-01 and the general precession rate (50.29" a year). */
export function lahiriAyanamsa(date: Date): number {
  const years = (date.getTime() - Date.UTC(2000, 0, 1, 12)) / (365.25 * 86_400_000);
  return 23.85306 + 0.0139697 * years;
}

/** The UTC instant of a local wall-clock time in an IANA zone (handles DST by one refinement). */
export function localToUtc(date: string, time: string, timezone: string): Date {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const offsetAt = (instant: number) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(instant));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - instant;
  };
  const first = wall - offsetAt(wall);
  return new Date(wall - offsetAt(first));
}

/** Sidereal (Lahiri) longitude of a planet or the Moon, in degrees 0 to 360. */
function siderealLongitude(body: Astronomy.Body, when: Date): number {
  const ecliptic = Astronomy.Ecliptic(Astronomy.GeoVector(body, when, true));
  return norm(ecliptic.elon - lahiriAyanamsa(when));
}

/** Mean lunar node (Rahu), sidereal. Ketu is 180 degrees opposite. */
function rahuLongitude(when: Date): number {
  const centuries = (when.getTime() - Date.UTC(2000, 0, 1, 12)) / (36525 * 86_400_000);
  return norm(125.04452 - 1934.136261 * centuries - lahiriAyanamsa(when));
}

/** Sidereal ascendant for an instant and place. */
export function siderealAscendant(when: Date, latitude: number, longitude: number): number {
  const lst = rad(norm(Astronomy.SiderealTime(when) * 15 + longitude));
  const centuries = (when.getTime() - Date.UTC(2000, 0, 1, 12)) / (36525 * 86_400_000);
  const epsilon = rad(23.439291 - 0.0130042 * centuries);
  const tropical = norm(deg(Math.atan2(Math.cos(lst), -(Math.sin(lst) * Math.cos(epsilon) + Math.tan(rad(latitude)) * Math.sin(epsilon)))));
  return norm(tropical - lahiriAyanamsa(when));
}

export function nakshatraOf(moonLongitude: number): { nakshatra: Nakshatra; pada: 1 | 2 | 3 | 4 } {
  const arc = 360 / 27;
  const index = Math.min(26, Math.floor(norm(moonLongitude) / arc));
  const pada = (Math.min(3, Math.floor((norm(moonLongitude) - index * arc) / (arc / 4))) + 1) as 1 | 2 | 3 | 4;
  return { nakshatra: NAKSHATRAS[index], pada };
}

/** House (1 to 12) of a sign counted from a reference sign. */
const houseFrom = (referenceSign: Rashi, sign: Rashi) => ((RASHIS.indexOf(sign) - RASHIS.indexOf(referenceSign) + 12) % 12) + 1;

/**
 * Manglik by Mars's house from the ascendant (and, by rule set, from the Moon and Venus). Traditions differ, so the
 * rule set is a setting and the reason is returned for the UI to explain instead of an absolute claim (spec/07 3.4).
 */
export function manglikFor(rules: ManglikRuleSet, marsSign: Rashi, ascendant: Rashi | null, moonSign: Rashi, venusSign: Rashi) {
  const refs: Array<[string, Rashi | null]> = [['the ascendant', ascendant]];
  if (rules !== 'lagna') refs.push(['the Moon', moonSign]);
  if (rules === 'lagnaMoonVenus') refs.push(['Venus', venusSign]);
  const hits: string[] = [];
  let unknown = false;
  for (const [label, sign] of refs) {
    if (!sign) {
      unknown = true;
      continue;
    }
    const house = houseFrom(sign, marsSign);
    if ((MANGLIK_HOUSES as readonly number[]).includes(house)) hits.push(`Mars is in house ${house} from ${label}`);
  }
  if (hits.length > 0) return { manglik: 'yes' as const, reason: `${hits.join('; ')}.` };
  if (unknown && ascendant === null) return { manglik: 'unknown' as const, reason: 'The birth time is needed to place the ascendant.' };
  return { manglik: 'no' as const, reason: 'Mars is not in a Manglik house from the points checked.' };
}

const BODIES: Array<[PlanetCode, Astronomy.Body]> = [
  ['sun', Astronomy.Body.Sun], ['moon', Astronomy.Body.Moon], ['mars', Astronomy.Body.Mars], ['mercury', Astronomy.Body.Mercury],
  ['jupiter', Astronomy.Body.Jupiter], ['venus', Astronomy.Body.Venus], ['saturn', Astronomy.Body.Saturn],
];

/** Computes a birth chart. Pure and server-side so the API, web app and PDFs agree. Without a time the Moon is taken at local noon. */
export function computeChart(input: ChartInput, now: Date = new Date()): ChartResult {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new RangeError('date must be YYYY-MM-DD');
  if (input.time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) throw new RangeError('time must be HH:mm');
  if (!(input.latitude >= -90 && input.latitude <= 90) || !(input.longitude >= -180 && input.longitude <= 180)) throw new RangeError('coordinates out of range');

  const timeKnown = input.time !== undefined;
  const when = localToUtc(input.date, input.time ?? '12:00', input.timezone);
  const planets = {} as ChartResult['planets'];
  for (const [code, body] of BODIES) {
    const longitude = siderealLongitude(body, when);
    planets[code] = { longitude, sign: signOf(longitude) };
  }
  const rahu = rahuLongitude(when);
  planets.rahu = { longitude: rahu, sign: signOf(rahu) };
  planets.ketu = { longitude: norm(rahu + 180), sign: signOf(rahu + 180) };

  const moon = planets.moon.longitude;
  const { nakshatra, pada } = nakshatraOf(moon);
  const ascendantLongitude = timeKnown ? siderealAscendant(when, input.latitude, input.longitude) : null;
  const ascendant = ascendantLongitude === null ? null : signOf(ascendantLongitude);

  const houses: ChartResult['houses'] = ascendant
    ? Array.from({ length: 12 }, (_, i) => {
        const sign = RASHIS[(RASHIS.indexOf(ascendant) + i) % 12];
        return { house: i + 1, sign, planets: (Object.keys(planets) as PlanetCode[]).filter((p) => planets[p].sign === sign) };
      })
    : [];

  const notes: string[] = [];
  if (!timeKnown) notes.push('Birth time unknown: the Moon is taken at local noon and the ascendant and houses are not computed.');
  const intoNextStar = (norm(moon) % (360 / 27)) / (360 / 27);
  if (!timeKnown && (intoNextStar < 0.25 || intoNextStar > 0.75)) notes.push('The Moon is close to a star boundary, so the birth star may differ with the real birth time.');
  const rules = input.manglikRules ?? 'lagna';
  const manglik = manglikFor(rules, planets.mars.sign, ascendant, planets.moon.sign, planets.venus.sign);

  return {
    rashi: planets.moon.sign,
    nakshatra,
    nakshatraPada: pada,
    manglik: manglik.manglik,
    manglikReason: manglik.reason,
    doshas: [{ code: 'manglik', present: manglik.manglik === 'yes', note: `Rule set: ${rules}. ${manglik.reason}` }],
    houses,
    moonLongitude: Math.round(moon * 10000) / 10000,
    ascendant,
    planets,
    style: input.style,
    computedAt: now.toISOString(),
    engineVersion: CHART_ENGINE_VERSION,
    confidence: timeKnown ? 'high' : 'low',
    notes,
  };
}
