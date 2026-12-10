import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { openChatSocket } from './chatSocket';

/** REST polling cadence while the thread is open and visible and the socket is down. */
export const CATCH_UP_MS = 4_000;
export const RECEIPTS_MS = 15_000;
/** Safety-net cadence while the socket is connected. */
export const CONNECTED_CATCH_UP_MS = 30_000;
/** A typing indicator disappears if no refresh arrives. */
export const TYPING_EXPIRY_MS = 6_000;
/** The sender repeats `typing:start` at most this often. */
const TYPING_SEND_MS = 3_000;

export interface ChatFeedOptions {
  token: string;
  conversationId: string;
  /** Fetch everything after the newest known message (exactly once, in order). */
  onCatchUp: () => Promise<void>;
  /** Refresh read receipts and deletions on the loaded page. */
  onReceipts: () => Promise<void>;
  /** The conversation was frozen, closed or reopened. */
  onStatusChange: () => void;
}

export interface ChatFeed {
  connected: boolean;
  /** The other member is typing right now. */
  typing: boolean;
  /** The other member is online; null when unknown. */
  online: boolean | null;
  /** Call on every draft change (true) and when the draft is cleared or sent (false). */
  notifyTyping: (typing: boolean) => void;
}

/**
 * Keeps an open thread current. The socket only signals "something changed";
 * every update still goes through the REST cursor, so nothing is missed or
 * duplicated whatever transport delivers it. Without a socket it polls.
 */
export function useChatFeed({ token, conversationId, onCatchUp, onReceipts, onStatusChange }: ChatFeedOptions): ChatFeed {
  const handlers = useRef({ onCatchUp, onReceipts, onStatusChange });
  handlers.current = { onCatchUp, onReceipts, onStatusChange };
  const [connected, setConnected] = useState(false);
  const [typing, setTyping] = useState(false);
  const [online, setOnline] = useState<boolean | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const lastTypingSent = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let typingTimer: number | undefined;
    const catchUp = () => void handlers.current.onCatchUp().catch(() => undefined);

    void openChatSocket(token)
      .then((socket) => {
        if (cancelled) {
          socket.disconnect();
          return;
        }
        socketRef.current = socket;
        socket.on('connect', () => {
          setConnected(true);
          catchUp();
        });
        // Sent by the server once the sign-in check is done; asking about presence before that is refused.
        socket.on('ready', () => {
          socket.emit('presence:get', { conversationId }, (ack: { ok?: boolean; online?: boolean }) => {
            if (ack?.ok) setOnline(ack.online ?? false);
          });
        });
        socket.on('disconnect', () => {
          setConnected(false);
          setTyping(false);
        });
        const mine = (event: { conversationId?: string }) => event?.conversationId === conversationId;
        socket.on('message:new', (event) => {
          if (!mine(event)) return;
          setTyping(false);
          catchUp();
        });
        socket.on('message:read', (event) => {
          if (mine(event)) void handlers.current.onReceipts().catch(() => undefined);
        });
        socket.on('message:deleted', (event) => {
          if (mine(event)) void handlers.current.onReceipts().catch(() => undefined);
        });
        socket.on('conversation:status', (event) => {
          if (mine(event)) handlers.current.onStatusChange();
        });
        socket.on('presence', (event) => {
          if (mine(event)) setOnline(Boolean(event.online));
        });
        socket.on('typing', (event: { conversationId?: string; typing?: boolean }) => {
          if (!mine(event)) return;
          window.clearTimeout(typingTimer);
          setTyping(Boolean(event.typing));
          if (event.typing) typingTimer = window.setTimeout(() => setTyping(false), TYPING_EXPIRY_MS);
        });
      })
      // The socket is an optimisation; if it cannot load, polling below keeps the thread current.
      .catch(() => undefined);

    return () => {
      cancelled = true;
      window.clearTimeout(typingTimer);
      socketRef.current?.disconnect();
      socketRef.current = null;
      setConnected(false);
      setTyping(false);
      setOnline(null);
    };
  }, [token, conversationId]);

  useEffect(() => {
    const visible = () => document.visibilityState === 'visible';
    const catchUp = window.setInterval(() => {
      if (visible()) void handlers.current.onCatchUp().catch(() => undefined);
    }, connected ? CONNECTED_CATCH_UP_MS : CATCH_UP_MS);
    const receipts = window.setInterval(() => {
      if (visible()) {
        void handlers.current.onReceipts().catch(() => undefined);
        handlers.current.onStatusChange();
      }
    }, RECEIPTS_MS);
    const onFocus = () => void handlers.current.onCatchUp().catch(() => undefined);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(catchUp);
      window.clearInterval(receipts);
      window.removeEventListener('focus', onFocus);
    };
  }, [conversationId, connected]);

  const notifyTyping = useCallback(
    (isTyping: boolean) => {
      const socket = socketRef.current;
      if (!socket?.connected) return;
      const now = Date.now();
      if (isTyping) {
        if (now - lastTypingSent.current < TYPING_SEND_MS) return;
        lastTypingSent.current = now;
        socket.emit('typing:start', { conversationId });
      } else {
        lastTypingSent.current = 0;
        socket.emit('typing:stop', { conversationId });
      }
    },
    [conversationId],
  );

  return { connected, typing, online, notifyTyping };
}
