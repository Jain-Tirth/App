import { label, valueLabel } from './biodata.labels';
import type { BiodataSnapshot, Language } from './biodata.types';

function listText(values: string[]): string | null {
  const clean = values.map((v) => v.trim()).filter((v) => v !== '');
  return clean.length > 0 ? clean.join(', ') : null;
}

function range(language: Language, min: number | null, max: number | null, unit: string): string | null {
  if (min === null && max === null) return null;
  if (min !== null && max !== null) return `${min} ${label(language, 'to')} ${max} ${unit}`.trim();
  return `${min ?? max} ${unit}`.trim();
}

export interface Section {
  title: string;
  rows: Array<{ label: string; value: string }>;
}

/** The sections and rows to print: empty fields are dropped, never printed blank. */
export function buildSections(data: BiodataSnapshot, language: Language): Section[] {
  const L = (key: string) => label(language, key);
  const V = (value: string | null) => (value === null || value === '' ? null : valueLabel(language, value));
  const place = listText([data.city ?? '', data.state ?? '', data.country ?? '']);
  const rows = (entries: Array<[string, string | null]>) =>
    entries.filter((e): e is [string, string] => e[1] !== null && e[1] !== '').map(([k, v]) => ({ label: L(k), value: v }));

  const prefs = data.preferences;
  const prefPlace = listText([...prefs.city, ...prefs.state]);
  const sections: Section[] = [
    {
      title: L('personal'),
      rows: rows([
        ['age', data.age !== null ? `${data.age} ${L('years')}` : null],
        ['height', data.heightCm !== null ? `${data.heightCm} ${label(language, 'cm')}` : null],
        ['maritalStatus', V(data.maritalStatus)],
        ['languages', listText(data.spokenLanguages)],
        ['diet', V(data.diet)],
        ['religion', data.religion],
        ['community', data.caste],
        ['subcaste', data.subcaste],
        ['gothra', data.gothra],
        ['manglik', V(data.manglik)],
        ['location', place],
      ]),
    },
    {
      title: L('career'),
      rows: rows([
        ['education', data.education],
        ['employment', V(data.employmentType)],
        ['occupation', data.occupation],
        ['income', data.incomeRange],
      ]),
    },
    { title: L('family'), rows: rows([['familyStatus', data.familyStatus]]) },
    {
      title: L('lifestyle'),
      rows: rows([
        ['smoking', data.smoking],
        ['drinking', data.drinking],
        ['hobbies', listText(data.hobbies)],
        ['interests', listText(data.interests)],
      ]),
    },
    {
      title: L('horoscope'),
      rows: rows([
        ['birthTime', data.birthTime],
        ['birthPlace', data.birthPlace],
        ['star', data.star],
        ['raasi', data.raasi],
      ]),
    },
    {
      title: L('preferences'),
      rows: rows([
        ['prefAge', range(language, prefs.ageMin, prefs.ageMax, L('years'))],
        ['prefHeight', range(language, prefs.heightMinCm, prefs.heightMaxCm, label(language, 'cm'))],
        ['prefMarital', listText(prefs.maritalStatus.map((m) => valueLabel(language, m)))],
        ['prefTongue', listText(prefs.motherTongue)],
        ['prefReligion', listText(prefs.religion)],
        ['prefCaste', listText(prefs.caste)],
        ['prefLocation', prefPlace],
        ['prefEducation', listText(prefs.education)],
        ['prefOccupation', listText(prefs.occupation)],
        ['prefDiet', listText(prefs.diet.map((d) => valueLabel(language, d)))],
      ]),
    },
  ];
  if (data.contact) {
    sections.push({
      title: L('contact'),
      rows: rows([
        ['mobile', data.contact.mobile],
        ['email', data.contact.email],
      ]),
    });
  }
  return sections.filter((section) => section.rows.length > 0);
}
