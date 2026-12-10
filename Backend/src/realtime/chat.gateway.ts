import { Inject, Logger, type OnModuleDestroy } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayInit,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Server, Socket } from 'socket.io';
import { ApiException } from '../common/api-error';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import type { AuthTokenPayload } from '../auth/auth.types';
import { ChatEvents, type ChatEvent } from '../chat/chat-events';
import { ChatService } from '../chat/chat.service';
import { PRESENCE_STORE, PresenceUnavailableError, REALTIME_REDIS, RedisPresenceStore, type PresenceStore, type RealtimeRedis } from './presence';
import { isOriginAllowed } from './origin';
import { SocketRateLimiter } from './socket-rate-limit';
import { TypingThrottle } from './typing-throttle';

export const REALTIME_PATH = '/api/v1/socket.io';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface SocketData {
  userId: string;
  expiresAt: number;
  expiry?: NodeJS.Timeout;
  /** Re-checks the session now and then: logout-all, a password change or a suspension must end an open socket too. */
  recheck?: NodeJS.Timeout;
}

/** How often an open socket's session is checked again. */
export const SESSION_RECHECK_MS = 2 * 60_000;

/** What a client gets back from `message:send` and the other acked events. */
export type Ack<T> = ({ ok: true } & T) | { ok: false; code: string; message: string; details: unknown; retryAfter?: number };

function failure(error: unknown): Ack<never> {
  if (error instanceof ApiException) {
    const retry = error.headers['Retry-After'];
    return {
      ok: false,
      code: error.code,
      message: error.message,
      details: error.details,
      ...(retry ? { retryAfter: Number(retry) } : {}),
    };
  }
  return { ok: false, code: 'INTERNAL_ERROR', message: 'Something went wrong on our side. Please try again in a moment.', details: null };
}

const room = (userId: string) => `user:${userId}`;


/**
 * Real-time chat (spec/06 7.3). Sockets are an optimisation: every action
 * here is the REST service's action, and a client that misses an event catches
 * up through the REST `after` cursor. The handshake is authenticated with the
 * member's access token under the same session-version rule as REST.
 */
@WebSocketGateway({
  path: REALTIME_PATH,
  cors: { origin: env.isProduction ? env.security.realtimeAllowedOrigins : '*', credentials: true },
  allowRequest: (request: { headers: { origin?: string } }, callback: (error: string | null | undefined, success: boolean) => void) =>
    isOriginAllowed(request.headers.origin, env.isDeployed, env.security.realtimeAllowedOrigins) ? callback(null, true) : callback('origin not allowed', false),
  // A message is at most 2000 characters; nothing here needs a larger frame.
  maxHttpBufferSize: 64 * 1024,
})
export class ChatGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy {
  private readonly logger = new Logger(ChatGateway.name);
  private readonly typing = new TypingThrottle();
  private readonly limiter = new SocketRateLimiter();
  private unsubscribe: (() => void) | null = null;

  @WebSocketServer() server!: Server;

  constructor(
    private readonly jwt: JwtService,
    private readonly db: DatabaseService,
    private readonly chat: ChatService,
    private readonly events: ChatEvents,
    @Inject(PRESENCE_STORE) private readonly presence: PresenceStore,
    @Inject(REALTIME_REDIS) private readonly redis: RealtimeRedis | null,
  ) {
    this.unsubscribe = this.events.subscribe((event) => this.fanOut(event));
  }

  /** With REALTIME_REDIS on, rooms and emits reach sockets held by every API instance. */
  afterInit(server: Server): void {
    if (this.redis) server.adapter(createAdapter(this.redis.pub, this.redis.sub));
  }

  async onModuleDestroy(): Promise<void> {
    this.unsubscribe?.();
    if (this.presence instanceof RedisPresenceStore) this.presence.stop();
    if (this.redis) await Promise.allSettled([this.redis.pub.quit(), this.redis.sub.quit()]);
  }

  // ---------- connection ----------

