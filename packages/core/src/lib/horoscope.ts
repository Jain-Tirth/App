/** Horoscope codes and labels; the codes and order match the Backend (src/horoscope/horoscope.codes.ts). */
export const RASHI_CHOICES: { value: string; label: string }[] = [
  { value: 'mesha', label: 'Mesha (Aries)' },
  { value: 'vrishabha', label: 'Vrishabha (Taurus)' },
  { value: 'mithuna', label: 'Mithuna (Gemini)' },
  { value: 'karka', label: 'Karka (Cancer)' },
  { value: 'simha', label: 'Simha (Leo)' },
  { value: 'kanya', label: 'Kanya (Virgo)' },
  { value: 'tula', label: 'Tula (Libra)' },
  { value: 'vrishchika', label: 'Vrishchika (Scorpio)' },
  { value: 'dhanu', label: 'Dhanu (Sagittarius)' },
  { value: 'makara', label: 'Makara (Capricorn)' },
  { value: 'kumbha', label: 'Kumbha (Aquarius)' },
  { value: 'meena', label: 'Meena (Pisces)' },
];

export const NAKSHATRA_CHOICES: { value: string; label: string }[] = [
  ['ashwini', 'Ashwini'], ['bharani', 'Bharani'], ['krittika', 'Krittika'], ['rohini', 'Rohini'],
  ['mrigashira', 'Mrigashira'], ['ardra', 'Ardra'], ['punarvasu', 'Punarvasu'], ['pushya', 'Pushya'],
  ['ashlesha', 'Ashlesha'], ['magha', 'Magha'], ['purvaPhalguni', 'Purva Phalguni'], ['uttaraPhalguni', 'Uttara Phalguni'],
  ['hasta', 'Hasta'], ['chitra', 'Chitra'], ['swati', 'Swati'], ['vishakha', 'Vishakha'], ['anuradha', 'Anuradha'],
  ['jyeshtha', 'Jyeshtha'], ['mula', 'Mula'], ['purvaAshadha', 'Purva Ashadha'], ['uttaraAshadha', 'Uttara Ashadha'],
  ['shravana', 'Shravana'], ['dhanishta', 'Dhanishta'], ['shatabhisha', 'Shatabhisha'],
  ['purvaBhadrapada', 'Purva Bhadrapada'], ['uttaraBhadrapada', 'Uttara Bhadrapada'], ['revati', 'Revati'],
].map(([value, label]) => ({ value, label }));

export const ACCURACY_CHOICES = [
  { value: 'exact', label: 'Exact' },
  { value: 'approximate', label: 'Approximate' },
  { value: 'unknown', label: 'Not known' },
] as const;

const label = (choices: { value: string; label: string }[], value: string | null) =>
  value === null ? null : (choices.find((c) => c.value === value)?.label ?? value);
export const rashiLabel = (value: string | null) => label(RASHI_CHOICES, value);
export const nakshatraLabel = (value: string | null) => label(NAKSHATRA_CHOICES, value);

/** A star spans 13 degrees 20 minutes, a sign 30 degrees; the star fits when the arcs overlap. */
export function starFitsSign(nakshatra: string, rashi: string): boolean {
  const star = NAKSHATRA_CHOICES.findIndex((c) => c.value === nakshatra);
  const sign = RASHI_CHOICES.findIndex((c) => c.value === rashi);
  if (star < 0 || sign < 0) return false;
  return star * 800 < (sign + 1) * 1800 && (star + 1) * 800 > sign * 1800;
}

/** The rashis a member can pick once a nakshatra is chosen (all twelve before). */
export function rashisFor(nakshatra: string): { value: string; label: string }[] {
  return nakshatra === '' ? RASHI_CHOICES : RASHI_CHOICES.filter((c) => starFitsSign(nakshatra, c.value));
}

/** The padas (1-4) of a star that lie in the chosen sign; all four when no sign is chosen. */
export function padasFor(nakshatra: string, rashi: string): number[] {
  const star = NAKSHATRA_CHOICES.findIndex((c) => c.value === nakshatra);
  const sign = RASHI_CHOICES.findIndex((c) => c.value === rashi);
  if (star < 0) return [];
  if (sign < 0) return [1, 2, 3, 4];
  return [1, 2, 3, 4].filter((p) => {
    const start = star * 800 + (p - 1) * 200;
    return start < (sign + 1) * 1800 && start + 200 > sign * 1800;
  });
}

export const DOSH_LABEL: Record<string, string> = { yes: 'Yes', no: 'No', dontKnow: "Don't know" };

/** A calendar date (YYYY-MM-DD) shown as written, never shifted by the viewer's time zone. */
export function formatBirthDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Why the birth place cannot be saved yet, or null. Both coordinates or neither, each inside its range. */
export function placeProblem(form: { birthLatitude: string; birthLongitude: string }): string | null {
  const lat = form.birthLatitude.trim();
  const lon = form.birthLongitude.trim();
  if (lat === '' && lon === '') return null;
  if (lat === '' || lon === '') return 'Enter both the latitude and the longitude, or leave both empty.';
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || la < -90 || la > 90) return 'Latitude must be a number between -90 and 90.';
  if (!Number.isFinite(lo) || lo < -180 || lo > 180) return 'Longitude must be a number between -180 and 180.';
  return null;
}
