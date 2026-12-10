import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { describeError, type FriendlyError } from '../errors/messages';
import { formatMessageTime } from '../lib/chat';
import { CATEGORY_CHOICES, categoryLabel, statusText } from '../lib/support';
import type { SupportMessage, SupportTicket, TicketCategory } from '../types';

const field = 'w-full rounded-lg border border-brand-border bg-white px-3 py-2 text-sm';

function Shell({ title, back, children }: { title: string; back: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-2xl space-y-5 px-4 py-8 sm:px-6">
        <Link to={back} className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">{title}</h1>
        {children}
      </main>
    </div>
  );
}

/** Help: the member's requests and a form to start a new one. */
export function SupportListPage({ token }: { token: string }) {
  const navigate = useNavigate();
  const [items, setItems] = useState<SupportTicket[] | null>(null);
  const [category, setCategory] = useState<TicketCategory>('account');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FriendlyError | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await api.listTickets(token)).items);
    } catch (err) {
      setError(describeError(err, 'support'));
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const ticket = await api.createTicket(token, { category, subject: subject.trim(), message: message.trim() });
      navigate(`/support/${ticket.id}`);
    } catch (err) {
      setError(describeError(err, 'support'));
      setBusy(false);
    }
  }

  return (
    <Shell title="Help and support" back="/app">
      <div aria-live="polite">
        <ErrorNotice error={error} testId="support-error" />
      </div>
      <form onSubmit={(e) => void submit(e)} className="space-y-3 rounded-2xl border border-brand-border bg-white p-4" data-testid="support-form">
        <h2 className="font-serif text-xl font-bold">Ask us something</h2>
        <label className="block space-y-1 text-sm">
          <span className="font-semibold">What is it about?</span>
          <select className={field} value={category} onChange={(e) => setCategory(e.target.value as TicketCategory)}>
            {CATEGORY_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-semibold">Subject</span>
          <input className={field} value={subject} maxLength={120} onChange={(e) => setSubject(e.target.value)} />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-semibold">What happened?</span>
          <textarea className={field} rows={5} value={message} maxLength={4000} onChange={(e) => setMessage(e.target.value)} />
        </label>
        <p className="text-xs text-brand-muted">Please do not send passwords, OTP codes or card numbers. We will never ask for them.</p>
        <Button type="submit" disabled={busy || subject.trim().length < 3 || message.trim().length < 5}>
          {busy ? 'Sending...' : 'Send'}
        </Button>
      </form>

      <section aria-labelledby="mine-heading" className="space-y-2">
        <h2 id="mine-heading" className="font-serif text-xl font-bold">
          Your requests
        </h2>
        {items === null && !error ? (
          <p role="status" className="text-sm text-brand-muted">
            Loading...
          </p>
        ) : null}
        {items && items.length === 0 ? (
          <p data-testid="support-empty" className="text-sm text-brand-muted">
            You have not sent any requests.
          </p>
        ) : null}
        <ul className="space-y-2">
          {items?.map((ticket) => (
            <li key={ticket.id}>
              <Link to={`/support/${ticket.id}`} data-testid="support-row" className="block rounded-2xl border border-brand-border bg-white p-4 hover:bg-brand-primary-soft/30">
                <span className="block font-semibold">{ticket.subject}</span>
                <span className="block text-sm text-brand-muted">
                  {categoryLabel(ticket.category)} · {statusText(ticket.status)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </Shell>
  );
}

export function SupportThreadPage({ token }: { token: string }) {
  const { ticketId = '' } = useParams();
  const [ticket, setTicket] = useState<(SupportTicket & { messages: SupportMessage[] }) | null>(null);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FriendlyError | null>(null);

  const load = useCallback(async () => {
    try {
      setTicket(await api.getTicket(token, ticketId));
    } catch (err) {
      setError(describeError(err, 'support'));
    }
  }, [token, ticketId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !reply.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.replyTicket(token, ticketId, reply.trim());
      setReply('');
      await load();
    } catch (err) {
      setError(describeError(err, 'support'));
    } finally {
      setBusy(false);
    }
  }

  async function close() {
    setBusy(true);
    setError(null);
    try {
      await api.closeTicket(token, ticketId);
      await load();
    } catch (err) {
      setError(describeError(err, 'support'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell title={ticket?.subject ?? 'Support request'} back="/support">
      <div aria-live="polite">
        <ErrorNotice error={error} testId="support-error" />
      </div>
      {ticket ? (
        <>
          <p data-testid="support-status" className="text-sm text-brand-muted">
            {categoryLabel(ticket.category)} · {statusText(ticket.status)}
          </p>
          <ul className="space-y-3" data-testid="support-messages">
            {ticket.messages.map((m) => (
              <li
                key={m.id}
                data-testid={m.authorKind === 'admin' ? 'support-team-message' : 'support-my-message'}
                className={`max-w-[90%] rounded-2xl border border-brand-border p-3 text-sm ${m.authorKind === 'admin' ? 'bg-brand-primary-soft/40' : 'ml-auto bg-white'}`}
              >
                <p className="mb-1 text-xs font-semibold text-brand-muted">
                  {m.authorKind === 'admin' ? 'Our team' : 'You'} · {formatMessageTime(m.createdAt)}
                </p>
                <p className="whitespace-pre-wrap">{m.body}</p>
              </li>
            ))}
          </ul>
          {ticket.status !== 'closed' ? (
            <form onSubmit={(e) => void send(e)} className="space-y-2">
              <label className="block space-y-1 text-sm">
                <span className="font-semibold">Your reply</span>
                <textarea className={field} rows={3} maxLength={4000} value={reply} onChange={(e) => setReply(e.target.value)} />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={busy || !reply.trim()}>
                  Send reply
                </Button>
                <Button type="button" variant="outline" onClick={() => void close()} disabled={busy}>
                  Close this request
                </Button>
              </div>
            </form>
          ) : (
            <p className="text-sm text-brand-muted">This request is closed. You can start a new one from the help page.</p>
          )}
        </>
      ) : !error ? (
        <p role="status" className="text-sm text-brand-muted">
          Loading...
        </p>
      ) : null}
    </Shell>
  );
}
