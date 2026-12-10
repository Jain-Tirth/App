import { NAKSHATRAS, RASHIS, starFitsSign, type Nakshatra, type Rashi } from './horoscope.codes';
import {
  BHAKOOT_DOSHA_PAIRS,
  GANA_OF,
  GANA_POINTS,
  GRAHA_MAITRI_POINTS,
  GUNA_MILAN_BANDS,
  GUNA_MILAN_ENGINE_VERSION,
  LORD_OF,
  NADI_OF,
  PLANET_RELATIONS,
  TARA_BAD_REMAINDERS,
  VARNA_OF,
  VARNA_RANK,
  VASHYA_OF,
  VASHYA_POINTS,
  YONI_MIDDLE_POINTS,
  YONI_OF,
  YONI_SAME_ANIMAL,
  YONI_SWORN_ENEMIES,
  type VashyaGroup,
} from './guna-milan.tables';

export interface MatchChart {
  rashi: Rashi;
  nakshatra: Nakshatra;
  /** 1-4 when known; needed to place the Moon in the first or second half of Dhanu and Makara. */
  pada: number | null;
  birthTimeAccuracy: 'exact' | 'approximate' | 'unknown' | null;
  manglik: 'yes' | 'no' | 'dontKnow' | null;
}

export type KootaCode = 'varna' | 'vashya' | 'tara' | 'yoni' | 'grahaMaitri' | 'gana' | 'bhakoot' | 'nadi';

export interface KootaResult {
  code: KootaCode;
  name: string;
  /** null while the table for this pair is not complete. */
  points: number | null;
  max: number;
  verdict: 'good' | 'average' | 'poor' | 'pending';
  explanation: string;
}

export interface GunaMilanResult {
  /** null while any koota is pending. */
  total: number | null;
  max: 36;
  band: { code: string; label: string } | null;
  kootas: KootaResult[];
  doshas: {
    manglik: { bride: string; groom: string; compatible: boolean };
    nadi: { dosha: boolean; note?: string };
    bhakoot: { dosha: boolean; note?: string };
  };
  confidence: 'high' | 'medium' | 'low';
  notes: string[];
  engineVersion: string;
}

const SIGN_ARC = 1800;
const STAR_ARC = 800;
const PADA_ARC = 200;

function verdictOf(points: number, max: number): KootaResult['verdict'] {
  const share = points / max;
  return share >= 0.75 ? 'good' : share >= 0.4 ? 'average' : 'poor';
}

function koota(code: KootaCode, name: string, points: number | null, max: number, explanation: string): KootaResult {
  return { code, name, points, max, verdict: points === null ? 'pending' : verdictOf(points, max), explanation };
}

/**
 * The Vashya group(s) the Moon can be in. Dhanu and Makara change group at 15 degrees; the star (and pada,
 * when given) narrows where the Moon is. Two groups come back when the data cannot decide.
 */
export function vashyaGroups(chart: Pick<MatchChart, 'rashi' | 'nakshatra' | 'pada'>): VashyaGroup[] {
  const entry = VASHYA_OF[chart.rashi];
  if (typeof entry === 'string') return [entry];
  const signStart = RASHIS.indexOf(chart.rashi) * SIGN_ARC;
  const starStart = NAKSHATRAS.indexOf(chart.nakshatra) * STAR_ARC;
  const [from, to] = chart.pada ? [starStart + (chart.pada - 1) * PADA_ARC, starStart + chart.pada * PADA_ARC] : [starStart, starStart + STAR_ARC];
  // The part of that arc inside the sign, measured from the start of the sign.
  const lo = Math.max(from, signStart) - signStart;
  const hi = Math.min(to, signStart + SIGN_ARC) - signStart;
  const half = SIGN_ARC / 2;
  if (hi <= half) return [entry.firstHalf];
  if (lo >= half) return [entry.secondHalf];
  return [entry.firstHalf, entry.secondHalf];
}

function yoniPoints(a: string, b: string): number | null {
  if (a === b) return YONI_SAME_ANIMAL;
  if (YONI_SWORN_ENEMIES.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) return 0;
  return YONI_MIDDLE_POINTS[[a, b].sort().join('|')] ?? null;
}

/** Count from one position to another, inclusive of both ends (1..n). */
const countFrom = (from: number, to: number, n: number) => ((to - from + n) % n) + 1;

/**
 * Ashtakoot Guna Milan for a bride and a groom. Order matters for Varna, Vashya and Gana, so callers pass
 * the woman as bride and the man as groom; the same pair therefore gets the same score whoever asks.
 */
