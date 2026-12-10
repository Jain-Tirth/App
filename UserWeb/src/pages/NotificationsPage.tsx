import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { formatNotificationDate, notificationRoute } from '../components/NotificationBell';
import { PushToggle } from '../components/PushToggle';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { describeError, type FriendlyError } from '../errors/messages';
import {
  CHANNEL_LABELS,
  CHANNEL_ORDER,
  diffPreferences,
  groupPreferences,
  isValidTime,
  labelForCode,
  toTimeInput,
  type PreferenceRow,
} from '../lib/notifications';
import type { AppNotification, NotificationChannel, QuietHours } from '../types';

interface NotificationsPageProps {
  token: string;
}

/** The IANA zones the browser knows; falls back to a short list on old browsers. */
function timeZones(current: string): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  const zones = intl.supportedValuesOf?.('timeZone') ?? ['Asia/Kolkata', 'UTC'];
  return zones.includes(current) ? zones : [current, ...zones];
}

function NotificationList({ token }: { token: string }) {
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const navigate = useNavigate();

  const load = useCallback(async () => {
    setError(null);
    try {
      setItems((await api.getNotifications(token)).items);
    } catch (err) {
      setError(describeError(err, 'generic'));
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function markAll() {
    setError(null);
    try {
      await api.markAllNotificationsRead(token);
      setItems((current) => current?.map((item) => ({ ...item, isRead: true })) ?? current);
    } catch (err) {
      setError(describeError(err, 'generic'));
    }
  }

  async function choose(item: AppNotification) {
    if (!item.isRead) {
      try {
        await api.markNotificationRead(token, item.id);
        setItems((current) =>
          current?.map((row) => (row.id === item.id ? { ...row, isRead: true } : row)) ?? current,
        );
      } catch (err) {
        setError(describeError(err, 'generic'));
        return;
      }
    }
    const route = notificationRoute(item);
    if (route) navigate(route);
  }

  const unread = items?.filter((item) => !item.isRead).length ?? 0;

  return (
    <section aria-labelledby="notification-list-heading" className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 id="notification-list-heading" className="text-lg font-semibold">
          Recent {unread > 0 ? <span className="text-sm text-brand-muted">({unread} unread)</span> : null}
        </h2>
        {unread > 0 ? (
          <Button variant="outline" size="sm" data-testid="notifications-mark-all" onClick={() => void markAll()}>
            Mark all as read
          </Button>
        ) : null}
      </div>
      <div aria-live="polite">
        <ErrorNotice error={error} testId="notifications-error" />
      </div>
      {items === null && !error ? (
        <p role="status" className="text-sm text-brand-muted">
          Loading notifications...
        </p>
      ) : null}
      {items && items.length === 0 ? (
        <p data-testid="notifications-empty" className="text-sm text-brand-muted">
          You have no notifications yet.
        </p>
      ) : null}
      <ul className="space-y-2">
        {items?.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              data-testid="notifications-row"
              data-read={item.isRead ? 'true' : 'false'}
              onClick={() => void choose(item)}
              className={`w-full rounded-xl border p-3 text-left ${item.isRead ? 'border-brand-border bg-white' : 'border-brand-primary/40 bg-brand-primary-soft/40'}`}
            >
              <span className="block font-semibold">
                {item.isRead ? null : <span className="sr-only">Unread: </span>}
                {item.title}
              </span>
              <span className="block text-sm text-brand-muted">{item.body}</span>
              <span className="mt-1 block text-xs text-brand-muted">{formatNotificationDate(item.createdAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PreferencesForm({ token }: { token: string }) {
  const [loaded, setLoaded] = useState<PreferenceRow[] | null>(null);
  const [rows, setRows] = useState<PreferenceRow[]>([]);
  const [quiet, setQuiet] = useState<QuietHours | null>(null);
  const [loadedQuiet, setLoadedQuiet] = useState<QuietHours | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const apply = useCallback((result: { preferences: Parameters<typeof groupPreferences>[0]; quietHours: QuietHours }) => {
    const grouped = groupPreferences(result.preferences);
    const hours = {
      start: toTimeInput(result.quietHours.start),
      end: toTimeInput(result.quietHours.end),
      timeZone: result.quietHours.timeZone,
    };
    setLoaded(grouped);
    setRows(grouped.map((row) => ({ ...row, channels: { ...row.channels } })));
    setQuiet(hours);
    setLoadedQuiet(hours);
  }, []);

  useEffect(() => {
    let active = true;
    api.getNotificationPreferences(token).then(
      (result) => {
        if (active) apply(result);
      },
      (err) => {
        if (active) setError(describeError(err, 'generic'));
      },
    );
    return () => {
      active = false;
    };
  }, [apply, token]);

  function toggle(code: string, channel: NotificationChannel, enabled: boolean) {
    setSaved(false);
    setRows((current) =>
      current.map((row) => (row.code === code ? { ...row, channels: { ...row.channels, [channel]: enabled } } : row)),
    );
  }

  const changes = loaded ? diffPreferences(loaded, rows) : [];
  const quietChanged =
    quiet !== null &&
    loadedQuiet !== null &&
    (quiet.start !== loadedQuiet.start || quiet.end !== loadedQuiet.end || quiet.timeZone !== loadedQuiet.timeZone);
  const quietValid = quiet === null || (isValidTime(quiet.start) && isValidTime(quiet.end));
  const dirty = changes.length > 0 || quietChanged;

  async function save() {
    if (!dirty || !quietValid || busy) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await api.updateNotificationPreferences(token, {
        ...(changes.length > 0 ? { preferences: changes } : {}),
        ...(quietChanged && quiet ? { quietHours: quiet } : {}),
      });
      apply(result);
      setSaved(true);
    } catch (err) {
      setError(describeError(err, 'generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="notification-preferences-heading" className="space-y-4">
      <h2 id="notification-preferences-heading" className="text-lg font-semibold">
        Preferences
      </h2>
      <div aria-live="polite">
        <ErrorNotice error={error} testId="preferences-error" />
        {saved ? (
          <p role="status" data-testid="preferences-saved" className="text-sm text-green-700">
            Your notification preferences are saved.
          </p>
        ) : null}
      </div>
      {loaded === null && !error ? (
        <p role="status" className="text-sm text-brand-muted">
          Loading preferences...
        </p>
      ) : null}

      <PushToggle token={token} />

      {quiet ? (
        <fieldset className="space-y-2 rounded-xl border border-brand-border p-3">
          <legend className="px-1 text-sm font-semibold">Quiet hours</legend>
          <p className="text-xs text-brand-muted">
            Non-urgent emails wait until quiet hours end. Security and account alerts are always sent.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm">
              <span className="block text-xs text-brand-muted">From</span>
              <input
                type="time"
                data-testid="quiet-start"
                value={quiet.start}
                onChange={(event) => {
                  setSaved(false);
                  setQuiet({ ...quiet, start: event.target.value });
                }}
                className="rounded-lg border border-brand-border px-2 py-1"
              />
            </label>
            <label className="text-sm">
              <span className="block text-xs text-brand-muted">Until</span>
              <input
                type="time"
                data-testid="quiet-end"
                value={quiet.end}
                onChange={(event) => {
                  setSaved(false);
                  setQuiet({ ...quiet, end: event.target.value });
                }}
                className="rounded-lg border border-brand-border px-2 py-1"
              />
            </label>
            <label className="text-sm">
              <span className="block text-xs text-brand-muted">Time zone</span>
              <select
                data-testid="quiet-timezone"
                value={quiet.timeZone}
                onChange={(event) => {
                  setSaved(false);
                  setQuiet({ ...quiet, timeZone: event.target.value });
                }}
                className="max-w-[14rem] rounded-lg border border-brand-border px-2 py-1"
              >
                {timeZones(quiet.timeZone).map((zone) => (
                  <option key={zone} value={zone}>
                    {zone}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!quietValid ? (
            <p role="alert" className="text-xs text-red-700">
              Enter both times as hours and minutes.
            </p>
          ) : null}
        </fieldset>
      ) : null}

      {rows.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="preferences-table">
            <caption className="sr-only">Notification channels for each kind of notification</caption>
            <thead>
              <tr className="text-left text-xs text-brand-muted">
                <th scope="col" className="py-2 pr-2 font-semibold">
                  Notification
                </th>
                {CHANNEL_ORDER.map((channel) => (
                  <th key={channel} scope="col" className="px-2 py-2 text-center font-semibold">
                    {CHANNEL_LABELS[channel]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.code} className="border-t border-brand-border" data-testid="preference-row" data-code={row.code}>
                  <th scope="row" className="py-2 pr-2 text-left font-normal">
                    {labelForCode(row.code)}
                    {row.mandatory ? (
                      <span className="block text-[11px] text-brand-muted">Always sent</span>
                    ) : null}
                  </th>
                  {CHANNEL_ORDER.map((channel) => {
                    const value = row.channels[channel];
                    return (
                      <td key={channel} className="px-2 py-2 text-center">
                        {value === undefined ? (
                          <span aria-hidden="true" className="text-brand-muted">
                            -
                          </span>
                        ) : (
                          <input
                            type="checkbox"
                            data-testid={`pref-${row.code}-${channel}`}
                            aria-label={`${labelForCode(row.code)} by ${CHANNEL_LABELS[channel]}`}
                            checked={value}
                            disabled={row.mandatory || busy}
                            onChange={(event) => toggle(row.code, channel, event.target.checked)}
                          />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {loaded ? (
        <Button data-testid="preferences-save" disabled={!dirty || !quietValid || busy} onClick={() => void save()}>
          {busy ? 'Saving...' : 'Save preferences'}
        </Button>
      ) : null}
    </section>
  );
}

/** Notification centre: the full list plus per-event, per-channel preferences and quiet hours. */
export function NotificationsPage({ token }: NotificationsPageProps) {
  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-6">
        <Link
          to="/app"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">Notifications</h1>
        <Card className="p-4 sm:p-6">
          <NotificationList token={token} />
        </Card>
        <Card className="p-4 sm:p-6">
          <PreferencesForm token={token} />
        </Card>
      </main>
    </div>
  );
}
