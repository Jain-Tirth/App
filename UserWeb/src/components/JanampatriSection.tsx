import { useRef, useState } from 'react';
import { api, putToStorage } from '../api';
import { describeError, type FriendlyError } from '../errors/messages';
import { JANAMPATRI_ACCEPT, janampatriFileProblem, janampatriKindLabel, uploadJanampatri } from '../lib/janampatri';
import { sha256HexOfBlob } from '../lib/sha256';
import type { Horoscope, JanampatriLink } from '../types';
import { ErrorNotice } from './ErrorNotice';
import { Button } from './ui/button';

function uploadedOn(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
}

/**
 * Upload, open or remove the member's janampatri. The file goes straight from the browser to private
 * storage; it is shown to the same members who can see the horoscope details.
 */
export function JanampatriSection({ token, saved, onChanged }: { token: string; saved: Horoscope; onChanged: (next: Horoscope) => void }) {
  const [busy, setBusy] = useState<'upload' | 'open' | 'remove' | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [link, setLink] = useState<JanampatriLink | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const current = saved.janampatri;

  async function act(kind: 'upload' | 'open' | 'remove', work: () => Promise<void>) {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      await work();
    } catch (err) {
      setError(describeError(err, 'horoscope'));
    } finally {
      setBusy(null);
    }
  }

  function chosen(file: File | undefined) {
    if (input.current) input.current.value = '';
    if (!file) return;
    const problem = janampatriFileProblem(file);
    if (problem) {
      setNotice(null);
      setError({ message: problem, fields: {}, reference: null });
      return;
    }
    void act('upload', async () => {
      const next = await uploadJanampatri(
        {
          requestUpload: (payload) => api.requestJanampatriUpload(token, payload),
          putToStorage,
          sha256Hex: sha256HexOfBlob,
          complete: (checksum) => api.completeJanampatriUpload(token, checksum),
        },
        file,
      );
      setLink(null);
      onChanged(next);
      setNotice('Janampatri uploaded.');
    });
  }

  return (
    <section aria-labelledby="janampatri-heading" className="space-y-3 rounded-2xl border border-brand-border bg-white p-5" data-testid="janampatri">
      <h2 id="janampatri-heading" className="font-serif text-lg font-bold">
        Janampatri
      </h2>
      <p className="text-sm text-brand-muted">
        Upload your janampatri as a PDF, JPEG or PNG, up to 10 MB. It is shown to the same members who can see your horoscope details.
      </p>

      {current ? (
        <p className="text-sm" data-testid="janampatri-current">
          {janampatriKindLabel(current.contentType)} uploaded on {uploadedOn(current.uploadedAt)}.
        </p>
      ) : (
        <p className="text-sm text-brand-muted" data-testid="janampatri-none">
          No janampatri uploaded.
        </p>
      )}

      <div aria-live="polite" className="space-y-2">
        <ErrorNotice error={error} testId="janampatri-error" />
        {notice ? (
          <p role="status" data-testid="janampatri-notice" className="text-sm text-brand-muted">
            {notice}
          </p>
        ) : null}
        {busy === 'upload' ? (
          <p role="status" className="text-sm text-brand-muted">
            Uploading...
          </p>
        ) : null}
      </div>

      {link ? (
        <p className="text-sm">
          <a
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-brand-primary hover:underline"
            data-testid="janampatri-open"
          >
            Open janampatri
          </a>{' '}
          <span className="text-brand-muted">(this link works for 10 minutes)</span>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex cursor-pointer items-center rounded-lg border border-brand-border px-3 py-2 text-sm font-semibold focus-within:ring-2 focus-within:ring-brand-primary">
          {current ? 'Replace file' : 'Choose file'}
          <input
            ref={input}
            type="file"
            className="sr-only"
            accept={JANAMPATRI_ACCEPT}
            data-testid="janampatri-file"
            disabled={busy !== null}
            onChange={(e) => chosen(e.target.files?.[0])}
          />
        </label>
        {current ? (
          <>
            <Button
              type="button"
              variant="outline"
              data-testid="janampatri-view"
              disabled={busy !== null}
              onClick={() => void act('open', async () => setLink(await api.ownJanampatri(token)))}
            >
              {busy === 'open' ? 'Getting link...' : 'View'}
            </Button>
            <Button
              type="button"
              variant="outline"
              data-testid="janampatri-remove"
              disabled={busy !== null}
              onClick={() =>
                void act('remove', async () => {
                  await api.removeJanampatri(token);
                  setLink(null);
                  onChanged(await api.getHoroscope(token));
                  setNotice('Janampatri removed.');
                })
              }
            >
              {busy === 'remove' ? 'Removing...' : 'Remove'}
            </Button>
          </>
        ) : null}
      </div>
    </section>
  );
}
