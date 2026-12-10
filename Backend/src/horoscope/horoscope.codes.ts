/**
 * Stable codes for the horoscope fields (spec/03 section 11). Order matters: index 0 is the first
 * sign or star of the sidereal zodiac, so positions can be derived arithmetically.
 */
export const RASHIS = [
  'mesha', 'vrishabha', 'mithuna', 'karka', 'simha', 'kanya',
  'tula', 'vrishchika', 'dhanu', 'makara', 'kumbha', 'meena',
] as const;
export type Rashi = (typeof RASHIS)[number];

export const NAKSHATRAS = [
  'ashwini', 'bharani', 'krittika', 'rohini', 'mrigashira', 'ardra', 'punarvasu', 'pushya', 'ashlesha',
  'magha', 'purvaPhalguni', 'uttaraPhalguni', 'hasta', 'chitra', 'swati', 'vishakha', 'anuradha', 'jyeshtha',
  'mula', 'purvaAshadha', 'uttaraAshadha', 'shravana', 'dhanishta', 'shatabhisha', 'purvaBhadrapada',
  'uttaraBhadrapada', 'revati',
] as const;
export type Nakshatra = (typeof NAKSHATRAS)[number];

export const BIRTH_TIME_ACCURACIES = ['exact', 'approximate', 'unknown'] as const;
export type BirthTimeAccuracy = (typeof BIRTH_TIME_ACCURACIES)[number];

export const CHART_STYLES = ['northIndian', 'southIndian'] as const;
export type ChartStyle = (typeof CHART_STYLES)[number];

export const HOROSCOPE_VISIBILITIES = ['premium', 'public'] as const;
export type HoroscopeVisibility = (typeof HOROSCOPE_VISIBILITIES)[number];

/** Arc of the zodiac in minutes of arc: a sign is 30 degrees, a star 13 degrees 20 minutes. */
const SIGN_ARC = 30 * 60;
const STAR_ARC = 800;

/**
 * Whether a star can lie in a sign. Pure geometry: the star's arc must overlap the sign's arc.
 * Krittika, for example, starts in Mesha and ends in Vrishabha, so both are valid; Ashwini lies
 * wholly in Mesha.
 */
export function starFitsSign(nakshatra: Nakshatra, rashi: Rashi): boolean {
  const star = NAKSHATRAS.indexOf(nakshatra);
  const sign = RASHIS.indexOf(rashi);
  const starStart = star * STAR_ARC;
  const signStart = sign * SIGN_ARC;
  return starStart < signStart + SIGN_ARC && starStart + STAR_ARC > signStart;
}

/** The signs a star can fall in (one or two), for the client's rashi picker. */
export function signsForStar(nakshatra: Nakshatra): Rashi[] {
  return RASHIS.filter((rashi) => starFitsSign(nakshatra, rashi));
}

/** Whether a quarter (pada, 1-4) of a star lies in a sign: Krittika pada 1 is in Mesha, padas 2-4 in Vrishabha. */
export function padaFitsSign(nakshatra: Nakshatra, pada: number, rashi: Rashi): boolean {
  const start = NAKSHATRAS.indexOf(nakshatra) * STAR_ARC + (pada - 1) * (STAR_ARC / 4);
  const signStart = RASHIS.indexOf(rashi) * SIGN_ARC;
  return start < signStart + SIGN_ARC && start + STAR_ARC / 4 > signStart;
}

/** Readable names for documents (proper nouns, so the same in every language). */
export function rashiName(code: string | null): string | null {
  if (!code) return null;
  return code === 'vrishchika' ? 'Vrischika' : code.charAt(0).toUpperCase() + code.slice(1);
}

export function nakshatraName(code: string | null): string | null {
  if (!code) return null;
  return code.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
}
