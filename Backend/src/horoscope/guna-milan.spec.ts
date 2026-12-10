import { NAKSHATRAS, signsForStar, type Nakshatra, type Rashi } from './horoscope.codes';
import { computeGunaMilan, vashyaGroups, type MatchChart } from './guna-milan';
import { GUNA_MILAN_ENGINE_VERSION } from './guna-milan.tables';

const chart = (nakshatra: Nakshatra, rashi: Rashi, extra: Partial<MatchChart> = {}): MatchChart => ({
  nakshatra,
  rashi,
  pada: null,
  birthTimeAccuracy: 'exact',
  manglik: 'no',
  ...extra,
});
const points = (r: ReturnType<typeof computeGunaMilan>) => Object.fromEntries(r.kootas.map((k) => [k.code, k.points]));

describe('computeGunaMilan (worked by hand from the supplied tables)', () => {
  it('Hasta/Kanya bride with Swati/Tula groom: 26.5, Good, Bhakoot dosha with a friendly-lords note', () => {
    const r = computeGunaMilan(chart('hasta', 'kanya'), chart('swati', 'tula'));
    expect(points(r)).toEqual({ varna: 0, vashya: 2, tara: 1.5, yoni: 4, grahaMaitri: 5, gana: 6, bhakoot: 0, nadi: 8 });
    expect(r.total).toBe(26.5);
    expect(r.band?.code).toBe('good');
    expect(r.doshas.bhakoot.dosha).toBe(true);
    expect(r.doshas.bhakoot.note).toMatch(/pandit/);
    expect(r.doshas.nadi.dosha).toBe(false);
    expect(r.confidence).toBe('high');
    expect(r.engineVersion).toBe(GUNA_MILAN_ENGINE_VERSION);
  });

  it('a sworn-enemy Yoni pair scores 0 (Cow and Tiger): 16.5, Low', () => {
    const r = computeGunaMilan(chart('uttaraPhalguni', 'kanya'), chart('chitra', 'tula'));
    expect(points(r)).toEqual({ varna: 0, vashya: 2, tara: 1.5, yoni: 0, grahaMaitri: 5, gana: 0, bhakoot: 0, nadi: 8 });
    expect(r.total).toBe(16.5);
    expect(r.band?.code).toBe('low');
  });

  it('the same star for both: 28 with Nadi dosha', () => {
    const r = computeGunaMilan(chart('ashwini', 'mesha'), chart('ashwini', 'mesha'));
    expect(points(r)).toEqual({ varna: 1, vashya: 2, tara: 3, yoni: 4, grahaMaitri: 5, gana: 6, bhakoot: 7, nadi: 0 });
    expect(r.total).toBe(28);
    expect(r.band?.code).toBe('excellent');
    expect(r.doshas.nadi.dosha).toBe(true);
  });

  it('a Yoni cell the pandit has not filled yet gives no total and says why', () => {
    const r = computeGunaMilan(chart('rohini', 'vrishabha'), chart('hasta', 'kanya'));
    expect(r.kootas.find((k) => k.code === 'yoni')).toMatchObject({ points: null, verdict: 'pending' });
    expect(r.total).toBeNull();
    expect(r.band).toBeNull();
    expect(r.notes.join(' ')).toMatch(/pandit/);
  });

  it('manglik: yes with no is flagged; dont-know is neutral', () => {
    expect(computeGunaMilan(chart('ashwini', 'mesha', { manglik: 'yes' }), chart('ashwini', 'mesha')).doshas.manglik.compatible).toBe(false);
    expect(computeGunaMilan(chart('ashwini', 'mesha', { manglik: 'yes' }), chart('ashwini', 'mesha', { manglik: 'yes' })).doshas.manglik.compatible).toBe(true);
    expect(computeGunaMilan(chart('ashwini', 'mesha', { manglik: 'dontKnow' }), chart('ashwini', 'mesha')).doshas.manglik.compatible).toBe(true);
  });

  it('confidence: approximate time is medium, unknown or missing time is low', () => {
    expect(computeGunaMilan(chart('ashwini', 'mesha', { birthTimeAccuracy: 'approximate' }), chart('ashwini', 'mesha')).confidence).toBe('medium');
    expect(computeGunaMilan(chart('ashwini', 'mesha', { birthTimeAccuracy: 'unknown' }), chart('ashwini', 'mesha')).confidence).toBe('low');
    expect(computeGunaMilan(chart('ashwini', 'mesha'), chart('ashwini', 'mesha', { birthTimeAccuracy: null })).confidence).toBe('low');
  });

  it('refuses a star outside its sign or a bad pada', () => {
    expect(() => computeGunaMilan(chart('ashwini', 'meena'), chart('ashwini', 'mesha'))).toThrow();
    expect(() => computeGunaMilan(chart('ashwini', 'mesha', { pada: 5 }), chart('ashwini', 'mesha'))).toThrow();
  });
});

