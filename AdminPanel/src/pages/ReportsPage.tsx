import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { opsApi } from '../api';
import { AdminPageShell, Section, labelClass, selectClass, when } from '../components/AdminPageShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { useAdminAction } from '../lib/useAdminAction';
import { REPORT_STATUSES, type ModerationStep, type ReportDetail, type ReportQueue, type ReportStatus } from '../opsTypes';

const NOTE_MIN = 5;

const STEP_LABEL: Record<ModerationStep['action'], string> = {
  autoHide: 'Hidden automatically',
  unhide: 'Shown again',
  reportUpheld: 'Report upheld',
  reportDismissed: 'Report dismissed',
};

/** Member reports, most urgent first. A member reported by enough different people is already hidden from others. */
export function ReportsPage({ token }: { token: string }) {
  const { busy, error, run } = useAdminAction();
  const [status, setStatus] = useState<ReportStatus>('open');
  const [queue, setQueue] = useState<ReportQueue | null>(null);

  const load = useCallback(async () => {
    const result = await run(() => opsApi.reports(token, status));
    if (result.ok) setQueue(result.value);
  }, [run, status, token]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <AdminPageShell
      title="Reports"
      intro={
        queue
          ? `Reports from members, most urgent first. A member reported by ${queue.threshold} different people within ${queue.windowDays} days is hidden from other members until you decide.`
          : 'Reports from members, most urgent first.'
      }
      error={error}
      testId="reports"
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className={labelClass}>
          Status
          <select data-testid="reports-status" className={`${selectClass} block`} value={status} onChange={(event) => setStatus(event.target.value as ReportStatus)}>
            {REPORT_STATUSES.map((value) => (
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
      {queue === null ? null : queue.items.length === 0 ? (
        <p className="text-sm text-neutral-300" data-testid="reports-empty">
          No reports here.
        </p>
      ) : (
        <Table scrollLabel="Reports" data-testid="reports-table">
          <TableHeader>
            <TableRow>
              <TableHead>Reason</TableHead>
              <TableHead>Member reported</TableHead>
              <TableHead>Reporters</TableHead>
              <TableHead>Filed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {queue.items.map((report) => (
              <TableRow key={report.id} data-testid="report-row">
                <TableCell>
                  <Link className="underline-offset-4 hover:underline" to={`/reports/${report.id}`}>
                    {report.reasonCode}
                  </Link>
                  <Badge variant={report.priority === 'medium' ? 'outline' : 'approved'} className="ml-2">
                    {report.priority}
                  </Badge>
                </TableCell>
                <TableCell>
                  {report.targetFirstName ?? 'Deleted member'}
                  {report.hiddenForReportsAt ? (
                    <Badge variant="pending" className="ml-2">
                      Hidden
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell>
                  {report.standingReporters} of {queue.threshold}
                </TableCell>
                <TableCell title={report.createdAt}>{when(report.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </AdminPageShell>
  );
}

type Pending = { kind: 'upheld' | 'dismissed' } | { kind: 'unhide' };

/** One report: what was said (the snapshot taken when it was filed), what has been done, and the decision. */
export function ReportDetailPage({ token }: { token: string }) {
  const { reportId = '' } = useParams();
  const { busy, error, notice, run } = useAdminAction();
  const [report, setReport] = useState<ReportDetail | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    const result = await run(() => opsApi.report(token, reportId));
    if (result.ok) setReport(result.value);
  }, [reportId, run, token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function confirm() {
    if (!pending || !report) return;
    const text = note.trim();
    const result =
      pending.kind === 'unhide'
        ? await run(() => opsApi.unhideMember(token, report.targetUserId ?? '', text), 'The member is shown to others again.')
        : await run(
            () => opsApi.resolveReport(token, report.id, pending.kind as 'upheld' | 'dismissed', text),
            pending.kind === 'upheld' ? 'Report upheld.' : 'Report dismissed.',
          );
    setPending(null);
    setNote('');
    if (!result.ok) return;
    const fresh = await opsApi.report(token, report.id).catch(() => null);
    if (fresh) setReport(fresh);
  }

  const messages = report?.evidence.messages ?? [];

  return (
    <AdminPageShell
      title={report ? `Report: ${report.reasonCode}` : 'Report'}
      intro="Read what was said before deciding. Upholding keeps any hide in place; use the profile tools for further action. Dismissing can show the member again."
      error={error}
      notice={notice}
      testId="report"
      width="narrow"
    >
      <Link to="/reports" className="text-sm text-neutral-300 underline-offset-4 hover:underline">
        Back to reports
      </Link>
      {report ? (
        <>
          <p className="text-sm text-neutral-300" data-testid="report-summary">
            {report.priority} · {report.status} · filed {when(report.createdAt)} · about {report.targetFirstName ?? 'a deleted member'}
            {report.hiddenForReportsAt ? ` · hidden since ${when(report.hiddenForReportsAt)}` : ''}
          </p>
          {report.details ? (
            <Section title="What the reporter wrote">
              <p className="whitespace-pre-wrap break-words text-sm">{report.details}</p>
            </Section>
          ) : null}
          <Section title="Messages at the time of the report" testId="report-evidence">
            {messages.length === 0 ? <p className="text-sm text-neutral-300">No messages were captured.</p> : null}
            <ol className="space-y-2">
              {messages.map((message) => (
                <li key={message.id} data-testid="evidence-message" className="rounded-md border border-neutral-800 p-3 text-sm">
                  <p className="mb-1 text-xs text-neutral-300">
                    {message.senderId === report.targetUserId ? 'Reported member' : message.senderId === report.reporterId ? 'Reporter' : 'Other'} · {when(message.createdAt)}
                    {message.deletedAt ? ' · deleted by the sender later' : ''}
                  </p>
                  <p className="whitespace-pre-wrap break-words">{message.text ?? '(no text)'}</p>
                </li>
              ))}
            </ol>
          </Section>
          <Section title="What has been done" testId="report-history">
            {report.history.length === 0 ? <p className="text-sm text-neutral-300">Nothing yet.</p> : null}
            <ul className="space-y-1 text-sm">
              {report.history.map((step, index) => (
                <li key={`${step.createdAt}-${index}`}>
                  {when(step.createdAt)}: {STEP_LABEL[step.action]} {step.actorId ? 'by an admin' : 'by the system'}
                  {step.note ? ` (${step.note})` : ''}
                </li>
              ))}
            </ul>
          </Section>
          <div className="flex flex-wrap gap-3">
            {report.status === 'open' ? (
              <>
                <Button type="button" data-testid="report-uphold" disabled={busy} onClick={() => setPending({ kind: 'upheld' })}>
                  Uphold
                </Button>
                <Button type="button" variant="outline" data-testid="report-dismiss" disabled={busy} onClick={() => setPending({ kind: 'dismissed' })}>
                  Dismiss
                </Button>
              </>
            ) : (
              <p className="text-sm text-neutral-300">Decided{report.resolutionNote ? `: ${report.resolutionNote}` : '.'}</p>
            )}
            {report.hiddenForReportsAt && report.targetUserId ? (
              <Button type="button" variant="outline" data-testid="report-unhide" disabled={busy} onClick={() => setPending({ kind: 'unhide' })}>
                Show this member again
              </Button>
            ) : null}
          </div>
        </>
      ) : null}

      {pending ? (
        <ConfirmDialog
          testId="report-dialog"
          title={pending.kind === 'upheld' ? 'Uphold this report?' : pending.kind === 'dismissed' ? 'Dismiss this report?' : 'Show this member to others again?'}
          confirmLabel="Confirm"
          busyLabel="Saving..."
          busy={busy}
          confirmDisabled={note.trim().length < NOTE_MIN}
          onConfirm={() => void confirm()}
          onClose={() => {
            setPending(null);
            setNote('');
          }}
        >
          <label className={labelClass}>
            Note (kept in the audit log, at least {NOTE_MIN} characters)
            <Textarea data-testid="report-note" value={note} maxLength={1000} rows={3} onChange={(event) => setNote(event.target.value)} />
          </label>
        </ConfirmDialog>
      ) : null}
    </AdminPageShell>
  );
}
