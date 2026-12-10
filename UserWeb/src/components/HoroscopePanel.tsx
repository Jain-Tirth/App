import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { describeError, type FriendlyError } from '../errors/messages';
import { DOSH_LABEL, formatBirthDate, nakshatraLabel, rashiLabel } from '../lib/horoscope';
import type { JanampatriLink, ViewedHoroscope } from '../types';
import { ErrorNotice } from './ErrorNotice';
import { Button } from './ui/button';

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex flex-wrap justify-between gap-2 text-sm">
      <dt className="font-semibold">{label}</dt>
      <dd className="text-brand-muted [overflow-wrap:anywhere]">{value ?? 'Not shared'}</dd>
    </div>
  );
}

/** Fetches a short-lived link on demand, so the signed URL is never older than the click. */
function JanampatriLinkButton({ token, profileRef }: { token: string; profileRef: string }) {
  const [link, setLink] = useState<JanampatriLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FriendlyError | null>(null);

  if (link) {
    return (
      <p className="mt-4 text-sm">
        <a
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          className="font-semibold text-brand-primary hover:underline"
          data-testid="horoscope-janampatri-open"
        >
          Open janampatri
        </a>{' '}
        <span className="text-brand-muted">(this link works for 10 minutes)</span>
      </p>
    );
  }
  return (
    <div className="mt-4 space-y-2">
      <Button
        type="button"
        variant="outline"
        data-testid="horoscope-janampatri-view"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          api
            .viewJanampatri(token, profileRef)
            .then(setLink, (err) => setError(describeError(err, 'horoscope')))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? 'Getting link...' : 'View janampatri'}
      </Button>
      <ErrorNotice error={error} testId="horoscope-janampatri-error" />
    </div>
  );
}

/**
 * Another member's horoscope on their profile. Loads on its own, so a failure here never hides the
 * rest of the profile; it simply shows nothing.
 */
export function HoroscopePanel({ token, profileRef }: { token: string; profileRef: string }) {
  const [horoscope, setHoroscope] = useState<ViewedHoroscope | null>(null);

  useEffect(() => {
    let cancelled = false;
    setHoroscope(null);
    api.viewHoroscope(token, profileRef).then(
      (value) => {
        if (!cancelled) setHoroscope(value);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [token, profileRef]);

  if (horoscope === null) return null;

  return (
    <section aria-labelledby="detail-horoscope" className="rounded-2xl border border-brand-border bg-white p-6" data-testid="profile-horoscope">
      <h2 id="detail-horoscope" className="mb-4 font-serif text-base font-bold">
        Horoscope
      </h2>
      {horoscope.matchMust ? (
        <p className="mb-3 text-sm" data-testid="horoscope-match-must-note">
          Horoscope matching is a must for this member.
        </p>
      ) : null}
      {!horoscope.available ? (
        <p className="text-sm text-brand-muted" data-testid="horoscope-incomplete">
          Horoscope details incomplete.
        </p>
      ) : horoscope.locked ? (
        <p className="text-sm text-brand-muted" data-testid="horoscope-locked">
          Horoscope available. Details are shown to Prime members.{' '}
          <Link to="/billing" className="font-semibold text-brand-primary hover:underline">
            See Prime
          </Link>
        </p>
      ) : (
        <dl className="space-y-2.5" data-testid="horoscope-details">
          <Row label="Date of birth" value={formatBirthDate(horoscope.birthDate)} />
          <Row
            label="Time of birth"
            value={
              horoscope.birthTimeAccuracy === 'unknown'
                ? 'Not known'
                : horoscope.birthTime
                  ? `${horoscope.birthTime}${horoscope.birthTimeAccuracy === 'approximate' ? ' (approximate)' : ''}`
                  : null
            }
          />
          <Row label="Place of birth" value={[horoscope.birthCity, horoscope.birthState, horoscope.birthCountry].filter(Boolean).join(', ') || null} />
          <Row label="Nakshatra" value={nakshatraLabel(horoscope.nakshatra)} />
          <Row label="Rashi" value={rashiLabel(horoscope.rashi)} />
          <Row label="Manglik" value={horoscope.manglik ? DOSH_LABEL[horoscope.manglik] : null} />
          <Row label="Chart style" value={horoscope.chartStyle === 'southIndian' ? 'South Indian' : 'North Indian'} />
        </dl>
      )}
      {horoscope.available && !horoscope.locked && horoscope.janampatriAvailable ? <JanampatriLinkButton token={token} profileRef={profileRef} /> : null}
    </section>
  );
}
