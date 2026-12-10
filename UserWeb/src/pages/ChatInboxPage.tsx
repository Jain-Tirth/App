import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { describeError, type FriendlyError } from '../errors/messages';
import { formatMessageTime } from '../lib/chat';
import type { Conversation } from '../types';

/** How often the inbox refreshes while open (story 5 replaces this with live updates). */
export const INBOX_REFRESH_MS = 15_000;

const STATUS_TEXT: Record<Conversation['status'], string | null> = {
  active: null,
  frozen: 'Paused for review',
  closed: 'Ended',
};

export function ChatInboxPage({ token }: { token: string }) {
  const [items, setItems] = useState<Conversation[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async () => {
    try {
      const page = await api.listConversations(token);
      setItems(page.items);
      setNextCursor(page.nextCursor);
      setError(null);
    } catch (err) {
      setError(describeError(err, 'chat'));
    }
  }, [token]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, INBOX_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  async function more() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api.listConversations(token, nextCursor);
      setItems((current) => [...(current ?? []), ...page.items.filter((c) => !current?.some((x) => x.id === c.id))]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setError(describeError(err, 'chat'));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-2xl space-y-5 px-4 py-8 sm:px-6">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">Messages</h1>
        <div aria-live="polite">
          <ErrorNotice error={error} testId="inbox-error" />
        </div>
        {items === null && !error ? (
          <p role="status" className="text-sm text-brand-muted">
            Loading conversations...
          </p>
        ) : null}
        {items && items.length === 0 ? (
          <p data-testid="inbox-empty" className="text-sm text-brand-muted">
            No conversations yet. When you and another member accept an interest, you can message them from your
            Interests page.
          </p>
        ) : null}
        <ul className="space-y-2">
          {items?.map((conversation) => {
            const status = STATUS_TEXT[conversation.status];
            const last = conversation.lastMessage;
            const preview = last ? (last.deleted ? 'Message deleted' : last.preview ?? '') : 'Say hello';
            return (
              <li key={conversation.id}>
                <Link
                  to={`/chat/${conversation.id}`}
                  data-testid="inbox-row"
                  className="flex items-center justify-between gap-3 rounded-2xl border border-brand-border bg-white p-4 hover:bg-brand-primary-soft/30"
                >
                  <span className="min-w-0">
                    <span className="block font-semibold">
                      {conversation.counterpart.firstName}
                      {status ? <span className="ml-2 text-xs font-normal text-brand-muted">{status}</span> : null}
                    </span>
                    <span className="block truncate text-sm text-brand-muted">
                      {last?.mine ? 'You: ' : ''}
                      {preview}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    {last ? <span className="text-xs text-brand-muted">{formatMessageTime(last.createdAt)}</span> : null}
                    {conversation.unreadCount > 0 ? (
                      <span
                        data-testid="inbox-unread"
                        className="min-w-[1.25rem] rounded-full bg-brand-primary px-1.5 text-center text-xs font-bold leading-5 text-white"
                      >
                        <span className="sr-only">Unread messages: </span>
                        {conversation.unreadCount}
                      </span>
                    ) : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
        {nextCursor ? (
          <Button variant="outline" onClick={() => void more()} disabled={loadingMore}>
            {loadingMore ? 'Loading...' : 'Load more'}
          </Button>
        ) : null}
      </main>
    </div>
  );
}
