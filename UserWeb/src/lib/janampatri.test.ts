import { describe, expect, it, vi } from 'vitest';
import { JANAMPATRI_MAX_BYTES, janampatriFileProblem, janampatriKindLabel, uploadJanampatri } from './janampatri';
import type { Horoscope } from '../types';

describe('janampatriFileProblem', () => {
  it('accepts PDF, JPEG and PNG up to 10 MB', () => {
    for (const type of ['application/pdf', 'image/jpeg', 'image/png']) {
      expect(janampatriFileProblem({ type, size: 1 })).toBeNull();
      expect(janampatriFileProblem({ type, size: JANAMPATRI_MAX_BYTES })).toBeNull();
    }
  });

  it('explains other types, empty files and files over 10 MB in plain words', () => {
    expect(janampatriFileProblem({ type: 'image/webp', size: 10 })).toMatch(/PDF, JPEG or PNG/);
    expect(janampatriFileProblem({ type: '', size: 10 })).toMatch(/PDF, JPEG or PNG/);
    expect(janampatriFileProblem({ type: 'application/pdf', size: 0 })).toMatch(/empty/);
    expect(
      janampatriFileProblem({
        type: 'application/pdf',
        size: JANAMPATRI_MAX_BYTES + 1,
      }),
    ).toMatch(/under 10 MB/);
  });
});

describe('uploadJanampatri', () => {
  it('requests a ticket, puts the file with the ticket headers, then completes with the checksum', async () => {
    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'chart.pdf', { type: 'application/pdf' });
    const calls: string[] = [];
    const horoscope = { source: 'uploaded' } as Horoscope;
    const deps = {
      requestUpload: vi.fn(async (p: { contentType: string; sizeBytes: number }) => {
        calls.push(`request ${p.contentType} ${p.sizeBytes}`);
        return {
          uploadUrl: 'https://bucket.example/put',
          method: 'PUT' as const,
          headers: { 'Content-Type': 'application/pdf' },
          expiresAt: '',
        };
      }),
      putToStorage: vi.fn(async (url: string, headers: Record<string, string>, body: Blob) => {
        calls.push(`put ${url} ${headers['Content-Type']} ${body.size}`);
      }),
      sha256Hex: vi.fn(async () => {
        calls.push('hash');
        return 'f'.repeat(64);
      }),
      complete: vi.fn(async (checksum: string) => {
        calls.push(`complete ${checksum.length}`);
        return horoscope;
      }),
    };
    await expect(uploadJanampatri(deps, file)).resolves.toBe(horoscope);
    expect(calls).toEqual(['request application/pdf 5', 'put https://bucket.example/put application/pdf 5', 'hash', 'complete 64']);
  });

  it('stops at the first failure and never completes', async () => {
    const file = new File(['x'], 'chart.png', { type: 'image/png' });
    const complete = vi.fn();
    const deps = {
      requestUpload: vi.fn(async () => ({
        uploadUrl: 'u',
        method: 'PUT' as const,
        headers: {},
        expiresAt: '',
      })),
      putToStorage: vi.fn(async () => {
        throw new Error('network');
      }),
      sha256Hex: vi.fn(),
      complete,
    };
    await expect(uploadJanampatri(deps, file)).rejects.toThrow('network');
    expect(complete).not.toHaveBeenCalled();
  });
});

describe('janampatriKindLabel', () => {
  it('names the file kind', () => {
    expect(janampatriKindLabel('application/pdf')).toBe('PDF');
    expect(janampatriKindLabel('image/png')).toBe('PNG image');
    expect(janampatriKindLabel('image/jpeg')).toBe('JPEG image');
  });
});
