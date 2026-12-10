import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { describeError, type FriendlyError } from '../errors/messages';
import type { EliteIntroduction, EliteMe } from '../types';

const MODE: Record<string, string> = { phone: 'Phone call', video: 'Video call', in_person: 'In person' };

function introText(intro: EliteIntroduction): string {
  if (intro.status === 'introduced') return 'You are introduced. You can now chat from your interests.';
  if (intro.asClient && intro.status === 'awaitingClient') return 'Your relationship manager suggests this match. Would you like to be introduced?';
  if (intro.asClient) return `Waiting for ${intro.otherName} to agree.`;
  return 'A relationship manager suggests you meet this member. Would you like to be introduced?';
}

/** Elite: your relationship manager, meetings, and curated introductions that both of you must accept. */
export function ElitePage({ token }: { token: string }) {
  const [data, setData] = useState<EliteMe | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    api.eliteMe(token).then(setData, (err) => setError(describeError(err, 'generic')));
  }, [token]);
  useEffect(load, [load]);

  async function answer(intro: EliteIntroduction, accept: boolean) {
    setBusy(intro.id);
    setError(null);
    try {
      await api.answerIntroduction(token, intro.id, accept);
      load();
    } catch (err) {
      setError(describeError(err, 'generic'));
    } finally {
      setBusy(null);
    }
  }

  const waitingForMe = (i: EliteIntroduction) => (i.asClient ? i.status === 'awaitingClient' : i.status === 'awaitingCandidate');

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-6">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">Elite</h1>
        <ErrorNotice error={error} testId="elite-error" />
        {data ? (
          <>
            {data.client ? (
              <section className="space-y-2 rounded-2xl border border-brand-border bg-white p-5" aria-labelledby="elite-rm-heading" data-testid="elite-rm">
                <h2 id="elite-rm-heading" className="font-semibold">
                  Your relationship manager
                </h2>
                <p className="text-sm">
                  <strong>{data.client.rmFirstName}</strong> looks after your search{data.client.status === 'paused' ? ' (paused for now)' : ''}. Support
                  requests you send go to the front of the queue.
                </p>
                <h3 className="pt-2 text-sm font-semibold">Upcoming meetings</h3>
                {data.meetings.length === 0 ? (
                  <p className="text-sm text-brand-muted">No meetings scheduled.</p>
                ) : (
                  <ul className="space-y-1 text-sm" data-testid="elite-meetings">
                    {data.meetings.map((m) => (
                      <li key={m.id}>
                        {new Date(m.scheduledAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · {MODE[m.mode]} · {m.durationMinutes}{' '}
                        min
                        {m.agenda ? ` · ${m.agenda}` : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : null}
            <section className="space-y-3" aria-labelledby="elite-intros-heading">
              <h2 id="elite-intros-heading" className="font-serif text-xl font-bold">
                Introductions
              </h2>
              {data.introductions.length === 0 ? (
                <p className="text-sm text-brand-muted" data-testid="elite-intros-empty">
                  No introductions right now.
                </p>
              ) : (
                <ul className="space-y-3">
                  {data.introductions.map((intro) => (
                    <li key={intro.id} className="space-y-2 rounded-2xl border border-brand-border bg-white p-4" data-testid="elite-intro">
                      <p className="font-semibold">{intro.otherName}</p>
                      <p className="text-sm" data-testid="elite-intro-text">
                        {introText(intro)}
                      </p>
                      <p className="text-sm text-brand-muted">“{intro.note}”</p>
                      {intro.otherProfileRef ? (
                        <Link to={`/profile/${encodeURIComponent(intro.otherProfileRef)}`} className="text-sm font-semibold text-brand-primary hover:underline">
                          View profile
                        </Link>
                      ) : null}
                      {waitingForMe(intro) ? (
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy === intro.id}
                            data-testid="elite-intro-accept"
                            onClick={() => void answer(intro, true)}
                          >
                            Yes, introduce us
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy === intro.id}
                            data-testid="elite-intro-decline"
                            onClick={() => void answer(intro, false)}
                          >
                            No, thank you
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : !error ? (
          <p className="text-sm text-brand-muted">Loading...</p>
        ) : null}
      </main>
    </div>
  );
}
