import { useCallback, useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { describeError, type FriendlyError } from '../errors/messages';
import { routeForNotificationUrl } from '../lib/notifications';
import type { AppNotification } from '../types';
import { ErrorNotice } from './ErrorNotice';

interface NotificationBellProps {
  token: string;
}

/** How often the unread badge refreshes while the tab is visible. */
const BADGE_REFRESH_MS = 60_000;

export function formatNotificationDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** The route an item opens, from its url or (phase 1 rows) its profileRef. */
export function notificationRoute(item: AppNotification): string | null {
  const fromUrl = routeForNotificationUrl(item.url ?? item.data?.url);
  if (fromUrl) return fromUrl;
  const ref = item.data?.profileRef;
  return ref && /^[A-Za-z0-9_-]{1,64}$/.test(ref) ? `/profile/${ref}` : null;
}

/**
 * Header bell with the unread count. Opening it lists the latest
 * notifications; choosing one marks it read and follows its deep link.
 */
export function NotificationBell({ token }: NotificationBellProps) {
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const navigate = useNavigate();

  const refreshCount = useCallback(async () => {
    try {
      const result = await api.getUnreadNotificationCount(token);
      setUnread(result.count);
    } catch {
      // The badge is informational; a failed refresh keeps the last count.
    }
  }, [token]);

  useEffect(() => {
    void refreshCount();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshCount();
    }, BADGE_REFRESH_MS);
    const onFocus = () => void refreshCount();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshCount]);

  const openPanel = useCallback(async () => {
    setOpen(true);
    setError(null);
    try {
      const result = await api.getNotifications(token);
      setItems(result.items);
      setUnread(result.items.filter((item) => !item.isRead).length);
    } catch (err) {
      setError(describeError(err, 'generic'));
    }
  }, [token]);

  const markAll = useCallback(async () => {
    setError(null);
    try {
      await api.markAllNotificationsRead(token);
      setItems((current) => current?.map((item) => ({ ...item, isRead: true })) ?? current);
      setUnread(0);
    } catch (err) {
      setError(describeError(err, 'generic'));
    }
  }, [token]);

  const choose = useCallback(
    async (item: AppNotification) => {
      const route = notificationRoute(item);
      if (!item.isRead) {
        try {
          await api.markNotificationRead(token, item.id);
          setItems((current) =>
            current?.map((row) => (row.id === item.id ? { ...row, isRead: true } : row)) ?? current,
          );
          setUnread((count) => Math.max(0, count - 1));
        } catch (err) {
          setError(describeError(err, 'generic'));
          return;
        }
      }
      if (route) {
        setOpen(false);
        navigate(route);
      }
    },
    [navigate, token],
  );

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const hasUnread = items?.some((item) => !item.isRead) ?? false;

  return (
    <div className="relative">
      <button
        type="button"
        data-testid="notification-bell"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : void openPanel())}
        className="relative rounded-full p-2 text-brand-charcoal hover:bg-brand-canvas"
      >
        <Bell className="h-5 w-5" />
        {unread > 0 ? (
          <span
            data-testid="notification-unread"
            className="absolute -right-0.5 -top-0.5 min-w-[1.1rem] rounded-full bg-brand-primary px-1 text-center text-[10px] font-bold leading-[1.1rem] text-white"
          >
            {unread > 99 ? '99+' : unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          data-testid="notification-panel"
          className="absolute right-0 z-30 mt-2 w-80 max-w-[90vw] rounded-2xl border border-brand-border bg-white p-3 shadow-soft"
        >
          <div className="flex items-center justify-between px-1 pb-2">
            <h2 className="text-sm font-semibold text-brand-charcoal">Notifications</h2>
            {hasUnread ? (
              <button
                type="button"
                data-testid="notification-mark-all"
                onClick={() => void markAll()}
                className="text-xs font-semibold text-brand-primary underline"
              >
                Mark all as read
              </button>
            ) : null}
          </div>
          <ErrorNotice error={error} testId="notification-error" />
          {items === null && !error ? <p className="px-1 text-xs text-brand-muted">Loading...</p> : null}
          {items && items.length === 0 ? (
            <p data-testid="notification-empty" className="px-1 text-xs text-brand-muted">
              You have no notifications yet.
            </p>
          ) : null}
          <ul className="max-h-80 space-y-2 overflow-y-auto">
            {items?.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  data-testid="notification-item"
                  data-read={item.isRead ? 'true' : 'false'}
                  onClick={() => void choose(item)}
                  className={`w-full rounded-xl border p-2.5 text-left text-sm ${item.isRead ? 'border-brand-border' : 'border-brand-primary/40 bg-brand-primary-soft/40'}`}
                >
                  <span className="block font-semibold text-brand-charcoal">
                    {item.isRead ? null : <span className="sr-only">Unread: </span>}
                    {item.title}
                  </span>
                  <span className="block text-xs text-brand-muted">{item.body}</span>
                  <span className="mt-1 block text-[11px] text-brand-muted">
                    {formatNotificationDate(item.createdAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2 border-t border-brand-border pt-2 text-right">
            <Link
              to="/notifications"
              data-testid="notification-see-all"
              onClick={() => setOpen(false)}
              className="text-xs font-semibold text-brand-primary underline"
            >
              All notifications and preferences
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
