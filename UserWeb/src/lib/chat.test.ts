import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../types';
import { lastSeenId, lastServerId, mergeMessages, newClientMessageId, pendingMessage } from './chat';

const msg = (id: string, at: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  conversationId: 'c',
  mine: false,
  type: 'text',
  content: id,
  deleted: false,
  clientMessageId: null,
  createdAt: at,
  readAt: null,
  ...extra,
});

describe('mergeMessages', () => {
  it('keeps one row per id, oldest first', () => {
    const a = msg('a', '2026-12-06T10:00:00.000Z');
    const b = msg('b', '2026-12-06T10:01:00.000Z');
    expect(mergeMessages([b], [a, b]).map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('replaces the pending row once the server acknowledges the same clientMessageId', () => {
    const pending = pendingMessage('c', 'k1', 'hi', new Date('2026-12-06T10:00:00.000Z'));
    const acked = msg('srv-1', '2026-12-06T10:00:01.000Z', { mine: true, clientMessageId: 'k1', content: 'hi' });
    const merged = mergeMessages([pending], [acked]);
    expect(merged.map((m) => m.id)).toEqual(['srv-1']);
  });

  it('a newer server copy (deleted, read) replaces the old one', () => {
    const old = msg('a', '2026-12-06T10:00:00.000Z');
    const deleted = msg('a', '2026-12-06T10:00:00.000Z', { deleted: true, content: null });
    expect(mergeMessages([old], [deleted])[0].deleted).toBe(true);
  });
});

describe('cursors and receipts', () => {
  it('lastServerId skips pending rows', () => {
    const rows = [msg('a', '1'), pendingMessage('c', 'k', 'x', new Date())];
    expect(lastServerId(rows)).toBe('a');
    expect(lastServerId([])).toBeNull();
  });

  it('lastSeenId is my newest read message', () => {
    const rows = [
      msg('a', '1', { mine: true, readAt: '2' }),
      msg('b', '2', { mine: true, readAt: '3' }),
      msg('c', '3', { mine: true }),
      msg('d', '4'),
    ];
    expect(lastSeenId(rows)).toBe('b');
  });

  it('client message ids are v4 UUIDs', () => {
    expect(newClientMessageId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
