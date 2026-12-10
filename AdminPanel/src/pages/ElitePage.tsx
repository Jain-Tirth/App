import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { opsApi } from '../api';
import { AdminPageShell, Section, labelClass, selectClass, when } from '../components/AdminPageShell';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { useAdminAction } from '../lib/useAdminAction';
import type { EliteClientDetail, EliteClientRow } from '../opsTypes';

const INTRO_LABEL: Record<string, string> = {
  awaitingClient: 'Waiting for the client',
  awaitingCandidate: 'Waiting for the candidate',
  introduced: 'Introduced',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
};
const MODE_LABEL: Record<string, string> = { phone: 'Phone', video: 'Video', in_person: 'In person' };

/** Relationship-manager workspace: Elite clients, curated introductions (both members must accept) and meetings. */
export function ElitePage({ token }: { token: string }) {
  const { busy, error, notice, run } = useAdminAction();
  const [scope, setScope] = useState<'mine' | 'all'>('all');
  const [clients, setClients] = useState<EliteClientRow[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<EliteClientDetail | null>(null);
  const [enrolRef, setEnrolRef] = useState('');
  const [candidateRef, setCandidateRef] = useState('');
  const [note, setNote] = useState('');
  const [meetAt, setMeetAt] = useState('');
  const [meetMode, setMeetMode] = useState('video');
  const [meetAgenda, setMeetAgenda] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});

  const fetchAll = useCallback(
    async (userId: string | null) => {
      const list = await opsApi.eliteClients(token, scope);
      const one = userId ? await opsApi.eliteClient(token, userId) : null;
      return { list, one };
    },
    [token, scope],
  );
  const show = ({ list, one }: Awaited<ReturnType<typeof fetchAll>>) => {
    setClients(list.items);
    setDetail(one);
    if (one) setNotes(Object.fromEntries(one.meetings.map((m) => [m.id, m.notes])));
  };
  // Each action reloads inside itself: the shared hook allows one call at a time and clears the last notice.
  const act = async (action: () => Promise<unknown>, success: string, userId = selected) => {
    const result = await run(async () => {
      await action();
      return fetchAll(userId);
    }, success);
    if (result.ok) show(result.value);
    return result.ok;
  };

  useEffect(() => {
    void run(() => fetchAll(selected)).then((result) => {
      if (result.ok) show(result.value);
    });
  }, [fetchAll, selected]);

  async function enrol(event: FormEvent) {
    event.preventDefault();
    if (await act(() => opsApi.enrolElite(token, enrolRef.trim()), 'Member enrolled as an Elite client.')) setEnrolRef('');
  }

  async function propose(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    if (await act(() => opsApi.proposeIntro(token, selected, candidateRef.trim(), note.trim()), 'Introduction proposed. The client is asked first.')) {
      setCandidateRef('');
      setNote('');
    }
  }

  async function schedule(event: FormEvent) {
    event.preventDefault();
    if (!selected || !meetAt) return;
    const ok = await act(
      () =>
        opsApi.scheduleMeeting(token, selected, {
          scheduledAt: new Date(meetAt).toISOString(),
          mode: meetMode,
          durationMinutes: 30,
          agenda: meetAgenda.trim(),
        }),
      'Meeting scheduled.',
    );
    if (ok) {
      setMeetAt('');
      setMeetAgenda('');
    }
  }

  return (
    <AdminPageShell
      title="Elite clients"
      intro="Your relationship-manager workspace. Members see Elite only once it is switched on (pricing and RM staffing are pending)."
      error={error}
      notice={notice}
      testId="elite"
    >
      <Section title="Enrol a member" testId="elite-enrol">
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void enrol(e)}>
          <label className={labelClass}>
            <span>Profile ID</span>
            <Input data-testid="elite-enrol-ref" value={enrolRef} maxLength={40} onChange={(e) => setEnrolRef(e.target.value)} />
          </label>
          <Button type="submit" data-testid="elite-enrol-submit" disabled={busy || enrolRef.trim().length < 8}>
            Enrol
          </Button>
        </form>
      </Section>

      <Section title="Clients" testId="elite-clients">
        <label className={labelClass}>
          <span>Show</span>
          <select className={selectClass} value={scope} data-testid="elite-scope" onChange={(e) => setScope(e.target.value as 'mine' | 'all')}>
            <option value="all">All clients</option>
            <option value="mine">My clients</option>
          </select>
        </label>
        {clients && clients.length > 0 ? (
          <ul className="space-y-2">
            {clients.map((c) => (
              <li
                key={c.userId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-neutral-800 p-3"
                data-testid="elite-client-row"
              >
                <span className="text-sm">
                  <strong>{c.name}</strong> · {c.status} · RM {c.rmName ?? '-'} · {c.openIntroductions ?? 0} open, {c.introduced ?? 0} introduced
                  {c.nextMeetingAt ? ` · next meeting ${when(c.nextMeetingAt)}` : ''}
                </span>
                <Button size="sm" variant="outline" data-testid="elite-client-open" onClick={() => setSelected(c.userId)}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-neutral-400">No Elite clients yet.</p>
        )}
      </Section>

      {detail ? (
        <Section title={`Client: ${detail.client.name}`} testId="elite-detail">
          <p className="text-sm text-neutral-300">
            Profile {detail.client.profileRef ?? '-'} · status {detail.client.status} · since {when(detail.client.startedAt)}
          </p>
          <div className="flex flex-wrap gap-2">
            {(['active', 'paused', 'ended'] as const)
              .filter((s) => s !== detail.client.status)
              .map((s) => (
                <Button
                  key={s}
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  data-testid={`elite-status-${s}`}
                  onClick={() => void act(() => opsApi.setEliteStatus(token, detail.client.userId, s), `Client is now ${s}.`)}
                >
                  {s === 'active' ? 'Resume' : s === 'paused' ? 'Pause' : 'End service'}
                </Button>
              ))}
          </div>

          <h3 className="pt-2 font-semibold">Introductions</h3>
          <ul className="space-y-2">
            {detail.introductions.map((i) => (
              <li key={i.id} className="rounded-md border border-neutral-800 p-3 text-sm" data-testid="elite-intro-row">
                <strong>{i.candidateName}</strong> · <span data-testid="elite-intro-status">{INTRO_LABEL[i.status]}</span>
                {i.declinedBy ? ` by the ${i.declinedBy}` : ''}
                <p className="text-neutral-300">{i.note}</p>
              </li>
            ))}
          </ul>
          {detail.client.status === 'active' ? (
            <form className="space-y-2" onSubmit={(e) => void propose(e)}>
              <label className={labelClass}>
                <span>Candidate profile ID</span>
                <Input data-testid="elite-intro-ref" value={candidateRef} maxLength={40} onChange={(e) => setCandidateRef(e.target.value)} />
              </label>
              <label className={labelClass}>
                <span>Why they may suit each other (both members read this; no contact details)</span>
                <Textarea data-testid="elite-intro-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
              </label>
              <Button type="submit" data-testid="elite-intro-submit" disabled={busy || candidateRef.trim().length < 8 || note.trim().length < 10}>
                Propose introduction
              </Button>
            </form>
          ) : null}

          <h3 className="pt-2 font-semibold">Meetings</h3>
          <ul className="space-y-2">
            {detail.meetings.map((m) => (
              <li key={m.id} className="space-y-2 rounded-md border border-neutral-800 p-3 text-sm" data-testid="elite-meeting-row">
                <p>
                  {when(m.scheduledAt)} · {MODE_LABEL[m.mode]} · {m.durationMinutes} min · <span data-testid="elite-meeting-status">{m.status}</span>
                </p>
                {m.agenda ? <p className="text-neutral-300">Agenda: {m.agenda}</p> : null}
                <label className={labelClass}>
                  <span>Private notes (never shown to the member)</span>
                  <Textarea
                    data-testid="elite-meeting-notes"
                    value={notes[m.id] ?? ''}
                    maxLength={4000}
                    onChange={(e) => setNotes((n) => ({ ...n, [m.id]: e.target.value }))}
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    data-testid="elite-meeting-save"
                    onClick={() => void act(() => opsApi.updateMeeting(token, m.id, { notes: notes[m.id] ?? '' }), 'Notes saved.')}
                  >
                    Save notes
                  </Button>
                  {m.status === 'scheduled' ? (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        data-testid="elite-meeting-done"
                        onClick={() => void act(() => opsApi.updateMeeting(token, m.id, { status: 'done' }), 'Meeting marked done.')}
                      >
                        Mark done
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void act(() => opsApi.updateMeeting(token, m.id, { status: 'cancelled' }), 'Meeting cancelled.')}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          {detail.client.status === 'active' ? (
            <form className="space-y-2" onSubmit={(e) => void schedule(e)}>
              <label className={labelClass}>
                <span>When</span>
                <Input type="datetime-local" data-testid="elite-meeting-at" value={meetAt} onChange={(e) => setMeetAt(e.target.value)} />
              </label>
              <label className={labelClass}>
                <span>How</span>
                <select className={selectClass} value={meetMode} data-testid="elite-meeting-mode" onChange={(e) => setMeetMode(e.target.value)}>
                  <option value="video">Video</option>
                  <option value="phone">Phone</option>
                  <option value="in_person">In person</option>
                </select>
              </label>
              <label className={labelClass}>
                <span>Agenda (the client sees this)</span>
                <Input data-testid="elite-meeting-agenda" value={meetAgenda} maxLength={300} onChange={(e) => setMeetAgenda(e.target.value)} />
              </label>
              <Button type="submit" data-testid="elite-meeting-submit" disabled={busy || !meetAt}>
                Schedule meeting
              </Button>
            </form>
          ) : null}
        </Section>
      ) : null}
    </AdminPageShell>
  );
}
