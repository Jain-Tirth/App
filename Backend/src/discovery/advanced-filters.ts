/**
 * Prime search filters (`discovery.advancedFilters`). Like the basic filters, each one is a fixed SQL
 * fragment and the client's value is always a bound parameter; text matches use `position()`, never
 * LIKE, so a `%` or `_` typed by a member is just a character.
 */
export interface AdvancedFilters {
  ageMin?: number;
  ageMax?: number;
  heightMinCm?: number;
  heightMaxCm?: number;
  education?: string;
  profession?: string;
  language?: string;
  verifiedOnly?: boolean;
  withPhoto?: boolean;
}

export const ADVANCED_FILTER_NAMES = [
  'ageMin',
  'ageMax',
  'heightMinCm',
  'heightMaxCm',
  'education',
  'profession',
  'language',
  'verifiedOnly',
  'withPhoto',
] as const satisfies readonly (keyof AdvancedFilters)[];

const TODAY_UTC = `(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date`;

/** Pushes the value and returns its placeholder, so every filter reads the same way. */
type Bind = (value: unknown) => string;

export function advancedConditions(filters: AdvancedFilters, bind: Bind): string[] {
  const out: string[] = [];
  if (filters.ageMin !== undefined) out.push(`pp."dateOfBirth" <= (${TODAY_UTC} - ${bind(filters.ageMin)}::int * INTERVAL '1 year')`);
  if (filters.ageMax !== undefined) out.push(`pp."dateOfBirth" > (${TODAY_UTC} - (${bind(filters.ageMax)}::int + 1) * INTERVAL '1 year')`);
  if (filters.heightMinCm !== undefined) out.push(`pp."heightCm" >= ${bind(filters.heightMinCm)}::int`);
  if (filters.heightMaxCm !== undefined) out.push(`pp."heightCm" <= ${bind(filters.heightMaxCm)}::int`);
  if (filters.education !== undefined) out.push(`position(lower(${bind(filters.education)}::text) in lower(COALESCE(pw."education", ''))) > 0`);
  if (filters.profession !== undefined) out.push(`position(lower(${bind(filters.profession)}::text) in lower(COALESCE(pw."occupation", ''))) > 0`);
  if (filters.language !== undefined) {
    out.push(`EXISTS (SELECT 1 FROM unnest(COALESCE(pp."spokenLanguages", ARRAY[]::TEXT[])) l WHERE lower(l) = lower(${bind(filters.language)}::text))`);
  }
  if (filters.verifiedOnly === true) out.push(`p."idVerified" = true`);
  if (filters.withPhoto === true) out.push(`photo."id" IS NOT NULL`);
  return out;
}
