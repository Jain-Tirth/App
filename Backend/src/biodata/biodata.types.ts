export const TEMPLATES = ['classic', 'modern', 'minimal'] as const;
export type Template = (typeof TEMPLATES)[number];
export const LANGUAGES = ['en', 'hi', 'gu'] as const;
export type Language = (typeof LANGUAGES)[number];

/** Templates any member may use; the others need the `biodata.templates` entitlement. */
export const FREE_TEMPLATE: Template = 'classic';

export interface BiodataOptions {
  template: Template;
  language: Language;
  includeContact: boolean;
}

/** Everything a biodata shows, loaded once from the database. Empty values are null or empty arrays. */
export interface BiodataSnapshot {
  profileRef: string;
  fullName: string;
  age: number | null;
  heightCm: number | null;
  maritalStatus: string | null;
  spokenLanguages: string[];
  diet: string | null;
  religion: string | null;
  caste: string | null;
  subcaste: string | null;
  gothra: string | null;
  manglik: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  education: string | null;
  employmentType: string | null;
  occupation: string | null;
  incomeRange: string | null;
  familyStatus: string | null;
  aboutMyself: string | null;
  lookingFor: string | null;
  smoking: string | null;
  drinking: string | null;
  hobbies: string[];
  interests: string[];
  birthTime: string | null;
  birthPlace: string | null;
  star: string | null;
  raasi: string | null;
  preferences: {
    ageMin: number | null;
    ageMax: number | null;
    heightMinCm: number | null;
    heightMaxCm: number | null;
    maritalStatus: string[];
    motherTongue: string[];
    religion: string[];
    caste: string[];
    state: string[];
    city: string[];
    education: string[];
    occupation: string[];
    diet: string[];
  };
  /** Only present when the member chose to include contact details. */
  contact: { mobile: string | null; email: string | null } | null;
  verified: boolean;
}
