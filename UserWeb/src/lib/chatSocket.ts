import type { Socket } from 'socket.io-client';
import { env } from '../config/env';

/** Where the real-time endpoint lives, derived from the API base (`<origin><basePath>/socket.io`). */
export function socketEndpoint(apiBaseUrl: string): { origin: string; path: string } {
  const url = new URL(apiBaseUrl);
  return { origin: url.origin, path: `${url.pathname.replace(/\/+$/, '')}/socket.io` };
}

/**
 * Opens the chat socket. The client library is loaded on demand so it is not
 * part of the initial bundle; the browser reconnects on its own and the page
 * catches up through REST whenever the socket (re)connects.
 */
export async function openChatSocket(token: string): Promise<Socket> {
  const { io } = await import('socket.io-client');
  const { origin, path } = socketEndpoint(env.apiBaseUrl);
  return io(origin, {
    path,
    auth: { token },
    transports: ['websocket'],
    reconnectionDelay: 1_000,
    reconnectionDelayMax: 15_000,
  });
}