export function computeGunaMilan(bride: MatchChart, groom: MatchChart): GunaMilanResult {
  for (const chart of [bride, groom]) {
    if (!starFitsSign(chart.nakshatra, chart.rashi)) throw new Error('nakshatra does not lie in rashi');
    if (chart.pada !== null && !(Number.isInteger(chart.pada) && chart.pada >= 1 && chart.pada <= 4)) throw new Error('pada must be 1-4');
  }
  const notes: string[] = [];
  let ambiguous = false;

  // 1 Varna
  const bv = VARNA_OF[bride.rashi];
  const gv = VARNA_OF[groom.rashi];
  const varna = VARNA_RANK[gv] >= VARNA_RANK[bv] ? 1 : 0;

  // 2 Vashya: when a half-sign is uncertain, the lower score is used and confidence drops.
  const vashyaOptions = vashyaGroups(groom).flatMap((g) => vashyaGroups(bride).map((b) => VASHYA_POINTS[g][b]));
  const vashya = Math.min(...vashyaOptions);
  if (vashyaOptions.length > 1) {
    ambiguous = true;
    notes.push('Vashya: the Moon is near the middle of Dhanu or Makara; adding the pada would make this exact. The lower possible score is used.');
  }

  // 3 Tara
  const bi = NAKSHATRAS.indexOf(bride.nakshatra);
  const gi = NAKSHATRAS.indexOf(groom.nakshatra);
  const good = (n: number) => !TARA_BAD_REMAINDERS.includes(n % 9);
  const taraGood = [good(countFrom(bi, gi, 27)), good(countFrom(gi, bi, 27))].filter(Boolean).length;
  const tara = taraGood === 2 ? 3 : taraGood === 1 ? 1.5 : 0;

  // 4 Yoni
  const by = YONI_OF[bride.nakshatra];
  const gy = YONI_OF[groom.nakshatra];
  const yoni = yoniPoints(by, gy);
  if (yoni === null) notes.push(`Yoni: the ${by}-${gy} value is waiting for the pandit's table, so no total is shown yet.`);

  // 5 Graha Maitri
  const bl = LORD_OF[bride.rashi];
  const gl = LORD_OF[groom.rashi];
  const grahaMaitri =
    bl === gl ? 5 : GRAHA_MAITRI_POINTS[[PLANET_RELATIONS[bl][gl] as string, PLANET_RELATIONS[gl][bl] as string].sort().join('|')];

  // 6 Gana
  const bg = GANA_OF[bride.nakshatra];
  const gg = GANA_OF[groom.nakshatra];
  const gana = GANA_POINTS[gg][bg];

  // 7 Bhakoot
  const br = RASHIS.indexOf(bride.rashi);
  const gr = RASHIS.indexOf(groom.rashi);
  const d1 = countFrom(br, gr, 12);
  const d2 = countFrom(gr, br, 12);
  const bhakootDosha = BHAKOOT_DOSHA_PAIRS.some(([x, y]) => (d1 === x && d2 === y) || (d1 === y && d2 === x));
  const bhakoot = bhakootDosha ? 0 : 7;
  const friendlyLords = bl === gl || (PLANET_RELATIONS[bl][gl] === 'friend' && PLANET_RELATIONS[gl][bl] === 'friend');
  const bhakootNote = bhakootDosha && friendlyLords
    ? 'The Moon-sign lords are the same or friends; some traditions treat this as cancelling the Bhakoot dosha. Ask your family pandit.'
    : undefined;

  // 8 Nadi
  const nadiDosha = NADI_OF[bride.nakshatra] === NADI_OF[groom.nakshatra];
  const nadi = nadiDosha ? 0 : 8;

  const kootas: KootaResult[] = [
    koota('varna', 'Varna', varna, 1, `Varna of the Moon signs: bride ${bv}, groom ${gv}.`),
    koota('vashya', 'Vashya', vashya, 2, 'Mutual attraction by Moon-sign group.'),
    koota('tara', 'Tara', tara, 3, 'Birth-star counting in both directions.'),
    koota('yoni', 'Yoni', yoni, 4, `Nakshatra animals: bride ${by}, groom ${gy}.`),
    koota('grahaMaitri', 'Graha Maitri', grahaMaitri, 5, `Friendship of the Moon-sign lords: ${bl} and ${gl}.`),
    koota('gana', 'Gana', gana, 6, `Temperament: bride ${bg}, groom ${gg}.`),
    koota('bhakoot', 'Bhakoot', bhakoot, 7, `Moon signs are ${d1} and ${d2} places apart.`),
    koota('nadi', 'Nadi', nadi, 8, nadiDosha ? 'Both birth stars are in the same Nadi.' : 'The birth stars are in different Nadis.'),
  ];
  const pending = kootas.some((k) => k.points === null);
  const total = pending ? null : kootas.reduce((sum, k) => sum + (k.points as number), 0);

  const accuracies = [bride.birthTimeAccuracy, groom.birthTimeAccuracy];
  const confidence =
    ambiguous || accuracies.some((a) => a === 'unknown' || a === null) ? 'low' : accuracies.includes('approximate') ? 'medium' : 'high';
  if (accuracies.some((a) => a === 'unknown' || a === null)) notes.push('A birth time is missing or not known, so confidence is low.');

  const manglikCompatible = !((bride.manglik === 'yes' && groom.manglik === 'no') || (bride.manglik === 'no' && groom.manglik === 'yes'));

  return {
    total,
    max: 36,
    band: total === null ? null : (GUNA_MILAN_BANDS.find((b) => total >= b.min) ?? null),
    kootas,
    doshas: {
      manglik: { bride: bride.manglik ?? 'dontKnow', groom: groom.manglik ?? 'dontKnow', compatible: manglikCompatible },
      nadi: { dosha: nadiDosha, ...(nadiDosha ? { note: 'Same Nadi. Many families consult a pandit about remedies.' } : {}) },
      bhakoot: { dosha: bhakootDosha, ...(bhakootNote ? { note: bhakootNote } : {}) },
    },
    confidence,
    notes,
    engineVersion: GUNA_MILAN_ENGINE_VERSION,
  };
}