  async handleConnection(socket: Socket): Promise<void> {
    try {
      const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
      if (typeof token !== 'string' || token === '') throw new Error('no token');
      const payload = await this.jwt.verifyAsync<AuthTokenPayload & { exp: number }>(token, { secret: env.jwt.secret });
      if (!payload.role) throw new Error('not an access token');
      const member = await this.db.query(
        `SELECT "sessionVersion", "deletionScheduledPurgeAt", "accountStatus" FROM "Users" WHERE "id" = $1`,
        [payload.sub],
      );
      const row = member.rows[0];
      if (!row || row.sessionVersion !== (payload.sv ?? 0) || row.deletionScheduledPurgeAt || row.accountStatus !== 'active') {
        throw new Error('session ended');
      }
      const data = socket.data as SocketData;
      data.userId = payload.sub;
      data.expiresAt = payload.exp * 1000;
      // The access token ends the socket with it; the client reconnects with a fresh token.
      // setTimeout overflows (and fires at once) past about 24.8 days, so very long token lifetimes are clamped.
      data.expiry = setTimeout(() => socket.disconnect(true), Math.min(Math.max(0, data.expiresAt - Date.now()), 2_000_000_000));
      data.recheck = setInterval(() => void this.stillSignedIn(socket, payload.sub, payload.sv ?? 0), SESSION_RECHECK_MS);
      data.recheck.unref?.();
      await socket.join(room(payload.sub));
      let first: boolean;
      try {
        first = await this.presence.connect(payload.sub, socket.id);
      } catch (cause) {
        throw new PresenceUnavailableError((cause as Error).message);
      }
      if (first) void this.announcePresence(payload.sub, true);
      // The client sees 'connect' before this check finishes; events sent earlier are refused, so it waits for 'ready'.
      socket.emit('ready');
    } catch (error) {
      if (error instanceof PresenceUnavailableError) {
        // Not an authentication problem: the client must not sign the member out because the presence store blinked.
        socket.emit('realtime:unavailable', { code: 'REALTIME_UNAVAILABLE', message: 'Live updates are unavailable right now.' });
      } else {
        socket.emit('auth:error', { code: 'UNAUTHORIZED', message: 'Your session has ended. Please sign in again.' });
      }
      socket.disconnect(true);
    }
  }

  /** Closes the socket when the member signed out everywhere, changed the password or was suspended since it connected. */
  private async stillSignedIn(socket: Socket, userId: string, sessionVersion: number): Promise<void> {
    try {
      const { rows } = await this.db.query(`SELECT "sessionVersion", "deletionScheduledPurgeAt", "accountStatus" FROM "Users" WHERE "id" = $1`, [userId]);
      const row = rows[0];
      if (!row || row.sessionVersion !== sessionVersion || row.deletionScheduledPurgeAt || row.accountStatus !== 'active') {
        socket.emit('auth:error', { code: 'UNAUTHORIZED', message: 'Your session has ended. Please sign in again.' });
        socket.disconnect(true);
      }
    } catch {
      // A database hiccup is not a sign-out: try again at the next check.
    }
  }

  async handleDisconnect(socket: Socket): Promise<void> {
    this.limiter.forget(socket.id);
    const data = socket.data as Partial<SocketData>;
    if (data.expiry) clearTimeout(data.expiry);
    if (data.recheck) clearInterval(data.recheck);
    if (!data.userId) return;
    try {
      if (await this.presence.disconnect(data.userId, socket.id)) void this.announcePresence(data.userId, false);
    } catch (error) {
      this.logger.warn(`Presence update failed: ${(error as Error).message}`);
    }
  }

  /** Every client event passes through here first: a socket that floods is slowed, then closed. */
  private throttled(socket: Socket): Ack<never> | null {
    const verdict = this.limiter.check(socket.id, Date.now());
    if (verdict.ok) return null;
    if (verdict.disconnect) socket.disconnect(true);
    return { ok: false, code: 'RATE_LIMITED', message: 'You are sending too fast. Please slow down.', details: null, retryAfter: verdict.retryAfterSeconds };
  }

  private userOf(socket: Socket): string | null {
    return (socket.data as Partial<SocketData>).userId ?? null;
  }

  // ---------- client -> server ----------

