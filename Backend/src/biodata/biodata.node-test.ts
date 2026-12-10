import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fontSet, splitRuns } from './biodata-fonts';
import { LABELS, label, valueLabel } from './biodata.labels';
import { renderBiodata } from './biodata.renderer';
import { LANGUAGES, TEMPLATES, type BiodataSnapshot } from './biodata.types';

const SNAPSHOT: BiodataSnapshot = {
  profileRef: 'DM123456789', fullName: 'Ishaan Vadodariya', age: 31, heightCm: 173, maritalStatus: 'neverMarried',
  spokenLanguages: ['ગુજરાતી', 'हिन्दी', 'English'], diet: 'vegetarian', religion: 'Hindu', caste: 'Dhobi', subcaste: null, gothra: null,
  manglik: 'no', city: 'Vadodara', state: 'Gujarat', country: 'India', education: 'B.E.', employmentType: 'private', occupation: 'Engineer',
  incomeRange: null, familyStatus: null, aboutMyself: 'મને સંગીત ગમે છે. मुझे पढ़ना पसंद है. I like hiking.', lookingFor: null,
  smoking: null, drinking: null, hobbies: [], interests: [], birthTime: null, birthPlace: null, star: null, raasi: null,
  preferences: { ageMin: 24, ageMax: 29, heightMinCm: null, heightMaxCm: null, maritalStatus: ['neverMarried'], motherTongue: [], religion: [], caste: [], state: ['Gujarat'], city: [], education: [], occupation: [], diet: [] },
  contact: null, verified: true,
};

describe('fonts: no glyph is missing from any label or value', () => {
  for (const language of LANGUAGES) {
    it(`every label and value in ${language} is drawable by the bundled fonts`, () => {
      const fonts = fontSet(language);
      const values = ['neverMarried', 'widower', 'awaitingDivorce', 'divorced', 'vegetarian', 'nonVegetarian', 'eggetarian', 'private', 'business', 'defence', 'governmentPsu', 'notWorking', 'selfEmployed', 'yes', 'no', 'dontKnow'];
      const texts = [...Object.keys(LABELS.en).map((key) => label(language, key)), ...values.map((v) => valueLabel(language, v))];
      for (const text of texts) assert.equal(splitRuns(text, fonts).substituted, 0, `missing glyph in "${text}"`);
    });
  }

  it('user content in any of the three scripts is drawn; an unsupported character is replaced and counted', () => {
    const fonts = fontSet('en');
    assert.equal(splitRuns('Ishaan ગુજરાતી हिन्दी', fonts).substituted, 0);
    assert.equal(splitRuns('smile \u{1F600}', fonts).substituted, 1);
    assert.equal(splitRuns('a\u0000b', fonts).runs.map((r) => r.text).join(''), 'ab');
  });
});

describe('renderBiodata', () => {
  const at = new Date('2026-12-06T10:00:00Z');
  // PDFKit writes document-info strings as plain bytes when they are ASCII and as UTF-16BE otherwise.
  const inInfo = (pdf: Buffer, text: string) => pdf.includes(Buffer.from(text, 'latin1')) || pdf.includes(Buffer.from(text, 'utf16le').swap16());

  for (const template of TEMPLATES) {
    for (const language of LANGUAGES) {
      it(`${template} / ${language} renders a PDF stamped with the profile id`, async () => {
        const result = await renderBiodata(SNAPSHOT, { template, language, includeContact: false }, at);
        assert.equal(result.pdf.subarray(0, 5).toString(), '%PDF-');
        assert.ok(result.pages >= 1);
        assert.ok(inInfo(result.pdf, 'DM123456789'), 'profile id is in the PDF info');
        assert.equal(result.substituted, 0);
      });
    }
  }

  it('gives the same content for the same input (preview equals download)', async () => {
    const a = await renderBiodata(SNAPSHOT, { template: 'classic', language: 'en', includeContact: false }, at);
    const b = await renderBiodata(SNAPSHOT, { template: 'classic', language: 'en', includeContact: false }, at);
    assert.equal(a.pages, b.pages);
    assert.ok(Math.abs(a.pdf.length - b.pdf.length) < 200);
  });

  it('keeps a long profile within a few pages', async () => {
    const long = { ...SNAPSHOT, aboutMyself: 'Long text. '.repeat(400), hobbies: Array.from({ length: 60 }, (_, i) => `Hobby ${i}`) };
    const result = await renderBiodata(long, { template: 'minimal', language: 'en', includeContact: true }, at);
    assert.ok(result.pages > 1 && result.pages < 8, `pages ${result.pages}`);
  });

  it('draws the contact block only when contact is included', async () => {
    const withContact = { ...SNAPSHOT, contact: { mobile: '9876543210', email: 'a@example.com' } };
    const asked = await renderBiodata(withContact, { template: 'classic', language: 'en', includeContact: true }, at);
    const notAsked = await renderBiodata({ ...SNAPSHOT, contact: null }, { template: 'classic', language: 'en', includeContact: false }, at);
    assert.ok(asked.pdf.length > notAsked.pdf.length);
  });

  it('renders a typical profile far inside the 5 second budget', async () => {
    const started = Date.now();
    for (let i = 0; i < 10; i++) await renderBiodata(SNAPSHOT, { template: 'modern', language: 'hi', includeContact: false }, at);
    assert.ok((Date.now() - started) / 10 < 1000, 'average render time');
  });
});
