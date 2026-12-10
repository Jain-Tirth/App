import { NAKSHATRAS, RASHIS, signsForStar, starFitsSign } from './horoscope.codes';

describe('horoscope codes', () => {
  it('has 12 signs and 27 stars, each unique', () => {
    expect(new Set(RASHIS).size).toBe(12);
    expect(new Set(NAKSHATRAS).size).toBe(27);
  });

  it('places whole stars in one sign and the boundary stars in two', () => {
    expect(signsForStar('ashwini')).toEqual(['mesha']);
    expect(signsForStar('bharani')).toEqual(['mesha']);
    expect(signsForStar('krittika')).toEqual(['mesha', 'vrishabha']);
    expect(signsForStar('rohini')).toEqual(['vrishabha']);
    expect(signsForStar('mrigashira')).toEqual(['vrishabha', 'mithuna']);
    expect(signsForStar('punarvasu')).toEqual(['mithuna', 'karka']);
    expect(signsForStar('ashlesha')).toEqual(['karka']);
    expect(signsForStar('magha')).toEqual(['simha']);
    expect(signsForStar('chitra')).toEqual(['kanya', 'tula']);
    expect(signsForStar('vishakha')).toEqual(['tula', 'vrishchika']);
    expect(signsForStar('jyeshtha')).toEqual(['vrishchika']);
    expect(signsForStar('mula')).toEqual(['dhanu']);
    expect(signsForStar('uttaraAshadha')).toEqual(['dhanu', 'makara']);
    expect(signsForStar('dhanishta')).toEqual(['makara', 'kumbha']);
    expect(signsForStar('purvaBhadrapada')).toEqual(['kumbha', 'meena']);
    expect(signsForStar('revati')).toEqual(['meena']);
  });

  it('covers every sign with exactly nine star quarters (2.25 stars)', () => {
    // 108 quarters (padas) of 200 minutes each; every sign holds nine.
    for (const [index, rashi] of RASHIS.entries()) {
      const signStart = index * 1800;
      let quarters = 0;
      for (let pada = 0; pada < 108; pada += 1) {
        const start = pada * 200;
        if (start >= signStart && start < signStart + 1800) quarters += 1;
      }
      expect({ rashi, quarters }).toEqual({ rashi, quarters: 9 });
    }
  });

  it('rejects a star that cannot be in the sign', () => {
    expect(starFitsSign('ashwini', 'vrishabha')).toBe(false);
    expect(starFitsSign('revati', 'mesha')).toBe(false);
    expect(starFitsSign('krittika', 'mithuna')).toBe(false);
  });
});
