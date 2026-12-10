import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import type { HoroscopeMatch } from '../types';

const VERDICT_LABEL = { good: 'Good', average: 'Average', poor: 'Low', pending: 'Pending' } as const;
const CONFIDENCE_LABEL = { high: 'High', medium: 'Medium', low: 'Low' } as const;

const points = (value: number | null) => (value === null ? '–' : String(value));

/**
 * Guna Milan with this member (spec/07 section 4). Shows nothing while the feature is switched off or on error,
 * so the rest of the profile is never affected. The disclaimer is always shown with a score.
 */
export function GunaMilanPanel({ token, profileRef }: { token: string; profileRef: string }) {
  const [match, setMatch] = useState<HoroscopeMatch | null>(null);

  useEffect(() => {
    let cancelled = false;
    setMatch(null);
    api.matchHoroscope(token, profileRef).then(
      (value) => {
        if (!cancelled) setMatch(value);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [token, profileRef]);

  if (!match || !match.enabled) return null;

  return (
    <section aria-labelledby="detail-guna-milan" className="rounded-2xl border border-brand-border bg-white p-6" data-testid="guna-milan">
      <h2 id="detail-guna-milan" className="mb-4 font-serif text-base font-bold">
        Guna Milan
      </h2>
      {!match.available ? (
        <p className="text-sm text-brand-muted" data-testid="guna-milan-incomplete">
          {match.missing === 'yours' ? (
            <>
              Horoscope details incomplete. Add your nakshatra and rashi on{' '}
              <Link to="/horoscope" className="font-semibold text-brand-primary hover:underline">
                your horoscope page
              </Link>{' '}
              to see the match.
            </>
          ) : (
            'Horoscope details incomplete.'
          )}
        </p>
      ) : match.locked ? (
        <p className="text-sm text-brand-muted" data-testid="guna-milan-locked">
          Guna Milan is shown to Prime members.{' '}
          <Link to="/billing" className="font-semibold text-brand-primary hover:underline">
            See Prime
          </Link>
        </p>
      ) : (
        <div className="space-y-4">
          <p className="text-sm" data-testid="guna-milan-total">
            {match.result.total === null ? (
              'Score not available yet: one part of the table is still being checked.'
            ) : (
              <>
                <strong className="text-2xl">{match.result.total}</strong> of 36 · {match.result.band?.label}
              </>
            )}
          </p>
          <p className="text-sm text-brand-muted" data-testid="guna-milan-disclaimer">
            {match.disclaimer}
          </p>
          <table className="w-full text-left text-sm" data-testid="guna-milan-kootas">
            <caption className="sr-only">Points for each of the eight kootas</caption>
            <thead>
              <tr className="text-brand-muted">
                <th scope="col" className="py-1 font-semibold">
                  Koota
                </th>
                <th scope="col" className="py-1 font-semibold">
                  Points
                </th>
                <th scope="col" className="py-1 font-semibold">
                  Result
                </th>
              </tr>
            </thead>
            <tbody>
              {match.result.kootas.map((k) => (
                <tr key={k.code} className="border-t border-brand-border align-top">
                  <th scope="row" className="py-1.5 pr-2 font-semibold">
                    {k.name}
                    <span className="block text-xs font-normal text-brand-muted [overflow-wrap:anywhere]">{k.explanation}</span>
                  </th>
                  <td className="py-1.5 pr-2 whitespace-nowrap">
                    {points(k.points)} / {k.max}
                  </td>
                  <td className="py-1.5">{VERDICT_LABEL[k.verdict]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="space-y-1 text-sm" data-testid="guna-milan-doshas">
            <li>
              Nadi dosh: {match.result.doshas.nadi.dosha ? 'Present' : 'Not present'}
              {match.result.doshas.nadi.note ? ` — ${match.result.doshas.nadi.note}` : ''}
            </li>
            <li>
              Bhakoot dosh: {match.result.doshas.bhakoot.dosha ? 'Present' : 'Not present'}
              {match.result.doshas.bhakoot.note ? ` — ${match.result.doshas.bhakoot.note}` : ''}
            </li>
            <li>Manglik: {match.result.doshas.manglik.compatible ? 'No conflict' : 'One is manglik and the other is not'}</li>
          </ul>
          <p className="text-xs text-brand-muted">
            Confidence: {CONFIDENCE_LABEL[match.result.confidence]}
            {match.result.notes.length > 0 ? ` · ${match.result.notes.join(' ')}` : ''}
          </p>
        </div>
      )}
    </section>
  );
}
