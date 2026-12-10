import { LABELS, label, valueLabel } from './biodata.labels';
import { buildSections } from './biodata-sections';
import { signShareToken, verifyShareToken } from './share-token';
import type { BiodataSnapshot, Language } from './biodata.types';

const SNAPSHOT: BiodataSnapshot = {
  profileRef: 'DM123456789', fullName: 'Ishaan Vadodariya', age: 31, heightCm: 173, maritalStatus: 'neverMarried',
  spokenLanguages: ['ગુજરાતી', 'हिन्दी', 'English'], diet: 'vegetarian', religion: 'Hindu', caste: 'Dhobi', subcaste: null, gothra: null,
  manglik: 'no', city: 'Vadodara', state: 'Gujarat', country: 'India', education: 'B.E.', employmentType: 'private', occupation: 'Engineer',
  incomeRange: null, familyStatus: null, aboutMyself: 'મને સંગીત ગમે છે. मुझे पढ़ना पसंद है. I like hiking.', lookingFor: null,
  smoking: null, drinking: null, hobbies: [], interests: [], birthTime: null, birthPlace: null, star: null, raasi: null,
  preferences: { ageMin: 24, ageMax: 29, heightMinCm: null, heightMaxCm: null, maritalStatus: ['neverMarried'], motherTongue: [], religion: [], caste: [], state: ['Gujarat'], city: [], education: [], occupation: [], diet: [] },
  contact: null, verified: true,
};

describe('labels', () => {
  it('Hindi and Gujarati cover every English label (a gap would fall back to English, never blank)', () => {
    for (const language of ['hi', 'gu'] as Language[]) {
      const missing = Object.keys(LABELS.en).filter((key) => !(key in LABELS[language]));
      // `cm` is a unit shown in Latin script in every language.
      expect(missing.filter((key) => key !== 'cm')).toEqual([]);
    }
  });

  it('falls back to English for a missing key instead of returning blank', () => {
    expect(label('hi', 'cm')).toBe('cm');
    expect(label('gu', 'definitely-not-a-key')).toBe('definitely-not-a-key');
  });

  it('translates stored values and leaves unknown values as stored', () => {
    expect(valueLabel('hi', 'neverMarried')).toBe('अविवाहित');
    expect(valueLabel('gu', 'vegetarian')).toBe('શાકાહારી');
    expect(valueLabel('en', 'dontKnow')).toBe('Not known');
    expect(valueLabel('en', 'Something custom')).toBe('Something custom');
  });
});

describe('buildSections', () => {
  it('drops empty fields instead of printing blanks, and never includes contact by default', () => {
    const sections = buildSections(SNAPSHOT, 'en');
    const all = sections.flatMap((s) => s.rows);
    expect(all.find((r) => r.label === 'Sub-caste')).toBeUndefined();
    expect(sections.map((s) => s.title)).not.toContain('Contact');
    expect(all.some((r) => r.value === '' || r.value === 'null')).toBe(false);
    expect(all.find((r) => r.label === 'Marital status')?.value).toBe('Never married');
  });

  it('adds the contact block only when contact is present', () => {
    const sections = buildSections({ ...SNAPSHOT, contact: { mobile: '9876543210', email: 'a@example.com' } }, 'en');
    expect(sections.find((s) => s.title === 'Contact')?.rows.map((r) => r.value)).toEqual(['9876543210', 'a@example.com']);
  });

  it('prints headings in the chosen language', () => {
    expect(buildSections(SNAPSHOT, 'hi')[0].title).toBe('व्यक्तिगत विवरण');
    expect(buildSections(SNAPSHOT, 'gu')[0].title).toBe('વ્યક્તિગત વિગતો');
  });
});

describe('share tokens', () => {
  const secret = 'a-test-secret-of-sufficient-length-123456';
  const options = { template: 'modern', language: 'gu', includeContact: false } as const;
  const now = Date.parse('2026-12-06T00:00:00Z');

  it('round-trips an untouched, unexpired token', () => {
    const token = signShareToken({ userId: 'u1', options, expiresAt: now + 1000 }, secret);
    expect(verifyShareToken(token, secret, now)).toEqual({ userId: 'u1', options, expiresAt: now + 1000 });
  });

  it('rejects expired, tampered, wrongly signed and malformed tokens the same way', () => {
    const token = signShareToken({ userId: 'u1', options, expiresAt: now + 1000 }, secret);
    expect(verifyShareToken(token, secret, now + 1001)).toBeNull();
    expect(verifyShareToken(token, 'another-secret-another-secret-12345', now)).toBeNull();
    const [body, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ u: 'u2', t: 'modern', l: 'gu', c: true, e: now + 1000 })).toString('base64url');
    expect(verifyShareToken(`${forged}.${mac}`, secret, now)).toBeNull();
    for (const bad of ['', 'x', `${body}`, `${body}.${mac}.extra`, `${body}.`]) expect(verifyShareToken(bad, secret, now)).toBeNull();
  });
});
