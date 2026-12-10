import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { describeError } from '../errors/messages';
import type { IncomingCall, ReportReason, RoomToken, VideoCall } from '../types';
import { RoomOverlay } from './RoomOverlay';
import { Button } from './ui/button';

export const START_CALL_EVENT = 'dhobi:start-call';
export interface StartCallDetail {
  conversationId: string;
  mode: 'video' | 'audio';
  name: string;
}

type Session = { call: VideoCall; room: RoomToken | null; name: string };
const POLL_MS = 4000;
const REASONS: Array<[ReportReason, string]> = [
  ['harassment', 'Harassment or abuse'],
  ['inappropriatePhoto', 'Inappropriate behaviour or images'],
  ['scam', 'Scam or asking for money'],
  ['fakeProfile', 'Fake profile'],
  ['underage', 'Under 18'],
  ['other', 'Something else'],
];

/**
 * Lives for the whole signed-in session: shows the consent prompt for an incoming call (never auto-answers), starts
 * outgoing calls asked for by the chat screen, and runs the in-call screen. Does nothing while video calls are off.
 */
export function CallHost({ token }: { token: string }) {
  const [enabled, setEnabled] = useState(false);
  const [incoming, setIncoming] = useState<IncomingCall | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const [reason, setReason] = useState<ReportReason>('harassment');
  const [details, setDetails] = useState('');
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  useEffect(() => {
    let live = true;
    api.videoStatus(token).then(
      (status) => live && setEnabled(status.enabled),
      () => live && setEnabled(false),
    );
    return () => {
      live = false;
    };
  }, [token]);

  // Poll for a call ringing for me; stop while I am already in one.
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const tick = () => {
      if (document.hidden || sessionRef.current) return;
      api.incomingCalls(token).then(
        (res) => live && setIncoming(res.items[0] ?? null),
        () => undefined,
      );
    };
    tick();
    const timer = window.setInterval(tick, POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [enabled, token]);

  // While my outgoing call rings, wait for the answer.
  const outgoingRinging = session?.call.status === 'ringing' && session.call.direction === 'outgoing' ? session.call.id : null;
  useEffect(() => {
    if (!outgoingRinging) return;
    const timer = window.setInterval(() => {
      api.getCall(token, outgoingRinging).then(
        (call) => {
          if (call.status === 'ringing') return;
          if (call.status === 'active') {
            setSession((current) => (current ? { ...current, call } : current));
            return;
          }
          setNotice(call.status === 'declined' ? 'They declined the call.' : call.status === 'missed' ? 'They did not answer.' : 'The call ended.');
          setSession(null);
        },
        () => undefined,
      );
    }, 2000);
    return () => window.clearInterval(timer);
  }, [outgoingRinging, token]);

  // While a call is live, notice when the other person hangs up (or a block or report ends it).
  const activeId = session?.call.status === 'active' ? session.call.id : null;
  useEffect(() => {
    if (!activeId) return;
    const timer = window.setInterval(() => {
      api.getCall(token, activeId).then(
        (call) => {
          if (call.status === 'active') return;
          setNotice('The call has ended.');
          setSession(null);
          setReporting(false);
        },
        () => undefined,
      );
    }, 3000);
    return () => window.clearInterval(timer);
  }, [activeId, token]);

  useEffect(() => {
    if (!enabled) return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<StartCallDetail>).detail;
      setNotice(null);
      api.startCall(token, detail.conversationId, detail.mode).then(
        ({ call, room }) => setSession({ call, room, name: detail.name }),
        (error) => setNotice(describeError(error, 'generic').message),
      );
    };
    window.addEventListener(START_CALL_EVENT, handler);
    return () => window.removeEventListener(START_CALL_EVENT, handler);
  }, [enabled, token]);

  const answer = useCallback(
    async (accept: boolean) => {
      if (!incoming) return;
      const current = incoming;
      setIncoming(null);
      setNotice(null);
      try {
        const result = await api.answerCall(token, current.id, accept);
        if (accept && 'room' in result) setSession({ call: result.call, room: result.room, name: current.caller.firstName });
      } catch (error) {
        setNotice(describeError(error, 'generic').message);
      }
    },
    [incoming, token],
  );

  const leave = useCallback(() => {
    const current = sessionRef.current;
    setSession(null);
    setReporting(false);
    if (current) void api.endCall(token, current.call.id, current.call.status === 'ringing').catch(() => undefined);
  }, [token]);

  async function submitReport() {
    if (!session) return;
    try {
      await api.reportCall(token, session.call.id, { reasonCode: reason, ...(details.trim() ? { details: details.trim() } : {}) });
      setNotice('Thank you. Your report has been sent to our safety team and the call has ended.');
    } catch (error) {
      setNotice(describeError(error, 'generic').message);
    }
    setSession(null);
    setReporting(false);
    setDetails('');
  }

  if (!enabled) return null;
  const inCall = session && session.call.status === 'active' && session.room;

  return (
    <>
      {notice ? (
        <p role="status" data-testid="call-notice" className="fixed bottom-4 left-1/2 z-40 -translate-x-1/2 rounded-xl bg-brand-charcoal px-4 py-2 text-sm text-white shadow-soft">
          {notice}{' '}
          <button type="button" className="underline" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </p>
      ) : null}

      {incoming && !session ? (
        <div role="alertdialog" aria-modal="true" aria-labelledby="incoming-title" data-testid="incoming-call" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 text-center shadow-soft">
            <h2 id="incoming-title" className="font-serif text-xl font-bold">
              {incoming.caller.firstName} is {incoming.mode === 'video' ? 'video calling' : 'calling'} you
            </h2>
            <p className="text-sm text-brand-muted">Nothing is recorded. You can end the call or report at any time.</p>
            <div className="flex justify-center gap-3">
              <Button type="button" variant="outline" data-testid="call-decline" onClick={() => void answer(false)}>
                Decline
              </Button>
              <Button type="button" data-testid="call-accept" onClick={() => void answer(true)}>
                Accept
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {session && session.call.status === 'ringing' ? (
        <div role="dialog" aria-modal="true" aria-label="Calling" data-testid="outgoing-call" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 text-center shadow-soft">
            <h2 className="font-serif text-xl font-bold">Calling {session.name}…</h2>
            <p className="text-sm text-brand-muted">They need to accept before the call starts.</p>
            <Button type="button" variant="outline" data-testid="call-cancel" onClick={leave}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {inCall && session.room ? (
        <RoomOverlay
          title={`Call with ${session.name}`}
          room={session.room}
          video={session.call.mode === 'video'}
          refresh={() => api.callToken(token, session.call.id)}
          onLeave={leave}
          onReport={() => setReporting(true)}
        />
      ) : null}

      {reporting ? (
        <div role="dialog" aria-modal="true" aria-labelledby="call-report-title" data-testid="call-report-dialog" className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 px-4">
          <div className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 text-brand-charcoal shadow-soft">
            <h2 id="call-report-title" className="font-serif text-xl font-bold">
              Report this call
            </h2>
            <label className="block text-sm font-medium">
              Reason
              <select data-testid="call-report-reason" className="mt-1 w-full rounded-lg border border-brand-border p-2" value={reason} onChange={(event) => setReason(event.target.value as ReportReason)}>
                {REASONS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-medium">
              Details (optional)
              <textarea className="mt-1 w-full rounded-lg border border-brand-border p-2" rows={3} maxLength={1000} value={details} onChange={(event) => setDetails(event.target.value)} />
            </label>
            <p className="text-xs text-brand-muted">The call ends now and our safety team reviews it with the call details. Calls are not recorded.</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setReporting(false)}>
                Back to call
              </Button>
              <Button type="button" data-testid="call-report-submit" onClick={() => void submitReport()}>
                Report and end call
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
