import { Injectable } from '@nestjs/common';
import type { ConversationStatus, MessageView } from './chat.service';

/** Every event names the members to tell: both participants (the sender's other devices too). */
export type ChatEvent =
  | { type: 'message:new'; conversationId: string; userIds: string[]; senderId: string; message: MessageView }
  | { type: 'message:read'; conversationId: string; userIds: string[]; readerId: string; readAt: string }
  | { type: 'message:deleted'; conversationId: string; userIds: string[]; senderId: string; messageId: string }
  | { type: 'conversation:status'; conversationId: string; userIds: string[]; status: ConversationStatus };

/**
 * In-process fan-out of persisted chat changes. ChatService publishes only
 * after the database write commits; the realtime gateway subscribes. Delivery
 * is best effort: a listener that throws never breaks the request, and a
 * client that missed an event catches up through the REST `after` cursor.
 */
@Injectable()
export class ChatEvents {
  private readonly listeners = new Set<(event: ChatEvent) => void>();

  subscribe(listener: (event: ChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(event: ChatEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Realtime is an optimisation; REST is the source of truth (spec/06 7.3).
      }
    }
  }
}
