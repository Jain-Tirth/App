import { useCallback, useEffect, useState } from 'react';
import { opsApi } from '../api';
import { AdminPageShell, Section, labelClass, selectClass, when } from '../components/AdminPageShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { useAdminAction } from '../lib/useAdminAction';
import { BROADCAST_SEGMENTS, type BroadcastSegment, type BroadcastSummary } from '../opsTypes';

const SEGMENT_LABEL: Record<BroadcastSegment, string> = {
  all: 'Every active member',
  prime: 'Prime members only',
  free: 'Free members only',
};

/** Announcements to members, delivered in the app, by push and by email (no SMS). Each member gets one copy. */
export function BroadcastsPage({ token }: { token: string }) {
  const { busy, error, notice, run } = useAdminAction();
  const [items, setItems] = useState<BroadcastSummary[] | null>(null);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [segment, setSegment] = useState<BroadcastSegment>('all');
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    const result = await run(() => opsApi.broadcasts(token));
    if (result.ok) setItems(result.value.items);
  }, [run, token]);

  useEffect(() => {
    void load();
  }, [load]);

  const ready = title.trim().length >= 3 && message.trim().length >= 3;

  async function send() {
    const result = await run(
      () => opsApi.sendBroadcast(token, { title: title.trim(), message: message.trim(), segment }),
      'Announcement queued. Delivery runs in the background; refresh to follow it.',
    );
    setConfirming(false);
    if (!result.ok) return;
    setItems((current) => [result.value, ...(current ?? [])]);
    setTitle('');
    setMessage('');
  }

  return (
    <AdminPageShell
      title="Announcements"
      intro="Send one message to many members. It arrives in the app, by push and by email; members' quiet hours still apply to push."
      error={error}
      notice={notice}
      testId="broadcasts"
    >
      <Section title="New announcement" testId="broadcast-form">
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) setConfirming(true);
          }}
        >
          <label className={labelClass}>
            Title
            <Input data-testid="broadcast-title" value={title} maxLength={100} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <label className={labelClass}>
            Message
            <Textarea data-testid="broadcast-message" value={message} maxLength={1000} rows={4} onChange={(event) => setMessage(event.target.value)} />
          </label>
          <p className="text-xs text-neutral-300">{1000 - message.length} characters remaining</p>
          <label className={labelClass}>
            Audience
            <select data-testid="broadcast-segment" className={`${selectClass} block`} value={segment} onChange={(event) => setSegment(event.target.value as BroadcastSegment)}>
              {BROADCAST_SEGMENTS.map((value) => (
                <option key={value} value={value}>
                  {SEGMENT_LABEL[value]}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" data-testid="broadcast-send" disabled={busy || !ready}>
            Send announcement
          </Button>
        </form>
      </Section>

      <Section title="Sent announcements" testId="broadcast-list">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void load()}>
          Refresh
        </Button>
        {items === null ? null : items.length === 0 ? (
          <p className="text-sm text-neutral-300">Nothing sent yet.</p>
        ) : (
          <Table scrollLabel="Sent announcements">
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Audience</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Sent / members</TableHead>
                <TableHead>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id} data-testid="broadcast-row">
                  <TableCell>{item.title}</TableCell>
                  <TableCell>{SEGMENT_LABEL[item.segment] ?? item.segment}</TableCell>
                  <TableCell>{item.status}</TableCell>
                  <TableCell>
                    {item.sentCount ?? 0} / {item.recipientCount}
                    {item.failedCount ? ` (${item.failedCount} failed)` : ''}
                  </TableCell>
                  <TableCell title={item.createdAt}>{when(item.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>

      {confirming ? (
        <ConfirmDialog
          testId="broadcast-dialog"
          title="Send this announcement?"
          confirmLabel="Yes, send it"
          busyLabel="Sending..."
          busy={busy}
          onConfirm={() => void send()}
          onClose={() => setConfirming(false)}
        >
          <p>
            To: <strong>{SEGMENT_LABEL[segment]}</strong>
          </p>
          <p>It cannot be recalled once sent.</p>
        </ConfirmDialog>
      ) : null}
    </AdminPageShell>
  );
}
