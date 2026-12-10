import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { JanampatriSection } from '../components/JanampatriSection';
import { Button } from '../components/ui/button';
import { describeError, type FriendlyError } from '../errors/messages';
import { ACCURACY_CHOICES, DOSH_LABEL, NAKSHATRA_CHOICES, formatBirthDate, padasFor, placeProblem, rashisFor, starFitsSign } from '../lib/horoscope';
import type { BirthTimeAccuracy, Horoscope, HoroscopeInput } from '../types';

interface Form {
  birthCountry: string;
  birthState: string;
  birthCity: string;
  birthLatitude: string;
  birthLongitude: string;
  birthTimezone: string;
  birthTime: string;
  birthTimeAccuracy: BirthTimeAccuracy | '';
  rashi: string;
  nakshatra: string;
  pada: string;
  chartStyle: 'northIndian' | 'southIndian';
  matchMust: boolean;
  visibility: 'premium' | 'public';
}

const toForm = (h: Horoscope): Form => ({
  birthCountry: h.birthCountry ?? '',
  birthState: h.birthState ?? '',
  birthCity: h.birthCity ?? '',
  birthLatitude: h.birthLatitude != null ? String(h.birthLatitude) : '',
  birthLongitude: h.birthLongitude != null ? String(h.birthLongitude) : '',
  birthTimezone: h.birthTimezone ?? '',
  birthTime: h.birthTime ?? '',
  birthTimeAccuracy: h.birthTimeAccuracy ?? '',
  rashi: h.rashi ?? '',
  nakshatra: h.nakshatra ?? '',
  pada: h.nakshatraPada ? String(h.nakshatraPada) : '',
  chartStyle: h.chartStyle,
  matchMust: h.matchMust,
  visibility: h.visibility,
});

/** Only what the member filled in; an empty field is sent as absent, which clears it. */
function toInput(form: Form): HoroscopeInput {
  const unknown = form.birthTimeAccuracy === 'unknown';
  const input: HoroscopeInput = {
    chartStyle: form.chartStyle,
    matchMust: form.matchMust,
    visibility: form.visibility,
  };
  if (form.birthCountry.trim()) input.birthCountry = form.birthCountry.trim();
  if (form.birthState.trim()) input.birthState = form.birthState.trim();
  if (form.birthCity.trim()) input.birthCity = form.birthCity.trim();
  if (form.birthLatitude.trim() !== '') input.birthLatitude = Number(form.birthLatitude);
  if (form.birthLongitude.trim() !== '') input.birthLongitude = Number(form.birthLongitude);
  if (form.birthTimezone.trim()) input.birthTimezone = form.birthTimezone.trim();
  if (!unknown && form.birthTime) input.birthTime = form.birthTime;
  if (form.birthTimeAccuracy) input.birthTimeAccuracy = form.birthTimeAccuracy;
  if (form.rashi) input.rashi = form.rashi;
  if (form.nakshatra) input.nakshatra = form.nakshatra;
  if (form.nakshatra && form.pada) input.nakshatraPada = Number(form.pada);
  return input;
}

const fieldClass = 'mt-1 block w-full rounded-lg border border-brand-border bg-white px-3 py-2 text-sm';