  /** Persisted first, then acknowledged; the broadcast is the service's own post-commit event. */
  @SubscribeMessage('message:send')
  async onSend(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: { conversationId?: unknown; clientMessageId?: unknown; content?: unknown; confirmContact?: unknown },
  ): Promise<Ack<{ message: unknown; replayed: boolean }>> {
    const me = this.userOf(socket);
    if (!me) return failure(new ApiException(401, 'UNAUTHORIZED', 'Your session has ended.'));
    const slow = this.throttled(socket);
    if (slow) return slow;
    if (typeof body?.conversationId !== 'string' || typeof body.clientMessageId !== 'string' || !UUID.test(body.clientMessageId) || typeof body.content !== 'string') {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'Request validation failed.', details: null };
    }
    try {
      const result = await this.chat.send(me, body.conversationId, {
        clientMessageId: body.clientMessageId,
        content: body.content,
        confirmContact: body.confirmContact === true,
      });
      return { ok: true, message: result.message, replayed: result.replayed };
    } catch (error) {
      return failure(error);
    }
  }

  @SubscribeMessage('message:read')
  async onRead(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: { conversationId?: unknown; upToMessageId?: unknown },
  ): Promise<Ack<{ updated: number }>> {
    const me = this.userOf(socket);
    if (!me) return failure(new ApiException(401, 'UNAUTHORIZED', 'Your session has ended.'));
    const slow = this.throttled(socket);
    if (slow) return slow;
    if (typeof body?.conversationId !== 'string') return { ok: false, code: 'VALIDATION_ERROR', message: 'Request validation failed.', details: null };
    try {
      const result = await this.chat.markRead(me, body.conversationId, typeof body.upToMessageId === 'string' ? body.upToMessageId : undefined);
      return { ok: true, updated: result.updated };
    } catch (error) {
      return failure(error);
    }
  }

  /** Ephemeral: relayed only to the other participant, at most once per 3 seconds, never stored. */
  @SubscribeMessage('typing:start')
  async onTypingStart(@ConnectedSocket() socket: Socket, @MessageBody() body: { conversationId?: unknown }): Promise<Ack<object>> {
    return this.relayTyping(socket, body, true);
  }

  @SubscribeMessage('typing:stop')
  async onTypingStop(@ConnectedSocket() socket: Socket, @MessageBody() body: { conversationId?: unknown }): Promise<Ack<object>> {
    return this.relayTyping(socket, body, false);
  }

  private async relayTyping(socket: Socket, body: { conversationId?: unknown }, typing: boolean): Promise<Ack<object>> {
    const me = this.userOf(socket);
    if (!me) return failure(new ApiException(401, 'UNAUTHORIZED', 'Your session has ended.'));
    const slow = this.throttled(socket);
    if (slow) return slow;
    if (typeof body?.conversationId !== 'string') return { ok: false, code: 'VALIDATION_ERROR', message: 'Request validation failed.', details: null };
    try {
      const other = await this.chat.liveCounterpartOf(me, body.conversationId);
      if (typing ? this.typing.allow(me, body.conversationId, Date.now()) : (this.typing.reset(me, body.conversationId), true)) {
        this.server.to(room(other)).emit('typing', { conversationId: body.conversationId, typing });
      }
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  }

  /** Is the other participant online right now? */
  @SubscribeMessage('presence:get')
  async onPresence(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: { conversationId?: unknown },
  ): Promise<Ack<{ online: boolean }>> {
    const me = this.userOf(socket);
    if (!me) return failure(new ApiException(401, 'UNAUTHORIZED', 'Your session has ended.'));
    const slow = this.throttled(socket);
    if (slow) return slow;
    if (typeof body?.conversationId !== 'string') return { ok: false, code: 'VALIDATION_ERROR', message: 'Request validation failed.', details: null };
    try {
      return { ok: true, online: await this.presence.isOnline(await this.chat.liveCounterpartOf(me, body.conversationId)) };
    } catch (error) {
      return failure(error);
    }
  }

  // ---------- server -> client ----------

  private fanOut(event: ChatEvent): void {
    const { userIds, ...rest } = event;
    for (const userId of userIds) {
      // The stored view is written from the sender's side; each recipient gets their own.
      const payload =
        event.type === 'message:new'
          ? {
              ...rest,
              message: {
                ...event.message,
                mine: userId === event.senderId,
                clientMessageId: userId === event.senderId ? event.message.clientMessageId : null,
              },
            }
          : rest;
      this.server?.to(room(userId)).emit(event.type, payload);
    }
  }

  /**
   * Tells each active conversation partner that the member came online or went
   * offline. Only `online` is shared, only with partners of an active
   * conversation, and never `lastSeen` (there is no privacy setting to honour
   * it, so it is not collected).
   */
  private async announcePresence(userId: string, online: boolean): Promise<void> {
    try {
      for (const { conversationId, counterpartId } of await this.chat.activeCounterparts(userId)) {
        this.server?.to(room(counterpartId)).emit('presence', { conversationId, online });
      }
    } catch (error) {
      this.logger.warn(`Presence update failed: ${(error as Error).message}`);
    }
  }
}
