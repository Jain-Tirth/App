/** One socket may send at most this many events in the window (SEC-33). Real chatting is far below it. */
export const SOCKET_EVENT_LIMIT = 30;
export const SOCKET_WINDOW_MS = 10_000;
/** Going over the limit this many times in a row closes the socket. */
export const SOCKET_MAX_STRIKES = 3;

export type SocketVerdict = { ok: true } | { ok: false; retryAfterSeconds: number; disconnect: boolean };

/**
 * A sliding window per socket id. Each socket is judged on its own, so one noisy client cannot use up
 * another's allowance. Entries are removed when the socket goes (`forget`).
 */
export class SocketRateLimiter {
  private readonly events = new Map<string, number[]>();
  private readonly strikes = new Map<string, number>();

  constructor(
    private readonly limit = SOCKET_EVENT_LIMIT,
    private readonly windowMs = SOCKET_WINDOW_MS,
    private readonly maxStrikes = SOCKET_MAX_STRIKES,
  ) {}

  check(socketId: string, now: number): SocketVerdict {
    const recent = (this.events.get(socketId) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= this.limit) {
      this.events.set(socketId, recent);
      const strikes = (this.strikes.get(socketId) ?? 0) + 1;
      this.strikes.set(socketId, strikes);
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + this.windowMs - now) / 1000)), disconnect: strikes >= this.maxStrikes };
    }
    recent.push(now);
    this.events.set(socketId, recent);
    this.strikes.delete(socketId);
    return { ok: true };
  }

  forget(socketId: string): void {
    this.events.delete(socketId);
    this.strikes.delete(socketId);
  }
}
