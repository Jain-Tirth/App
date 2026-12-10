import type { Nakshatra, Rashi } from './horoscope.codes';

/**
 * Guna Milan tables, copied from "Guna Milan Scoring Tables (for pandit verification).pdf" (supplied 2026-12-07).
 *
 * STATUS: DRAFT, NOT SIGNED OFF. The document itself marks three gaps for the pandit:
 *  - Yoni: only "same animal" (4) and the sworn-enemy pairs (0) are given; the friendly/neutral/enemy cells
 *    of the 14 x 14 matrix are "PANDIT TO COMPLETE". Those cells are null here and the engine reports them as pending.
 *  - Gana: "Books vary on the mixed-gana cells. Pandit to confirm."
 *  - Bhakoot: which exceptions cancel the dosha is "Pandit to confirm"; until then exceptions are notes only (H2 default).
 * The feature flag 'horoscope.gunaMilan.enabled' stays off until this file is completed and signed.
 * Any change to a value here must bump GUNA_MILAN_ENGINE_VERSION so cached results are not reused.
 */
export const GUNA_MILAN_TABLES_STATUS = { signedOff: false, signedBy: null as string | null, signedOn: null as string | null };
export const GUNA_MILAN_ENGINE_VERSION = 'ashtakoot-draft-2026-12-07';

export type VarnaGroup = 'brahmin' | 'kshatriya' | 'vaishya' | 'shudra';
/** Higher rank first: Brahmin > Kshatriya > Vaishya > Shudra. */
export const VARNA_RANK: Record<VarnaGroup, number> = { brahmin: 4, kshatriya: 3, vaishya: 2, shudra: 1 };
export const VARNA_OF: Record<Rashi, VarnaGroup> = {
  karka: 'brahmin', vrishchika: 'brahmin', meena: 'brahmin',
  mesha: 'kshatriya', simha: 'kshatriya', dhanu: 'kshatriya',
  vrishabha: 'vaishya', kanya: 'vaishya', makara: 'vaishya',
  mithuna: 'shudra', tula: 'shudra', kumbha: 'shudra',
};

export type VashyaGroup = 'chatushpada' | 'manav' | 'jalchar' | 'vanchar' | 'keet';
/** Dhanu and Makara change group at the middle of the sign (15 degrees). */
export const VASHYA_OF: Record<Rashi, VashyaGroup | { firstHalf: VashyaGroup; secondHalf: VashyaGroup }> = {
  mesha: 'chatushpada', vrishabha: 'chatushpada', mithuna: 'manav', karka: 'jalchar', simha: 'vanchar',
  kanya: 'manav', tula: 'manav', vrishchika: 'keet',
  dhanu: { firstHalf: 'manav', secondHalf: 'chatushpada' },
  makara: { firstHalf: 'chatushpada', secondHalf: 'jalchar' },
  kumbha: 'manav', meena: 'jalchar',
};
/** Points, groom's group (row) against bride's group (column). */
export const VASHYA_POINTS: Record<VashyaGroup, Record<VashyaGroup, number>> = {
  chatushpada: { chatushpada: 2, manav: 1, jalchar: 1, vanchar: 0.5, keet: 1 },
  manav: { chatushpada: 1, manav: 2, jalchar: 0.5, vanchar: 0, keet: 1 },
  jalchar: { chatushpada: 1, manav: 0.5, jalchar: 2, vanchar: 1, keet: 1 },
  vanchar: { chatushpada: 0, manav: 0, jalchar: 0, vanchar: 2, keet: 0 },
  keet: { chatushpada: 1, manav: 1, jalchar: 1, vanchar: 0, keet: 2 },
};

/** Tara: a remainder of 3, 5 or 7 (count from one star to the other, divided by 9) is unfavourable. */
export const TARA_BAD_REMAINDERS = [3, 5, 7];

export type YoniAnimal =
  | 'horse' | 'elephant' | 'sheep' | 'serpent' | 'dog' | 'cat' | 'rat' | 'cow' | 'buffalo' | 'tiger' | 'deer' | 'monkey' | 'mongoose' | 'lion';
export const YONI_OF: Record<Nakshatra, YoniAnimal> = {
  ashwini: 'horse', shatabhisha: 'horse',
  bharani: 'elephant', revati: 'elephant',
  krittika: 'sheep', pushya: 'sheep',
  rohini: 'serpent', mrigashira: 'serpent',
  ardra: 'dog', mula: 'dog',
  punarvasu: 'cat', ashlesha: 'cat',
  magha: 'rat', purvaPhalguni: 'rat',
  uttaraPhalguni: 'cow', uttaraBhadrapada: 'cow',
  hasta: 'buffalo', swati: 'buffalo',
  chitra: 'tiger', vishakha: 'tiger',
  anuradha: 'deer', jyeshtha: 'deer',
  purvaAshadha: 'monkey', shravana: 'monkey',
  uttaraAshadha: 'mongoose',
  dhanishta: 'lion', purvaBhadrapada: 'lion',
};
export const YONI_SAME_ANIMAL = 4;
export const YONI_SWORN_ENEMIES: Array<[YoniAnimal, YoniAnimal]> = [
  ['cow', 'tiger'], ['elephant', 'lion'], ['horse', 'buffalo'], ['dog', 'deer'], ['serpent', 'mongoose'], ['monkey', 'sheep'], ['cat', 'rat'],
];
/**
 * The friendly (3), neutral (2) and enemy (1) cells. PANDIT TO COMPLETE: empty until the signed table arrives.
 * Key: the two animals sorted alphabetically and joined with '|', e.g. 'cow|horse'.
 */
