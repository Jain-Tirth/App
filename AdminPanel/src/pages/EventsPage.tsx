import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { opsApi } from '../api';
import { AdminPageShell, Section, labelClass, when } from '../components/AdminPageShell';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { useAdminAction } from '../lib/useAdminAction';
import type { LiveEventDetail, LiveEventRow } from '../opsTypes';

/**
 * Live events: create and cancel events, set capacity (2 to 20), and as host mute or remove participants (muted members
 * can only listen from their next token). Reports raised during an event also appear in the reports queue.
 */
export function EventsPage({ token }: { token: string }) {
  const { busy, error, notice, run } = useAdminAction();
  const [events, setEvents] = useState<LiveEventRow[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<LiveEventDetail | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [duration, setDuration] = useState('60');
  const [capacity, setCapacity] = useState('20');

  const fetchAll = useCallback(
    async (eventId: string | null) => {
      const list = await opsApi.liveEvents(token);
      const one = eventId ? await opsApi.liveEvent(token, eventId) : null;
      return { list, one };
    },
    [token],
  );
  const show = ({ list, one }: Awaited<ReturnType<typeof fetchAll>>) => {
    setEvents(list.items);
    setDetail(one);
  };
  // Each action reloads inside itself: the shared hook allows one call at a time and clears the last notice.
  const act = async (action: () => Promise<unknown>, success: string, eventId = selected) => {
    const result = await run(async () => {
      await action();
      return fetchAll(eventId);
    }, success);
    if (result.ok) show(result.value);
    return result.ok;
  };

  useEffect(() => {
    void run(() => fetchAll(selected)).then((result) => {
      if (result.ok) show(result.value);
    });
  }, [fetchAll, selected, run]);

  async function create(event: FormEvent) {
    event.preventDefault();
    const ok = await act(
      () =>
        opsApi.createLiveEvent(token, {
          title: title.trim(),
          description: description.trim(),
          startsAt: new Date(startsAt).toISOString(),
          durationMinutes: Number(duration),
          capacity: Number(capacity),
        }),
      'Event created. Members see it once live events are switched on.',
    );
    if (ok) {
      setTitle('');
      setDescription('');
      setStartsAt('');
    }
  }

  return (
    <AdminPageShell
      title="Live events"
      intro="Hosted video meetups of up to 20 members. Events are never recorded; you can mute or remove participants and review reports."
      error={error}
      notice={notice}
      testId="events"
    >
      <Section title="Create an event" testId="events-create">
        <form className="space-y-3" onSubmit={(e) => void create(e)}>
          <label className={labelClass}>
            <span>Title</span>
            <Input data-testid="event-title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className={labelClass}>
            <span>Description (shown to members)</span>
            <Textarea data-testid="event-description" value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-3">
            <label className={labelClass}>
              <span>Starts at</span>
              <Input data-testid="event-starts" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
            </label>
            <label className={labelClass}>
              <span>Minutes</span>
              <Input data-testid="event-duration" type="number" min={15} max={240} value={duration} onChange={(e) => setDuration(e.target.value)} />
            </label>
            <label className={labelClass}>
              <span>Capacity (2 to 20)</span>
              <Input data-testid="event-capacity" type="number" min={2} max={20} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
            </label>
          </div>
          <Button type="submit" data-testid="event-create" disabled={busy || title.trim().length < 3 || !startsAt}>
            Create event
          </Button>
        </form>
      </Section>

      <Section title="Events" testId="events-list">
        {events && events.length > 0 ? (
          <ul className="space-y-2">
            {events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-neutral-800 p-3" data-testid="event-row">
                <span className="text-sm">
                  <strong>{e.title}</strong> · {when(e.startsAt)} · {e.status} · {e.registered}/{e.capacity} registered
                  {e.reports > 0 ? ` · ${e.reports} report${e.reports === 1 ? '' : 's'}` : ''}
                </span>
                <Button size="sm" variant="outline" data-testid="event-open" onClick={() => setSelected(e.id)}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-neutral-400">No events yet.</p>
        )}
      </Section>

      {detail ? (
        <Section title={`Event: ${detail.event.title}`} testId="event-detail">
          <p className="text-sm text-neutral-300">
            {when(detail.event.startsAt)} · {detail.event.durationMinutes} min · status {detail.event.status}
          </p>
          {detail.event.status === 'scheduled' ? (
            <Button size="sm" variant="outline" disabled={busy} data-testid="event-cancel" onClick={() => void act(() => opsApi.setLiveEventStatus(token, detail.event.id, 'cancelled'), 'Event cancelled.')}>
              Cancel event
            </Button>
          ) : null}

          <h3 className="pt-2 font-semibold">Participants</h3>
          <ul className="space-y-2">
            {detail.participants.map((p) => (
              <li key={p.userId} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-neutral-800 p-3 text-sm" data-testid="event-participant">
                <span>
                  {p.name} · {p.profileRef ?? '-'} · <span data-testid="event-participant-status">{p.status}</span>
                  {p.muted ? ' · muted' : ''}
                </span>
                {p.status === 'registered' ? (
                  <span className="flex gap-2">
                    <Button size="sm" variant="outline" disabled={busy} data-testid="event-mute" onClick={() => void act(() => opsApi.moderateParticipant(token, detail.event.id, p.userId, p.muted ? 'unmute' : 'mute'), p.muted ? 'Participant can speak again.' : 'Participant muted.')}>
                      {p.muted ? 'Unmute' : 'Mute'}
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy} data-testid="event-remove" onClick={() => void act(() => opsApi.moderateParticipant(token, detail.event.id, p.userId, 'remove'), 'Participant removed.')}>
                      Remove
                    </Button>
                  </span>
                ) : null}
              </li>
            ))}
            {detail.participants.length === 0 ? <li className="text-sm text-neutral-400">Nobody has registered yet.</li> : null}
          </ul>

          <h3 className="pt-2 font-semibold">Reports from this event</h3>
          <ul className="space-y-2">
            {detail.reports.map((r) => (
              <li key={r.id} className="rounded-md border border-neutral-800 p-3 text-sm" data-testid="event-report">
                {r.reasonCode} · {r.priority} · {r.status} · about {r.targetProfileRef ?? '-'}
                {r.details ? <p className="text-neutral-300">{r.details}</p> : null}
              </li>
            ))}
            {detail.reports.length === 0 ? <li className="text-sm text-neutral-400">No reports.</li> : null}
          </ul>
        </Section>
      ) : null}
    </AdminPageShell>
  );
}
