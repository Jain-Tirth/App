/** spec/06 7.3: typing events are ephemeral and limited to one per 3 seconds. */
export const TYPING_INTERVAL_MS = 3_000;

/** Per member and conversation; stale entries are dropped as it is used. */
export class TypingThrottle {
  private readonly last = new Map<string, number>();

  constructor(private readonly intervalMs = TYPING_INTERVAL_MS) {}

  /** True when this event may be relayed (and records it). */
  allow(userId: string, conversationId: string, now: number): boolean {
    const key = `${userId}:${conversationId}`;
    const previous = this.last.get(key);
    if (previous !== undefined && now - previous < this.intervalMs) return false;
    this.last.set(key, now);
    if (this.last.size > 5_000) {
      for (const [entry, at] of this.last) if (now - at >= this.intervalMs) this.last.delete(entry);
    }
    return true;
  }

  /** Typing stopped: the next start is allowed at once. */
  reset(userId: string, conversationId: string): void {
    this.last.delete(`${userId}:${conversationId}`);
  }
}
