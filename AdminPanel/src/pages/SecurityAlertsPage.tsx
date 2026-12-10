import { useCallback, useEffect, useState } from 'react';
import { opsApi } from '../api';
import { AdminPageShell, labelClass, selectClass, when } from '../components/AdminPageShell';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { useAdminAction } from '../lib/useAdminAction';
import type { SecurityAlert } from '../opsTypes';

type Filter = 'open' | 'acknowledged' | '';

/**
 * Alerts raised when failed logins, refused admin calls, refresh failures and similar signals cross a threshold.
 * Acknowledging records who looked at it; the incident plan (docs/security/incident-response-plan.md) says what to do next.
 */
export function SecurityAlertsPage({ token }: { token: string }) {
  const { busy, error, notice, run, setNotice } = useAdminAction();
  const [filter, setFilter] = useState<Filter>('open');
  const [alerts, setAlerts] = useState<SecurityAlert[] | null>(null);

  const load = useCallback(async () => {
    const result = await run(() => opsApi.alerts(token, filter || undefined));
    if (result.ok) setAlerts(result.value.items);
  }, [filter, run, token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function evaluate() {
    const result = await run(() => opsApi.evaluateAlerts(token));
    if (!result.ok) return;
    const raised = result.value.raised.length;
    const fresh = await opsApi.alerts(token, filter || undefined).catch(() => null);
    if (fresh) setAlerts(fresh.items);
    // Shown after the reload so the list and the sentence agree.
    setNotice(raised === 0 ? 'Checked: no new alerts.' : `Checked: ${raised} new alert${raised === 1 ? '' : 's'}.`);
  }

  async function acknowledge(alert: SecurityAlert) {
    const result = await run(() => opsApi.acknowledgeAlert(token, alert.id), 'Alert acknowledged and recorded in the audit log.');
    if (!result.ok) return;
    setAlerts((current) =>
      (current ?? [])
        .map((item) => (item.id === alert.id ? { ...item, status: 'acknowledged' as const, acknowledgedAt: new Date().toISOString() } : item))
        .filter((item) => filter !== 'open' || item.status === 'open'),
    );
  }

  return (
    <AdminPageShell
      title="Security alerts"
      intro="Raised when a warning sign passes its limit within a few minutes. The server checks every minute once the scheduler job is set up; Check now runs the same check straight away."
      error={error}
      notice={notice}
      testId="security"
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className={labelClass}>
          Show
          <select data-testid="security-filter" className={`${selectClass} block`} value={filter} onChange={(event) => setFilter(event.target.value as Filter)}>
            <option value="open">Open</option>
            <option value="acknowledged">Acknowledged</option>
            <option value="">All</option>
          </select>
        </label>
        <Button type="button" variant="outline" size="sm" data-testid="security-evaluate" disabled={busy} onClick={() => void evaluate()}>
          Check now
        </Button>
      </div>
      {alerts === null ? null : alerts.length === 0 ? (
        <p className="text-sm text-neutral-300" data-testid="security-empty">
          No alerts.
        </p>
      ) : (
        <Table scrollLabel="Security alerts" data-testid="security-table">
          <TableHeader>
            <TableRow>
              <TableHead>What happened</TableHead>
              <TableHead>Count / limit</TableHead>
              <TableHead>Window</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>
                <span className="sr-only">Action</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {alerts.map((alert) => (
              <TableRow key={alert.id} data-testid="security-row">
                <TableCell>
                  <p className="font-mono text-xs">{alert.type}</p>
                  {alert.meaning ? <p className="text-xs text-neutral-300">{alert.meaning}</p> : null}
                </TableCell>
                <TableCell>
                  {alert.count} / {alert.threshold}
                </TableCell>
                <TableCell title={alert.windowStart}>
                  {alert.windowMinutes} min from {when(alert.windowStart)}
                </TableCell>
                <TableCell>
                  <Badge variant={alert.status === 'open' ? 'approved' : 'outline'}>{alert.status}</Badge>
                </TableCell>
                <TableCell>
                  {alert.status === 'open' ? (
                    <Button type="button" size="sm" aria-label={`Acknowledge ${alert.type}`} disabled={busy} onClick={() => void acknowledge(alert)}>
                      Acknowledge
                    </Button>
                  ) : (
                    <span className="text-xs text-neutral-300">{when(alert.acknowledgedAt)}</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </AdminPageShell>
  );
}
