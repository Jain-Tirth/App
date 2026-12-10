import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { opsApi } from '../api';
import { AdminPageShell, Section, labelClass, selectClass, when } from '../components/AdminPageShell';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { useAdminAction } from '../lib/useAdminAction';
import { TICKET_STATUSES, type TicketDetail, type TicketStatus, type TicketSummary } from '../opsTypes';

const REPLY_MAX = 4000;

/** The support queue: priority (Prime) tickets first, then the longest waiting. */
export function SupportQueuePage({ token }: { token: string }) {
  const { busy, error, run } = useAdminAction();
  const [status, setStatus] = useState<TicketStatus | ''>('open');
  const [tickets, setTickets] = useState<TicketSummary[] | null>(null);

  const load = useCallback(async () => {
    const result = await run(() => opsApi.tickets(token, status || undefined));
    if (result.ok) setTickets(result.value.items);
  }, [run, status, token]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <AdminPageShell title="Support queue" intro="Member questions, Prime members first, then the ticket that has waited longest." error={error} testId="support-queue">
      <div className="flex flex-wrap items-end gap-3">
        <label className={labelClass}>
          Status
          <select data-testid="support-status-filter" className={`${selectClass} block`} value={status} onChange={(event) => setStatus(event.target.value as TicketStatus | '')}>
            <option value="">All</option>
            {TICKET_STATUSES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void load()}>
          Refresh
        </Button>
      </div>
      {tickets === null ? (
        <p className="text-sm text-neutral-300">Loading...</p>
      ) : tickets.length === 0 ? (
        <p className="text-sm text-neutral-300" data-testid="support-empty">
          No tickets here.
        </p>
      ) : (
        <Table scrollLabel="Support tickets" data-testid="support-table">
          <TableHeader>
            <TableRow>
              <TableHead>Subject</TableHead>
              <TableHead>Member</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Updated</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tickets.map((ticket) => (
              <TableRow key={ticket.id} data-testid="support-row">
                <TableCell>
                  <Link className="underline-offset-4 hover:underline" to={`/support/${ticket.id}`}>
                    {ticket.subject}
                  </Link>
                  {ticket.priority ? (
                    <Badge variant="approved" className="ml-2">
                      Priority
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell>{ticket.memberFirstName || '-'}</TableCell>
                <TableCell>{ticket.category}</TableCell>
                <TableCell>{ticket.status}</TableCell>
                <TableCell title={ticket.updatedAt}>{when(ticket.updatedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </AdminPageShell>
  );
}

/** One ticket: the conversation, a reply box, and the status. A team reply moves the ticket to pending. */
export function SupportTicketPage({ token }: { token: string }) {
  const { ticketId = '' } = useParams();
  const { busy, error, notice, run } = useAdminAction();
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [reply, setReply] = useState('');

  const load = useCallback(async () => {
    const result = await run(() => opsApi.ticket(token, ticketId));
    if (result.ok) setTicket(result.value);
  }, [run, ticketId, token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function sendReply() {
    const message = reply.trim();
    const result = await run(() => opsApi.replyToTicket(token, ticketId, message), 'Reply sent. The member is notified.');
    if (!result.ok) return;
    setReply('');
    const fresh = await opsApi.ticket(token, ticketId).catch(() => null);
    if (fresh) setTicket(fresh);
  }

  async function changeStatus(next: TicketStatus) {
    const result = await run(() => opsApi.setTicketStatus(token, ticketId, next), `Ticket marked ${next}.`);
    if (result.ok) setTicket((current) => (current ? { ...current, status: result.value.status } : current));
  }

  const closed = ticket?.status === 'closed';

  return (
    <AdminPageShell title={ticket?.subject ?? 'Support ticket'} intro="Reply in plain words; the member sees your reply in the app and by email." error={error} notice={notice} testId="support-ticket" width="narrow">
      <Link to="/support" className="text-sm text-neutral-300 underline-offset-4 hover:underline">
        Back to the queue
      </Link>
      {ticket ? (
        <>
          <p className="text-sm text-neutral-300">
            {ticket.category} · opened {when(ticket.createdAt)}
            {ticket.priority ? ' · priority' : ''}
          </p>
          <label className={labelClass}>
            Status
            <select
              data-testid="ticket-status"
              className={`${selectClass} block`}
              value={ticket.status}
              disabled={busy}
              onChange={(event) => void changeStatus(event.target.value as TicketStatus)}
            >
              {TICKET_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <Section title="Conversation" testId="ticket-thread">
            <ol className="space-y-3">
              {ticket.messages.map((message) => (
                <li key={message.id} data-testid="ticket-message" className={`rounded-md border p-3 text-sm ${message.authorKind === 'admin' ? 'border-neutral-600 bg-neutral-900' : 'border-neutral-800'}`}>
                  <p className="mb-1 text-xs text-neutral-300">
                    {message.authorKind === 'admin' ? 'Team' : 'Member'} · {when(message.createdAt)}
                  </p>
                  <p className="whitespace-pre-wrap break-words">{message.body}</p>
                </li>
              ))}
            </ol>
          </Section>
          {closed ? (
            <p className="text-sm text-neutral-300">This ticket is closed. Set it back to open to reply.</p>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (reply.trim()) void sendReply();
              }}
            >
              <label className={labelClass}>
                Reply
                <Textarea data-testid="ticket-reply" value={reply} maxLength={REPLY_MAX} rows={4} onChange={(event) => setReply(event.target.value)} />
              </label>
              <Button type="submit" data-testid="ticket-reply-send" disabled={busy || reply.trim() === ''}>
                Send reply
              </Button>
            </form>
          )}
        </>
      ) : (
        <p className="text-sm text-neutral-300">{error ? '' : 'Loading...'}</p>
      )}
    </AdminPageShell>
  );
}
