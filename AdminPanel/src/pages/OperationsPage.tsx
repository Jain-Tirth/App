import { useCallback, useEffect, useState } from 'react';
import { opsApi } from '../api';
import { AdminPageShell, Section, labelClass, when } from '../components/AdminPageShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { useAdminAction } from '../lib/useAdminAction';
import type { FeatureFlag, MinVersions, OpsState } from '../opsTypes';

const SEMVER = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
// Same rule as the server (operations-admin.service.ts).
const FLAG_KEY = /^[a-z][a-z0-9._-]{1,63}$/;
const PLATFORMS: Array<keyof MinVersions> = ['web', 'android', 'ios'];

export function OperationsPage({ token }: { token: string }) {
  const { busy, error, notice, run } = useAdminAction();
  const [state, setState] = useState<OpsState | null>(null);
  const [flags, setFlags] = useState<FeatureFlag[]>([]);
  const [message, setMessage] = useState('');
  const [until, setUntil] = useState('');
  const [versions, setVersions] = useState<MinVersions>({ web: '', android: '', ios: '' });
  const [newFlag, setNewFlag] = useState('');
  const [newFlagDescription, setNewFlagDescription] = useState('');
  const [confirmMaintenance, setConfirmMaintenance] = useState<boolean | null>(null);

  const load = useCallback(async () => {
    const result = await run(() => Promise.all([opsApi.state(token), opsApi.flags(token)]));
    if (!result.ok) return;
    const [nextState, nextFlags] = result.value;
    setState(nextState);
    setFlags(nextFlags.items);
    setMessage(nextState.maintenance.message);
    setUntil(nextState.maintenance.until ? nextState.maintenance.until.slice(0, 16) : '');
    setVersions(nextState.minVersion);
  }, [run, token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function setMaintenance(enabled: boolean) {
    const untilIso = until ? new Date(until).toISOString() : undefined;
    const result = await run(
      () => opsApi.setMaintenance(token, { enabled, ...(message.trim() ? { message: message.trim() } : {}), ...(enabled && untilIso ? { until: untilIso } : {}) }),
      enabled ? 'Maintenance is on. Members see the message; the admin panel keeps working.' : 'Maintenance is off. Members can use the app again.',
    );
    setConfirmMaintenance(null);
    if (result.ok) setState((current) => (current ? { ...current, maintenance: result.value } : current));
  }

  const versionsValid = PLATFORMS.every((platform) => SEMVER.test(versions[platform]));

  async function saveVersions() {
    const result = await run(() => opsApi.setMinVersion(token, versions), 'Minimum versions saved. Older apps are asked to update.');
    if (result.ok) setState((current) => (current ? { ...current, minVersion: result.value } : current));
  }

  async function toggleFlag(flag: FeatureFlag) {
    const result = await run(() => opsApi.setFlag(token, flag.key, { enabled: !flag.enabled }), `Flag ${flag.key} is now ${flag.enabled ? 'off' : 'on'}.`);
    if (result.ok) setFlags((current) => current.map((item) => (item.key === flag.key ? result.value : item)));
  }

  async function removeFlag(key: string) {
    const result = await run(() => opsApi.deleteFlag(token, key), `Flag ${key} removed.`);
    if (result.ok) setFlags((current) => current.filter((item) => item.key !== key));
  }

  async function addFlag() {
    const key = newFlag.trim();
    const result = await run(
      () => opsApi.setFlag(token, key, { enabled: false, ...(newFlagDescription.trim() ? { description: newFlagDescription.trim() } : {}) }),
      `Flag ${key} added, switched off.`,
    );
    if (!result.ok) return;
    setFlags((current) => [...current.filter((item) => item.key !== key), result.value].sort((a, b) => a.key.localeCompare(b.key)));
    setNewFlag('');
    setNewFlagDescription('');
  }

  const maintenanceOn = state?.maintenance.enabled ?? false;

  return (
    <AdminPageShell
      title="Operations"
      intro="Maintenance mode, the oldest app version members may use, and feature flags. Every change is recorded in the audit log and reaches all servers within a few seconds."
      error={error}
      notice={notice}
      testId="operations"
    >
      <Section title="Maintenance mode" testId="ops-maintenance">
        <p className="text-sm" data-testid="ops-maintenance-state">
          {state === null ? 'Loading...' : maintenanceOn ? `On${state.maintenance.until ? ` until ${when(state.maintenance.until)}` : ''}.` : 'Off.'}
        </p>
        <label className={labelClass}>
          Message members see
          <Textarea data-testid="ops-maintenance-message" value={message} maxLength={300} rows={2} onChange={(event) => setMessage(event.target.value)} />
        </label>
        <label className={labelClass}>
          Expected back (optional)
          <Input data-testid="ops-maintenance-until" type="datetime-local" value={until} onChange={(event) => setUntil(event.target.value)} />
        </label>
        <Button type="button" data-testid="ops-maintenance-toggle" disabled={busy || state === null} onClick={() => setConfirmMaintenance(!maintenanceOn)}>
          {maintenanceOn ? 'Turn maintenance off' : 'Turn maintenance on'}
        </Button>
      </Section>

      <Section title="Minimum app version" testId="ops-versions">
        <p className="text-sm text-neutral-300">Apps older than these are asked to update before they can continue. Use 0.0.0 to allow every version.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {PLATFORMS.map((platform) => (
            <label key={platform} className={labelClass}>
              {platform === 'ios' ? 'iOS' : platform === 'web' ? 'Web' : 'Android'}
              <Input
                data-testid={`ops-version-${platform}`}
                value={versions[platform]}
                maxLength={20}
                aria-invalid={!SEMVER.test(versions[platform])}
                onChange={(event) => setVersions((current) => ({ ...current, [platform]: event.target.value.trim() }))}
              />
            </label>
          ))}
        </div>
        {!versionsValid ? <p className="text-xs text-neutral-300">Each version looks like 1.2.3.</p> : null}
        <Button type="button" data-testid="ops-versions-save" disabled={busy || !versionsValid || state === null} onClick={() => void saveVersions()}>
          Save versions
        </Button>
      </Section>

      <Section title="Feature flags" testId="ops-flags">
        {flags.length === 0 ? <p className="text-sm text-neutral-300">No flags yet.</p> : null}
        <ul className="divide-y divide-neutral-800">
          {flags.map((flag) => (
            <li key={flag.key} className="flex flex-wrap items-center justify-between gap-3 py-2" data-testid="ops-flag">
              <div className="min-w-0">
                <p className="font-mono text-sm">{flag.key}</p>
                {flag.description ? <p className="text-xs text-neutral-300">{flag.description}</p> : null}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={flag.enabled ? 'default' : 'outline'}
                  role="switch"
                  aria-checked={flag.enabled}
                  aria-label={`${flag.key} ${flag.enabled ? 'on' : 'off'}`}
                  disabled={busy}
                  onClick={() => void toggleFlag(flag)}
                >
                  {flag.enabled ? 'On' : 'Off'}
                </Button>
                <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${flag.key}`} disabled={busy} onClick={() => void removeFlag(flag.key)}>
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ul>
        <form
          className="grid gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            if (FLAG_KEY.test(newFlag.trim())) void addFlag();
          }}
        >
          <label className={labelClass}>
            New flag key
            <Input data-testid="ops-flag-key" value={newFlag} maxLength={64} placeholder="chat.voice" onChange={(event) => setNewFlag(event.target.value)} />
          </label>
          <label className={labelClass}>
            Description
            <Input data-testid="ops-flag-description" value={newFlagDescription} maxLength={200} onChange={(event) => setNewFlagDescription(event.target.value)} />
          </label>
          <Button type="submit" data-testid="ops-flag-add" disabled={busy || !FLAG_KEY.test(newFlag.trim())}>
            Add flag
          </Button>
        </form>
      </Section>

      {confirmMaintenance !== null ? (
        <ConfirmDialog
          testId="ops-maintenance-dialog"
          title={confirmMaintenance ? 'Turn maintenance mode on?' : 'Turn maintenance mode off?'}
          confirmLabel={confirmMaintenance ? 'Yes, turn it on' : 'Yes, turn it off'}
          busyLabel="Saving..."
          busy={busy}
          onConfirm={() => void setMaintenance(confirmMaintenance)}
          onClose={() => setConfirmMaintenance(null)}
        >
          {confirmMaintenance ? <p>Every member is stopped at a maintenance message until you turn it off. Payment webhooks and this panel keep working.</p> : <p>Members can use the app again straight away.</p>}
        </ConfirmDialog>
      ) : null}
    </AdminPageShell>
  );
}
