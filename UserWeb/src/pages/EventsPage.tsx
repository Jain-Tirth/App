import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { RoomOverlay } from '../components/RoomOverlay';
import { Button } from '../components/ui/button';
import { describeError, type FriendlyError } from '../errors/messages';
import type { EventMember, LiveEvent, ReportReason, RoomToken } from '../types';

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Moderated live meetups: opt-in registration, a gallery of the other registered members, video, report. Nothing is recorded. */
export function EventsPage({ token }: { token: string }) {
  const [events, setEvents] = useState<LiveEvent[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [gallery, setGallery] = useState<{ eventId: string; items: EventMember[] } | null>(null);
  const [room, setRoom] = useState<{ event: LiveEvent; token: RoomToken } | null>(null);
  const [reportTarget, setReportTarget] = useState<{ eventId: string; member: EventMember } | null>(null);
  const [reason, setReason] = useState<ReportReason>('harassment');
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api.liveEvents(token).then(
      (res) => {
        setEnabled(res.enabled);
        setEvents(res.items);
      },
      (err) => setError(describeError(err, 'generic')),
    );
  }, [token]);
  useEffect(load, [load]);

  async function run(id: string, action: () => Promise<void>) {
    setBusy(id);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(describeError(err, 'generic'));
    } finally {
      setBusy(null);
    }
  }

  const toggle = (event: LiveEvent) =>
    run(event.id, async () => {
      await api.registerForEvent(token, event.id, !event.registeredByMe);
      if (event.registeredByMe) setGallery(null);
      load();
    });

  const showGallery = (event: LiveEvent) =>
    run(event.id, async () => {
      const res = await api.eventGallery(token, event.id);
      setGallery({ eventId: event.id, items: res.items });
    });

  const join = (event: LiveEvent) =>
    run(event.id, async () => {
      setRoom({ event, token: await api.eventToken(token, event.id) });
    });

  async function sendReport() {
    if (!reportTarget) return;
    const target = reportTarget;
    setReportTarget(null);
    await run(target.eventId, async () => {
      await api.reportEventMember(token, target.eventId, { profileRef: target.member.profileRef, reasonCode: reason });
      setNotice('Thank you. Our safety team will review your report.');
    });
  }

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-6">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">Live events</h1>
        <p className="text-sm text-brand-muted">Small, hosted video meetups of up to 20 members. Joining is your choice, and events are never recorded.</p>
        <ErrorNotice error={error} testId="events-error" />
        {notice ? (
          <p role="status" data-testid="events-notice" className="text-sm text-green-700">
            {notice}
          </p>
        ) : null}
        {events && (!enabled || events.length === 0) ? (
          <p data-testid="events-empty" className="rounded-2xl border border-brand-border bg-white p-5 text-sm">
            {enabled ? 'No events are scheduled right now. Check back soon.' : 'Live events are not available yet.'}
          </p>
        ) : null}
        <ul className="space-y-4" data-testid="events-list">
          {(events ?? []).map((event) => (
            <li key={event.id} data-testid="event-card" className="space-y-3 rounded-2xl border border-brand-border bg-white p-5">
              <div>
                <h2 className="font-semibold">{event.title}</h2>
                <p className="text-sm text-brand-muted">
                  {when(event.startsAt)} · {event.durationMinutes} min · {event.registered}/{event.capacity} registered
                </p>
                {event.description ? <p className="mt-1 text-sm">{event.description}</p> : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant={event.registeredByMe ? 'outline' : 'default'} disabled={busy === event.id || (!event.registeredByMe && event.registered >= event.capacity)} data-testid="event-register" onClick={() => void toggle(event)}>
                  {event.registeredByMe ? 'Withdraw' : event.registered >= event.capacity ? 'Full' : 'Register'}
                </Button>
                {event.registeredByMe ? (
                  <>
                    <Button type="button" size="sm" variant="outline" data-testid="event-gallery" disabled={busy === event.id} onClick={() => void showGallery(event)}>
                      Who is coming
                    </Button>
                    <Button type="button" size="sm" data-testid="event-join" disabled={busy === event.id} onClick={() => void join(event)}>
                      Join
                    </Button>
                  </>
                ) : null}
              </div>
              {gallery?.eventId === event.id ? (
                <ul className="grid gap-2 sm:grid-cols-2" data-testid="event-gallery-list" aria-label="Members registered for this event">
                  {gallery.items.length === 0 ? <li className="text-sm text-brand-muted">No other members have registered yet.</li> : null}
                  {gallery.items.map((member) => (
                    <li key={member.profileRef} className="flex items-center justify-between rounded-xl border border-brand-border px-3 py-2 text-sm">
                      <Link to={`/profile/${member.profileRef}`} className="font-medium hover:underline">
                        {member.firstName}
                        {member.age ? `, ${member.age}` : ''}
                        {member.city ? ` · ${member.city}` : ''}
                      </Link>
                      <button type="button" className="text-xs text-brand-muted underline" onClick={() => setReportTarget({ eventId: event.id, member })}>
                        Report
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      </main>

      {reportTarget ? (
        <div role="dialog" aria-modal="true" aria-labelledby="event-report-title" data-testid="event-report-dialog" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 shadow-soft">
            <h2 id="event-report-title" className="font-serif text-xl font-bold">
              Report {reportTarget.member.firstName}
            </h2>
            <label className="block text-sm font-medium">
              Reason
              <select className="mt-1 w-full rounded-lg border border-brand-border p-2" value={reason} onChange={(event) => setReason(event.target.value as ReportReason)}>
                <option value="harassment">Harassment or abuse</option>
                <option value="inappropriatePhoto">Inappropriate behaviour or images</option>
                <option value="scam">Scam or asking for money</option>
                <option value="fakeProfile">Fake profile</option>
                <option value="other">Something else</option>
              </select>
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setReportTarget(null)}>
                Cancel
              </Button>
              <Button type="button" data-testid="event-report-submit" onClick={() => void sendReport()}>
                Report
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {room ? (
        <RoomOverlay title={room.event.title} room={room.token} video refresh={() => api.eventToken(token, room.event.id)} onLeave={() => setRoom(null)} />
      ) : null}
    </div>
  );
}