export function HoroscopePage({ token }: { token: string }) {
  const [saved, setSaved] = useState<Horoscope | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    api
      .getHoroscope(token)
      .then((h) => {
        setSaved(h);
        setForm(toForm(h));
      })
      .catch((err) => setError(describeError(err, 'profile')));
  }, [token]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));
  const mismatch = form !== null && form.rashi !== '' && form.nakshatra !== '' && !starFitsSign(form.nakshatra, form.rashi);
  const timeMissing = form !== null && (form.birthTimeAccuracy === 'exact' || form.birthTimeAccuracy === 'approximate') && form.birthTime === '';

  const placeError = form === null ? null : placeProblem(form);

  async function save() {
    if (!form || mismatch || timeMissing || placeError) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await api.saveHoroscope(token, toInput(form));
      setSaved(next);
      setForm(toForm(next));
      setNotice('Horoscope details saved.');
    } catch (err) {
      setError(describeError(err, 'profile'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-6">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">Your horoscope</h1>
        <p className="text-sm text-brand-muted">
          Add the details from your kundli. They are shown to Prime members unless you choose to show them to everyone.
        </p>
        <div aria-live="polite" className="space-y-2">
          <ErrorNotice error={error} testId="horoscope-error" />
          {notice ? (
            <p role="status" data-testid="horoscope-notice" className="text-sm text-brand-muted">
              {notice}
            </p>
          ) : null}
        </div>

        {form && saved ? (
          <>
            <form
              className="space-y-5 rounded-2xl border border-brand-border bg-white p-5"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <p className="text-sm">
                Date of birth: <strong data-testid="horoscope-birth-date">{formatBirthDate(saved.birthDate)}</strong>{' '}
                <span className="text-brand-muted">(from your verified profile)</span>
              </p>

              <fieldset className="grid gap-3 sm:grid-cols-3">
                <legend className="mb-2 text-sm font-semibold">Place of birth</legend>
                <label className="text-sm">
                  Country
                  <input
                    className={fieldClass}
                    data-testid="horoscope-country"
                    maxLength={100}
                    value={form.birthCountry}
                    onChange={(e) => set('birthCountry', e.target.value)}
                  />
                </label>
                <label className="text-sm">
                  State
                  <input
                    className={fieldClass}
                    data-testid="horoscope-state"
                    maxLength={100}
                    value={form.birthState}
                    onChange={(e) => set('birthState', e.target.value)}
                  />
                </label>
                <label className="text-sm">
                  City
                  <input
                    className={fieldClass}
                    data-testid="horoscope-city"
                    maxLength={100}
                    value={form.birthCity}
                    onChange={(e) => set('birthCity', e.target.value)}
                  />
                </label>
                <label className="text-sm">
                  Latitude (optional)
                  <input
                    className={fieldClass}
                    data-testid="horoscope-latitude"
                    inputMode="decimal"
                    placeholder="for example 23.0225"
                    value={form.birthLatitude}
                    onChange={(e) => set('birthLatitude', e.target.value)}
                  />
                </label>
                <label className="text-sm">
                  Longitude (optional)
                  <input
                    className={fieldClass}
                    data-testid="horoscope-longitude"
                    inputMode="decimal"
                    placeholder="for example 72.5714"
                    value={form.birthLongitude}
                    onChange={(e) => set('birthLongitude', e.target.value)}
                  />
                </label>
                <label className="text-sm">
                  Time zone (optional)
                  <input
                    className={fieldClass}
                    data-testid="horoscope-timezone"
                    maxLength={64}
                    placeholder="for example Asia/Kolkata"
                    value={form.birthTimezone}
                    onChange={(e) => set('birthTimezone', e.target.value)}
                  />
                </label>
                {placeError && (
                  <p role="alert" data-testid="horoscope-place-error" className="text-sm text-red-700 sm:col-span-2">
                    {placeError}
                  </p>
                )}
              </fieldset>

              <fieldset className="grid gap-3 sm:grid-cols-2">
                <legend className="mb-2 text-sm font-semibold">Time of birth</legend>
                <label className="text-sm">
                  How sure is the time?
                  <select
                    className={fieldClass}
                    data-testid="horoscope-accuracy"
                    value={form.birthTimeAccuracy}
                    onChange={(e) => {
                      const value = e.target.value as Form['birthTimeAccuracy'];
                      setForm((f) =>
                        f
                          ? {
                              ...f,
                              birthTimeAccuracy: value,
                              birthTime: value === 'unknown' ? '' : f.birthTime,
                            }
                          : f,
                      );
                    }}
                  >
                    <option value="">Choose</option>
                    {ACCURACY_CHOICES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm">
                  Time (24-hour)
                  <input
                    type="time"
                    className={fieldClass}
                    data-testid="horoscope-time"
                    value={form.birthTime}
                    disabled={form.birthTimeAccuracy === 'unknown'}
                    aria-invalid={timeMissing}
                    onChange={(e) => set('birthTime', e.target.value)}
                  />
                </label>
                {timeMissing ? (
                  <p className="text-sm text-red-700 sm:col-span-2" data-testid="horoscope-time-missing">
                    Enter the birth time, or choose "Not known".
                  </p>
                ) : null}
              </fieldset>

              <fieldset className="grid gap-3 sm:grid-cols-2">
                <legend className="mb-2 text-sm font-semibold">Nakshatra and rashi</legend>
                <label className="text-sm">
                  Nakshatra (birth star)
                  <select
                    className={fieldClass}
                    data-testid="horoscope-nakshatra"
                    value={form.nakshatra}
                    onChange={(e) => {
                      const nakshatra = e.target.value;
                      // Keep the rashi only when it still fits the new star; one possible sign is chosen for the member.
                      const fits = rashisFor(nakshatra);
                      setForm((f) =>
                        f
                          ? {
                              ...f,
                              nakshatra,
                              rashi: fits.length === 1 && nakshatra ? fits[0].value : fits.some((c) => c.value === f.rashi) ? f.rashi : '',
                              pada: '',
                            }
                          : f,
                      );
                    }}
                  >
                    <option value="">Not entered</option>
                    {NAKSHATRA_CHOICES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm">
                  Rashi (moon sign)
                  <select
                    className={fieldClass}
                    data-testid="horoscope-rashi"
                    value={form.rashi}
                    aria-invalid={mismatch}
                    onChange={(e) => {
                      const rashi = e.target.value;
                      setForm((f) => (f ? { ...f, rashi, pada: padasFor(f.nakshatra, rashi).includes(Number(f.pada)) ? f.pada : '' } : f));
                    }}
                  >
                    <option value="">Not entered</option>
                    {rashisFor(form.nakshatra).map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm">
                  Pada (quarter of the star)
                  <select
                    className={fieldClass}
                    data-testid="horoscope-pada"
                    value={form.pada}
                    disabled={form.nakshatra === ''}
                    onChange={(e) => set('pada', e.target.value)}
                  >
                    <option value="">Not entered</option>
                    {padasFor(form.nakshatra, form.rashi).map((p) => (
                      <option key={p} value={String(p)}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
              </fieldset>

              <p className="text-sm text-brand-muted" data-testid="horoscope-dosh">
                Manglik: {saved.manglik ? DOSH_LABEL[saved.manglik] : 'Not entered'} · Dosh: {saved.dosh ? DOSH_LABEL[saved.dosh] : 'Not entered'}{' '}
                <span>(change these in your religious details)</span>
              </p>

              <fieldset className="space-y-2">
                <legend className="text-sm font-semibold">Chart style</legend>
                {(['northIndian', 'southIndian'] as const).map((style) => (
                  <label key={style} className="flex items-center gap-2 text-sm">
                    <input type="radio" name="chartStyle" checked={form.chartStyle === style} onChange={() => set('chartStyle', style)} />
                    {style === 'northIndian' ? 'North Indian' : 'South Indian'}
                  </label>
                ))}
              </fieldset>

              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  data-testid="horoscope-match-must"
                  checked={form.matchMust}
                  onChange={(e) => set('matchMust', e.target.checked)}
                />
                <span>
                  Horoscope matching is a must for me
                  <span className="block text-brand-muted">Other members can see this choice.</span>
                </span>
              </label>

              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  data-testid="horoscope-public"
                  checked={form.visibility === 'public'}
                  onChange={(e) => set('visibility', e.target.checked ? 'public' : 'premium')}
                />
                <span>
                  Show my horoscope details to every member
                  <span className="block text-brand-muted">Off by default: only Prime members see them.</span>
                </span>
              </label>

              <Button type="submit" data-testid="horoscope-save" disabled={busy || mismatch || timeMissing}>
                {busy ? 'Saving...' : 'Save horoscope'}
              </Button>
            </form>
            <JanampatriSection token={token} saved={saved} onChanged={setSaved} />
          </>
        ) : !error ? (
          <p role="status" className="text-sm text-brand-muted">
            Loading...
          </p>
        ) : null}
      </main>
    </div>
  );
}