export const YONI_MIDDLE_POINTS: Partial<Record<string, 1 | 2 | 3>> = {};

export type Planet = 'sun' | 'moon' | 'mars' | 'mercury' | 'jupiter' | 'venus' | 'saturn';
export const LORD_OF: Record<Rashi, Planet> = {
  simha: 'sun', karka: 'moon', mesha: 'mars', vrishchika: 'mars', mithuna: 'mercury', kanya: 'mercury',
  dhanu: 'jupiter', meena: 'jupiter', vrishabha: 'venus', tula: 'venus', makara: 'saturn', kumbha: 'saturn',
};
type Relation = 'friend' | 'neutral' | 'enemy';
const rel = (friends: Planet[], neutral: Planet[], enemies: Planet[]) => {
  const out = {} as Record<Planet, Relation>;
  for (const p of friends) out[p] = 'friend';
  for (const p of neutral) out[p] = 'neutral';
  for (const p of enemies) out[p] = 'enemy';
  return out;
};
/** How each planet regards the others (natural friendship). */
export const PLANET_RELATIONS: Record<Planet, Partial<Record<Planet, Relation>>> = {
  sun: rel(['moon', 'mars', 'jupiter'], ['mercury'], ['venus', 'saturn']),
  moon: rel(['sun', 'mercury'], ['mars', 'jupiter', 'venus', 'saturn'], []),
  mars: rel(['sun', 'moon', 'jupiter'], ['venus', 'saturn'], ['mercury']),
  mercury: rel(['sun', 'venus'], ['mars', 'jupiter', 'saturn'], ['moon']),
  jupiter: rel(['sun', 'moon', 'mars'], ['saturn'], ['mercury', 'venus']),
  venus: rel(['mercury', 'saturn'], ['mars', 'jupiter'], ['sun', 'moon']),
  saturn: rel(['mercury', 'venus'], ['jupiter'], ['sun', 'moon', 'mars']),
};
/** Same lord 5, both friends 5, friend + neutral 4, both neutral 3, friend + enemy 1, neutral + enemy 0.5, both enemies 0. */
export const GRAHA_MAITRI_POINTS: Record<string, number> = {
  'friend|friend': 5, 'friend|neutral': 4, 'neutral|neutral': 3, 'enemy|friend': 1, 'enemy|neutral': 0.5, 'enemy|enemy': 0,
};

export type Gana = 'deva' | 'manushya' | 'rakshasa';
export const GANA_OF: Record<Nakshatra, Gana> = {
  ashwini: 'deva', mrigashira: 'deva', punarvasu: 'deva', pushya: 'deva', hasta: 'deva', swati: 'deva', anuradha: 'deva', shravana: 'deva', revati: 'deva',
  bharani: 'manushya', rohini: 'manushya', ardra: 'manushya', purvaPhalguni: 'manushya', uttaraPhalguni: 'manushya',
  purvaAshadha: 'manushya', uttaraAshadha: 'manushya', purvaBhadrapada: 'manushya', uttaraBhadrapada: 'manushya',
  krittika: 'rakshasa', ashlesha: 'rakshasa', magha: 'rakshasa', chitra: 'rakshasa', vishakha: 'rakshasa',
  jyeshtha: 'rakshasa', mula: 'rakshasa', dhanishta: 'rakshasa', shatabhisha: 'rakshasa',
};
/** Points, groom's gana (row) against bride's gana (column). Mixed cells: pandit to confirm. */
export const GANA_POINTS: Record<Gana, Record<Gana, number>> = {
  deva: { deva: 6, manushya: 6, rakshasa: 1 },
  manushya: { deva: 5, manushya: 6, rakshasa: 0 },
  rakshasa: { deva: 0, manushya: 0, rakshasa: 6 },
};

/** Bhakoot: these sign-distance pairs (counted both ways) score 0 and carry the dosha. */
export const BHAKOOT_DOSHA_PAIRS: Array<[number, number]> = [[2, 12], [5, 9], [6, 8]];

export type Nadi = 'adi' | 'madhya' | 'antya';
export const NADI_OF: Record<Nakshatra, Nadi> = {
  ashwini: 'adi', ardra: 'adi', punarvasu: 'adi', uttaraPhalguni: 'adi', hasta: 'adi', jyeshtha: 'adi', mula: 'adi', shatabhisha: 'adi', purvaBhadrapada: 'adi',
  bharani: 'madhya', mrigashira: 'madhya', pushya: 'madhya', purvaPhalguni: 'madhya', chitra: 'madhya', anuradha: 'madhya',
  purvaAshadha: 'madhya', dhanishta: 'madhya', uttaraBhadrapada: 'madhya',
  krittika: 'antya', rohini: 'antya', ashlesha: 'antya', magha: 'antya', swati: 'antya', vishakha: 'antya',
  uttaraAshadha: 'antya', shravana: 'antya', revati: 'antya',
};

/** Score bands (spec/07 section 4.3). */
export const GUNA_MILAN_BANDS = [
  { min: 28, code: 'excellent', label: 'Excellent' },
  { min: 22, code: 'good', label: 'Good' },
  { min: 18, code: 'average', label: 'Average' },
  { min: 0, code: 'low', label: 'Low' },
] as const;
