import { env } from '../config/env';
import type { BiodataOptions } from '../types';

export const TEMPLATE_CHOICES: { value: BiodataOptions['template']; label: string; note: string }[] = [
  { value: 'classic', label: 'Classic', note: 'Free for everyone' },
  { value: 'modern', label: 'Modern', note: 'Prime plan' },
  { value: 'minimal', label: 'Minimal', note: 'Prime plan' },
];

export const LANGUAGE_CHOICES: { value: BiodataOptions['language']; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'हिन्दी' },
  { value: 'gu', label: 'ગુજરાતી' },
];

/** The public address a family member opens; the token is the credential, so it is never logged or put in analytics. */
export function shareUrl(token: string): string {
  return `${env.apiBaseUrl}/biodata/shared/${token}`;
}

export function sameOptions(a: BiodataOptions, b: BiodataOptions): boolean {
  return a.template === b.template && a.language === b.language && a.includeContact === b.includeContact;
}
