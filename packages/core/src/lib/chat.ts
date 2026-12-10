import type { ChatMessage, ReportReason } from '../types';

/** Merges a page into the thread: one row per id, oldest first. A server row replaces a pending one with the same clientMessageId. */
export function mergeMessages(current: readonly ChatMessage[], incoming: readonly ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  const clientIds = new Set(incoming.map((m) => m.clientMessageId).filter((id): id is string => Boolean(id)));
  for (const message of current) {
    if (message.id.startsWith('pending:') && message.clientMessageId && clientIds.has(message.clientMessageId)) continue;
    byId.set(message.id, message);
  }
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) =>
    a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt),
  );
}

/** The newest message that came from the server (for the `after` reconnect cursor). */
export function lastServerId(messages: readonly ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (!messages[i].id.startsWith('pending:')) return messages[i].id;
  }
  return null;
}

/** A message the member typed and that is waiting for the server's acknowledgement. */
export function pendingMessage(conversationId: string, clientMessageId: string, content: string, now: Date): ChatMessage {
  return {
    id: `pending:${clientMessageId}`,
    conversationId,
    mine: true,
    type: 'text',
    content,
    deleted: false,
    clientMessageId,
    createdAt: now.toISOString(),
    readAt: null,
  };
}

/** "Seen" under the newest of my messages the other side has read. */
export function lastSeenId(messages: readonly ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.mine && message.readAt) return message.id;
  }
  return null;
}

export function formatMessageTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export const REPORT_OPTIONS: ReadonlyArray<{ value: ReportReason; label: string }> = [
  { value: 'harassment', label: 'Harassment or abuse' },
  { value: 'spam', label: 'Spam' },
  { value: 'scam', label: 'Scam or asking for money' },
  { value: 'fakeProfile', label: 'Fake profile' },
  { value: 'inappropriatePhoto', label: 'Inappropriate photo' },
  { value: 'underage', label: 'Looks under age' },
  { value: 'other', label: 'Something else' },
];

export const MAX_MESSAGE_LENGTH = 2000;

/** A random UUID v4 for the idempotent clientMessageId. */
export function newClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
