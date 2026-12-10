import { describe, expect, it, vi } from 'vitest';

vi.mock('../config/env', () => ({ env: { apiBaseUrl: 'http://api.test/api/v1' } }));

import { sameOptions, shareUrl } from './biodata';

describe('biodata helpers', () => {
  it('builds the public link from the API address', () => {
    expect(shareUrl('abc.def')).toBe('http://api.test/api/v1/biodata/shared/abc.def');
  });

  it('compares all three choices', () => {
    const base = { template: 'classic', language: 'en', includeContact: false } as const;
    expect(sameOptions(base, { ...base })).toBe(true);
    expect(sameOptions(base, { ...base, language: 'gu' })).toBe(false);
    expect(sameOptions(base, { ...base, includeContact: true })).toBe(false);
    expect(sameOptions(base, { ...base, template: 'modern' })).toBe(false);
  });
});
