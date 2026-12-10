import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { hasErrorCode } from '../apiError';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { useDialogFocus } from '../components/useDialogFocus';
import { describeError, type FriendlyError } from '../errors/messages';
import {
  formatMessageTime,
  lastSeenId,
  lastServerId,
  MAX_MESSAGE_LENGTH,
  mergeMessages,
  newClientMessageId,
  pendingMessage,
  REPORT_OPTIONS,
} from '../lib/chat';
import { useChatFeed } from '../lib/useChatFeed';
import { START_CALL_EVENT, type StartCallDetail } from '../components/CallHost';
import type { ChatMessage, Conversation, ReportReason } from '../types';

function ReportDialog({
  busy,
  error,
  onSubmit,
  onClose,
}: {
  busy: boolean;
  error: FriendlyError | null;
  onSubmit: (reason: ReportReason, details: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onKeyDown = useDialogFocus(ref, onClose, busy);
  const [reason, setReason] = useState<ReportReason>('harassment');
  const [details, setDetails] = useState('');
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="report-title"
        data-testid="report-dialog"
        onKeyDown={onKeyDown}
        className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 shadow-soft"
      >
        <h2 id="report-title" className="font-serif text-xl font-bold">
          Report this conversation
        </h2>
        <p className="text-sm text-brand-muted">
          The conversation is paused at once and our team reviews the recent messages.
        </p>
        <label className="block text-sm">
          <span className="mb-1 block font-semibold">Reason</span>
          <select
            data-testid="report-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value as ReportReason)}
            className="w-full rounded-lg border border-brand-border px-2 py-2"
          >
            {REPORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-semibold">Details (optional)</span>
          <textarea
            data-testid="report-details"
            value={details}
            maxLength={1000}
            onChange={(event) => setDetails(event.target.value)}
            className="h-24 w-full rounded-lg border border-brand-border px-2 py-2"
          />
        </label>
        <ErrorNotice error={error} testId="report-error" />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" data-testid="report-submit" disabled={busy} onClick={() => onSubmit(reason, details.trim())}>
            {busy ? 'Reporting...' : 'Report'}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function ChatThreadPage({ token }: { token: string }) {
  const { conversationId = '' } = useParams();
  const navigate = useNavigate();
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadError, setLoadError] = useState<FriendlyError | null>(null);
  const [sendError, setSendError] = useState<FriendlyError | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [contactPrompt, setContactPrompt] = useState<{ clientMessageId: string; content: string } | null>(null);
  const [dialog, setDialog] = useState<'report' | 'block' | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState<FriendlyError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = messages;

  const refreshConversation = useCallback(async () => {
    const fresh = await api.getConversation(token, conversationId);
    setConversation(fresh);
    return fresh;
  }, [conversationId, token]);

  const markRead = useCallback(
    async (list: readonly ChatMessage[]) => {
      if (list.some((m) => !m.mine && !m.readAt)) {
        await api.markConversationRead(token, conversationId).catch(() => undefined);
      }
    },
    [conversationId, token],
  );

  // First load: the conversation and the newest page.
  useEffect(() => {
    let active = true;
    setMessages([]);
    setConversation(null);
    setLoadError(null);
    Promise.all([api.getConversation(token, conversationId), api.getMessages(token, conversationId)]).then(
      ([fresh, page]) => {
        if (!active) return;
        setConversation(fresh);
        setMessages(page.items);
        setHasOlder(page.hasMore);
        void markRead(page.items);
      },
      (err) => {
        if (active) setLoadError(describeError(err, 'chat'));
      },
    );
    return () => {
      active = false;
    };
  }, [conversationId, markRead, token]);

  // New messages and receipts: live feed (story 5) with a REST catch-up by the `after` cursor.
  const catchUp = useCallback(async () => {
    const after = lastServerId(messagesRef.current);
    const page = await api.getMessages(token, conversationId, after ? { after } : {});
    if (page.items.length > 0) {
      setMessages((current) => mergeMessages(current, page.items));
      void markRead(page.items);
    }
  }, [conversationId, markRead, token]);

  const refreshReceipts = useCallback(async () => {
    const page = await api.getMessages(token, conversationId);
    setMessages((current) => mergeMessages(current, page.items));
  }, [conversationId, token]);

  const feed = useChatFeed({
    token,
    conversationId,
    onCatchUp: catchUp,
    onReceipts: refreshReceipts,
    onStatusChange: () => void refreshConversation().catch(() => undefined),
  });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  async function loadOlder() {
    const oldest = messages.find((m) => !m.id.startsWith('pending:'));
    if (!oldest) return;
    try {
      const page = await api.getMessages(token, conversationId, { before: oldest.id });
      setMessages((current) => mergeMessages(current, page.items));
      setHasOlder(page.hasMore);
    } catch (err) {
      setLoadError(describeError(err, 'chat'));
    }
  }

  async function deliver(clientMessageId: string, content: string, confirmContact: boolean) {
    setSending(true);
    setSendError(null);
    try {
      const saved = await api.sendMessage(token, conversationId, { clientMessageId, content, confirmContact });
      setMessages((current) => mergeMessages(current, [saved]));
      setDraft('');
      feed.notifyTyping(false);
      setContactPrompt(null);
    } catch (err) {
      // Not stored on the server: drop the pending row, keep the typed text.
      setMessages((current) => current.filter((m) => m.id !== `pending:${clientMessageId}`));
      if (hasErrorCode(err, 'CONTACT_CONFIRMATION_REQUIRED')) {
        setContactPrompt({ clientMessageId, content });
      } else {
        setSendError(describeError(err, 'chat'));
        if (hasErrorCode(err, 'CONVERSATION_FROZEN') || hasErrorCode(err, 'CONVERSATION_CLOSED') || hasErrorCode(err, 'CHAT_NOT_ALLOWED')) {
          void refreshConversation().catch(() => undefined);
        }
      }
    } finally {
      setSending(false);
    }
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const content = draft.trim();
    if (!content || sending || content.length > MAX_MESSAGE_LENGTH) return;
    const clientMessageId = newClientMessageId();
    setMessages((current) => mergeMessages(current, [pendingMessage(conversationId, clientMessageId, content, new Date())]));
    void deliver(clientMessageId, content, false);
  }

  function onComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  async function removeMessage(message: ChatMessage) {
    try {
      await api.deleteMessage(token, message.id);
      setMessages((current) => current.map((m) => (m.id === message.id ? { ...m, deleted: true, content: null } : m)));
    } catch (err) {
      setSendError(describeError(err, 'chat'));
    }
  }

  function startCall(mode: 'video' | 'audio') {
    if (!conversation) return;
    window.dispatchEvent(new CustomEvent<StartCallDetail>(START_CALL_EVENT, { detail: { conversationId, mode, name: conversation.counterpart.firstName } }));
  }

  async function report(reason: ReportReason, details: string) {
    setDialogBusy(true);
    setDialogError(null);
    try {
      await api.reportConversation(token, conversationId, { reasonCode: reason, ...(details ? { details } : {}) });
      await refreshConversation();
      setDialog(null);
      setNotice('Thank you. Our team will review this conversation.');
    } catch (err) {
      setDialogError(describeError(err, 'chat'));
    } finally {
      setDialogBusy(false);
    }
  }

  async function block() {
    if (!conversation) return;
    setDialogBusy(true);
    setDialogError(null);
    try {
      await api.blockMember(token, conversation.counterpart.profileRef);
      setDialog(null);
      navigate('/chat', { replace: true });
    } catch (err) {
      setDialogError(describeError(err, 'chat'));
    } finally {
      setDialogBusy(false);
    }
  }

  const seen = lastSeenId(messages);
  const canSend = conversation?.status === 'active';
  const banner =
    conversation?.status === 'frozen'
      ? 'This conversation is paused while our team reviews a report.'
      : conversation?.status === 'closed'
        ? 'This conversation has ended.'
        : null;

  return (
    <div className="flex min-h-screen flex-col bg-brand-canvas text-brand-charcoal">
      <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-brand-border bg-white px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <Link to="/chat" aria-label="Back to messages" className="rounded-full p-1 text-brand-primary">
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </Link>
          <h1 className="truncate font-semibold" data-testid="thread-title">
            {conversation ? (
              <Link to={`/profile/${conversation.counterpart.profileRef}`} className="hover:underline">
                {conversation.counterpart.firstName}
              </Link>
            ) : (
              'Conversation'
            )}
          </h1>
          {feed.online ? (
            <span data-testid="thread-online" className="inline-flex items-center gap-1 text-xs text-brand-muted">
              <span className="h-2 w-2 rounded-full bg-green-600" aria-hidden="true" />
              Online
            </span>
          ) : null}
        </div>
        {conversation ? (
          <div className="flex shrink-0 gap-2">
            {conversation.status === 'active' ? (
              <Button size="sm" variant="outline" data-testid="thread-call" onClick={() => startCall('video')}>
                Video call
              </Button>
            ) : null}
            <Button size="sm" variant="outline" data-testid="thread-report" onClick={() => { setDialogError(null); setDialog('report'); }}>
              Report
            </Button>
            <Button size="sm" variant="outline" data-testid="thread-block" onClick={() => { setDialogError(null); setDialog('block'); }}>
              Block
            </Button>
          </div>
        ) : null}
      </header>

      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 py-4">
        <div aria-live="polite" className="space-y-2">
          <ErrorNotice error={loadError} testId="thread-error" />
          {notice ? (
            <p role="status" data-testid="thread-notice" className="text-sm text-green-700">
              {notice}
            </p>
          ) : null}
          {banner ? (
            <p data-testid="thread-banner" className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {banner}
            </p>
          ) : null}
        </div>

        {hasOlder ? (
          <Button variant="outline" size="sm" className="mx-auto my-2" data-testid="thread-older" onClick={() => void loadOlder()}>
            Load earlier messages
          </Button>
        ) : null}

        <ol className="flex-1 space-y-2 py-2" aria-label="Messages" data-testid="thread-messages">
          {messages.map((message) => (
            <li key={message.id} className={`flex ${message.mine ? 'justify-end' : 'justify-start'}`}>
              <div
                data-testid="message"
                data-mine={message.mine ? 'true' : 'false'}
                data-pending={message.id.startsWith('pending:') ? 'true' : 'false'}
                className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${message.mine ? 'bg-brand-primary text-white' : 'bg-white text-brand-charcoal border border-brand-border'} `}
              >
                {message.deleted ? (
                  <em>Message deleted</em>
                ) : (
                  <span className="whitespace-pre-wrap break-words">{message.content}</span>
                )}
                <span className={`mt-1 flex items-center justify-end gap-2 text-[11px] ${message.mine ? 'text-white' : 'text-brand-muted'}`}>
                  {message.id.startsWith('pending:') ? 'Sending...' : formatMessageTime(message.createdAt)}
                  {message.id === seen ? <span data-testid="message-seen">Seen</span> : null}
                  {message.mine && !message.deleted && !message.id.startsWith('pending:') ? (
                    <button
                      type="button"
                      data-testid="message-delete"
                      onClick={() => void removeMessage(message)}
                      className="underline"
                      aria-label="Delete this message"
                    >
                      Delete
                    </button>
                  ) : null}
                </span>
              </div>
            </li>
          ))}
        </ol>
        {feed.typing ? (
          <p data-testid="thread-typing" role="status" className="px-1 text-xs text-brand-muted">
            {conversation?.counterpart.firstName ?? 'They'} is typing...
          </p>
        ) : null}
        <div ref={bottomRef} />

        {canSend ? (
          <form onSubmit={submit} className="sticky bottom-0 space-y-2 border-t border-brand-border bg-brand-canvas py-3">
            <ErrorNotice error={sendError} testId="send-error" />
            <div className="flex items-end gap-2">
              <label htmlFor="composer" className="sr-only">
                Write a message
              </label>
              <textarea
                id="composer"
                data-testid="composer"
                value={draft}
                maxLength={MAX_MESSAGE_LENGTH}
                onChange={(event) => {
                  setDraft(event.target.value);
                  feed.notifyTyping(event.target.value !== '');
                }}
                onKeyDown={onComposerKey}
                rows={2}
                placeholder="Write a message"
                className="min-h-[2.75rem] flex-1 resize-none rounded-xl border border-brand-border px-3 py-2 text-sm"
              />
              <Button type="submit" data-testid="send" disabled={sending || draft.trim() === ''}>
                Send
              </Button>
            </div>
          </form>
        ) : null}
      </main>

      {contactPrompt ? (
        <ConfirmDialog
          title="Share your contact details? Your message contains a phone number, email or link."
          confirmLabel="Share and send"
          busyLabel="Sending..."
          busy={sending}
          error={null}
          onConfirm={() => void deliver(contactPrompt.clientMessageId, contactPrompt.content, true)}
          onClose={() => setContactPrompt(null)}
        />
      ) : null}
      {dialog === 'report' ? (
        <ReportDialog busy={dialogBusy} error={dialogError} onSubmit={(r, d) => void report(r, d)} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'block' && conversation ? (
        <ConfirmDialog
          title={`Block ${conversation.counterpart.firstName}? Neither of you will see the other, and this conversation ends.`}
          confirmLabel="Block"
          busyLabel="Blocking..."
          busy={dialogBusy}
          error={dialogError}
          onConfirm={() => void block()}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}

/** /chat/with/:profileRef opens (or creates) the conversation, then shows it. */
export function ChatStartPage({ token }: { token: string }) {
  const { profileRef = '' } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState<FriendlyError | null>(null);

  useEffect(() => {
    let active = true;
    api.openConversation(token, profileRef).then(
      (conversation) => {
        if (active) navigate(`/chat/${conversation.id}`, { replace: true });
      },
      (err) => {
        if (active) setError(describeError(err, 'chat'));
      },
    );
    return () => {
      active = false;
    };
  }, [navigate, profileRef, token]);

  return (
    <div className="min-h-screen bg-brand-canvas px-4 py-8 text-brand-charcoal">
      <main className="mx-auto max-w-md space-y-4">
        {error ? (
          <>
            <ErrorNotice error={error} testId="chat-start-error" />
            <Link to="/interests" className="text-sm font-semibold text-brand-primary underline">
              Back to interests
            </Link>
          </>
        ) : (
          <p role="status" className="text-sm text-brand-muted">
            Opening the conversation...
          </p>
        )}
      </main>
    </div>
  );
}
