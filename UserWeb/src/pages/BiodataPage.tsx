import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { describeError, type FriendlyError } from '../errors/messages';
import { LANGUAGE_CHOICES, TEMPLATE_CHOICES, sameOptions, shareUrl } from '../lib/biodata';
import { formatDate } from '../lib/billing';
import type { BiodataOptions } from '../types';

export function BiodataPage({ token }: { token: string }) {
  const [saved, setSaved] = useState<BiodataOptions | null>(null);
  const [options, setOptions] = useState<BiodataOptions | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState<'preview' | 'download' | 'share' | 'save' | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const objectUrl = useRef<string | null>(null);

  useEffect(() => {
    api
      .getBiodataPreferences(token)
      .then((prefs) => {
        setSaved(prefs);
        setOptions(prefs);
      })
      .catch((err) => setError(describeError(err, 'biodata')));
  }, [token]);

  useEffect(
    () => () => {
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    },
    [],
  );

  const preview = useCallback(async () => {
    if (!options) return;
    setBusy('preview');
    setError(null);
    try {
      const blob = await api.biodataPdf(token, options);
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = URL.createObjectURL(blob);
      setPreviewUrl(objectUrl.current);
    } catch (err) {
      setError(describeError(err, 'biodata'));
    } finally {
      setBusy(null);
    }
  }, [options, token]);

  async function download() {
    if (!options) return;
    setBusy('download');
    setError(null);
    try {
      const blob = await api.biodataPdf(token, options, true);
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = 'biodata.pdf';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 10_000);
      setNotice('Your biodata was downloaded.');
    } catch (err) {
      setError(describeError(err, 'biodata'));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!options) return;
    setBusy('save');
    setError(null);
    try {
      const stored = await api.saveBiodataPreferences(token, options);
      setSaved(stored);
      setOptions(stored);
      setNotice('Your choices were saved.');
    } catch (err) {
      setError(describeError(err, 'biodata'));
    } finally {
      setBusy(null);
    }
  }

  async function share() {
    if (!options) return;
    setBusy('share');
    setError(null);
    try {
      const created = await api.createBiodataLink(token, options);
      setLink({ url: shareUrl(created.token), expiresAt: created.expiresAt });
    } catch (err) {
      setError(describeError(err, 'biodata'));
    } finally {
      setBusy(null);
    }
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setNotice('Link copied.');
    } catch {
      setNotice('Copying was not allowed here. Select the link and copy it by hand.');
    }
  }

  const changed = saved && options ? !sameOptions(saved, options) : false;

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-6">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">Your biodata</h1>
        <p className="text-sm text-brand-muted">A printable page about you, built from your approved profile, to share with your family.</p>
        <div aria-live="polite" className="space-y-2">
          <ErrorNotice error={error} testId="biodata-error" />
          {notice ? (
            <p role="status" data-testid="biodata-notice" className="text-sm text-brand-muted">
              {notice}
            </p>
          ) : null}
        </div>

        {options ? (
          <section className="space-y-4 rounded-2xl border border-brand-border bg-white p-5">
            <fieldset className="space-y-2">
              <legend className="text-sm font-semibold">Design</legend>
              {TEMPLATE_CHOICES.map((choice) => (
                <label key={choice.value} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="template"
                    checked={options.template === choice.value}
                    onChange={() => setOptions({ ...options, template: choice.value })}
                  />
                  {choice.label} <span className="text-brand-muted">({choice.note})</span>
                </label>
              ))}
            </fieldset>
            <fieldset className="space-y-2">
              <legend className="text-sm font-semibold">Language</legend>
              {LANGUAGE_CHOICES.map((choice) => (
                <label key={choice.value} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="language"
                    checked={options.language === choice.value}
                    onChange={() => setOptions({ ...options, language: choice.value })}
                  />
                  {choice.label}
                </label>
              ))}
            </fieldset>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={options.includeContact}
                onChange={(event) => setOptions({ ...options, includeContact: event.target.checked })}
              />
              <span>
                Include my phone number and email
                <span className="block text-brand-muted">Off by default. Anyone who gets the file will be able to see them.</span>
              </span>
            </label>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void preview()} disabled={busy !== null}>
                {busy === 'preview' ? 'Preparing...' : 'Preview'}
              </Button>
              <Button variant="outline" onClick={() => void download()} disabled={busy !== null}>
                {busy === 'download' ? 'Preparing...' : 'Download PDF'}
              </Button>
              <Button variant="outline" onClick={() => void save()} disabled={busy !== null || !changed}>
                Save my choices
              </Button>
            </div>
          </section>
        ) : !error ? (
          <p role="status" className="text-sm text-brand-muted">
            Loading...
          </p>
        ) : null}

        {previewUrl ? (
          <iframe title="Biodata preview" data-testid="biodata-preview" src={previewUrl} className="h-[70vh] w-full rounded-2xl border border-brand-border bg-white" />
        ) : null}

        {options ? (
          <section className="space-y-3 rounded-2xl border border-brand-border bg-white p-5">
            <h2 className="font-serif text-xl font-bold">Share with family</h2>
            <p data-testid="biodata-share-warning" className="text-sm text-brand-muted">
              Anyone who has this link can open your biodata without signing in, for 7 days. Share it only with people you trust, such as your family.
              {options.includeContact ? ' Your phone number and email are included in what they will see.' : ''}
            </p>
            <Button variant="outline" onClick={() => void share()} disabled={busy !== null}>
              {busy === 'share' ? 'Creating...' : 'Create a link'}
            </Button>
            {link ? (
              <div className="space-y-2">
                <input readOnly aria-label="Share link" data-testid="biodata-link" value={link.url} className="w-full rounded-lg border border-brand-border px-3 py-2 text-xs" onFocus={(e) => e.currentTarget.select()} />
                <p className="text-xs text-brand-muted">Works until {formatDate(link.expiresAt)}. It always shows your latest approved profile.</p>
                <Button size="sm" variant="outline" onClick={() => void copy()}>
                  Copy link
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}
      </main>
    </div>
  );
}