describe('vashyaGroups (Dhanu and Makara change group at 15 degrees)', () => {
  it('places the Moon by star and pada', () => {
    expect(vashyaGroups({ rashi: 'dhanu', nakshatra: 'mula', pada: null })).toEqual(['manav']);
    expect(vashyaGroups({ rashi: 'dhanu', nakshatra: 'purvaAshadha', pada: 2 })).toEqual(['chatushpada']);
    expect(vashyaGroups({ rashi: 'dhanu', nakshatra: 'purvaAshadha', pada: 1 })).toEqual(['manav', 'chatushpada']);
    expect(vashyaGroups({ rashi: 'dhanu', nakshatra: 'purvaAshadha', pada: null })).toEqual(['manav', 'chatushpada']);
    expect(vashyaGroups({ rashi: 'makara', nakshatra: 'uttaraAshadha', pada: 2 })).toEqual(['chatushpada']);
    expect(vashyaGroups({ rashi: 'makara', nakshatra: 'shravana', pada: 1 })).toEqual(['chatushpada']);
    expect(vashyaGroups({ rashi: 'makara', nakshatra: 'shravana', pada: 3 })).toEqual(['jalchar']);
    expect(vashyaGroups({ rashi: 'makara', nakshatra: 'dhanishta', pada: null })).toEqual(['jalchar']);
  });

  it('an undecidable half lowers confidence and uses the lower score', () => {
    const r = computeGunaMilan(chart('purvaAshadha', 'dhanu'), chart('ashwini', 'mesha'));
    expect(r.confidence).toBe('low');
    expect(r.kootas.find((k) => k.code === 'vashya')?.points).toBe(1);
  });
});

describe('every possible pair', () => {
  const charts = NAKSHATRAS.flatMap((n) => signsForStar(n).map((r) => chart(n, r)));

  it('stays within each koota maximum, the maxima add to 36, and a total exists exactly when no koota is pending', () => {
    for (const bride of charts) {
      for (const groom of charts) {
        const r = computeGunaMilan(bride, groom);
        expect(r.kootas.reduce((s, k) => s + k.max, 0)).toBe(36);
        for (const k of r.kootas) if (k.points !== null) expect(k.points >= 0 && k.points <= k.max).toBe(true);
        expect(r.total === null).toBe(r.kootas.some((k) => k.points === null));
        if (r.total !== null) expect(r.total).toBeLessThanOrEqual(36);
      }
    }
  });

  it('every non-varna, non-vashya, non-gana koota is symmetric between bride and groom', () => {
    for (const a of charts.slice(0, 20)) {
      for (const b of charts) {
        const ab = points(computeGunaMilan(a, b));
        const ba = points(computeGunaMilan(b, a));
        for (const code of ['tara', 'yoni', 'grahaMaitri', 'bhakoot', 'nadi']) expect(ab[code]).toBe(ba[code]);
      }
    }
  });
});
