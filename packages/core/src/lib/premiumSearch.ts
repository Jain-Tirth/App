import { DIET_OPTIONS, MARITAL_STATUS_OPTIONS, optionLabel } from './discovery';

/** What the advanced-search form holds. Everything is text while it is being typed. */
export interface AdvancedForm {
  city: string;
  ageMin: string;
  ageMax: string;
  heightMinCm: string;
  heightMaxCm: string;
  education: string;
  profession: string;
  language: string;
  verifiedOnly: boolean;
  withPhoto: boolean;
}

export const EMPTY_ADVANCED: AdvancedForm = {
  city: '',
  ageMin: '',
  ageMax: '',
  heightMinCm: '',
  heightMaxCm: '',
  education: '',
  profession: '',
  language: '',
  verifiedOnly: false,
  withPhoto: false,
};

const NUMBERS = ['ageMin', 'ageMax', 'heightMinCm', 'heightMaxCm'] as const;
const TEXTS = ['city', 'education', 'profession', 'language'] as const;
const LIMITS: Record<(typeof NUMBERS)[number], [number, number]> = {
  ageMin: [18, 80],
  ageMax: [18, 80],
  heightMinCm: [100, 250],
  heightMaxCm: [100, 250],
};

/** Plain-language problems, shown before anything is sent. Empty means the form can be searched. */
export function validateAdvanced(form: AdvancedForm): string[] {
  const problems: string[] = [];
  const label = { ageMin: 'Age from', ageMax: 'Age to', heightMinCm: 'Height from', heightMaxCm: 'Height to' } as const;
  for (const key of NUMBERS) {
    const raw = form[key].trim();
    if (raw === '') continue;
    const value = Number(raw);
    const [low, high] = LIMITS[key];
    if (!Number.isInteger(value) || value < low || value > high) problems.push(`${label[key]} should be a whole number from ${low} to ${high}.`);
  }
  if (problems.length === 0) {
    if (form.ageMin && form.ageMax && Number(form.ageMin) > Number(form.ageMax)) problems.push('Age from cannot be more than age to.');
    if (form.heightMinCm && form.heightMaxCm && Number(form.heightMinCm) > Number(form.heightMaxCm)) problems.push('Height from cannot be more than height to.');
  }
  return problems;
}

/** The filters object the API takes: only what the member filled in, numbers as numbers. */
export function toFilters(form: AdvancedForm): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const key of TEXTS) if (form[key].trim()) out[key] = form[key].trim();
  for (const key of NUMBERS) if (form[key].trim()) out[key] = Number(form[key]);
  if (form.verifiedOnly) out.verifiedOnly = true;
  if (form.withPhoto) out.withPhoto = true;
  return out;
}

export function toQuery(filters: Record<string, string | number | boolean>, cursor?: string): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) params.set(key, String(value));
  if (cursor) params.set('cursor', cursor);
  return params.toString();
}

/** One line a member recognises: "Vadodara, age 25-30, engineer, with photo". */
export function describeFilters(filters: Record<string, unknown>): string {
  const parts: string[] = [];
  const text = (key: string) => (typeof filters[key] === 'string' ? (filters[key] as string) : null);
  const num = (key: string) => (typeof filters[key] === 'number' ? (filters[key] as number) : null);
  for (const key of ['city', 'state', 'community', 'religion'] as const) {
    const value = text(key);
    if (value) parts.push(value);
  }
  const status = text('maritalStatus');
  if (status) parts.push(optionLabel(MARITAL_STATUS_OPTIONS, status));
  const diet = text('diet');
  if (diet) parts.push(optionLabel(DIET_OPTIONS, diet));
  const range = (low: number | null, high: number | null, prefix: string, suffix = '') =>
    low !== null && high !== null ? `${prefix} ${low}-${high}${suffix}` : low !== null ? `${prefix} ${low}+${suffix}` : high !== null ? `${prefix} up to ${high}${suffix}` : null;
  const age = range(num('ageMin'), num('ageMax'), 'age');
  if (age) parts.push(age);
  const height = range(num('heightMinCm'), num('heightMaxCm'), 'height', ' cm');
  if (height) parts.push(height);
  for (const key of ['education', 'profession', 'language'] as const) {
    const value = text(key);
    if (value) parts.push(value);
  }
  if (filters.verifiedOnly === true) parts.push('verified only');
  if (filters.withPhoto === true) parts.push('with photo');
  return parts.join(', ');
}

/** "3 hours ago", "yesterday", "12 Nov": a view time a member can read at a glance. */
export function viewedAgo(iso: string, now: Date = new Date()): string {
  const minutes = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
