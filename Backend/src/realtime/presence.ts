/**
 * Who is connected right now. A member may have several sockets (phone, laptop,
 * two tabs); they are online while at least one is open. One API instance uses
 * the in-memory store; several instances share the Redis store (decision D3,
 * REALTIME_REDIS=true).
 */
export interface PresenceStore {
  /** Resolves true when this was the member's first socket (they just came online). */
  connect(userId: string, socketId: string): Promise<boolean>;
  /** Resolves true when this was the member's last socket (they just went offline). */
  disconnect(userId: string, socketId: string): Promise<boolean>;
  isOnline(userId: string): Promise<boolean>;
}

export class InMemoryPresenceStore implements PresenceStore {
  private readonly sockets = new Map<string, Set<string>>();

  async connect(userId: string, socketId: string): Promise<boolean> {
    const set = this.sockets.get(userId) ?? new Set<string>();
    const first = set.size === 0;
    set.add(socketId);
    this.sockets.set(userId, set);
    return first;
  }

  async disconnect(userId: string, socketId: string): Promise<boolean> {
    const set = this.sockets.get(userId);
    if (!set || !set.delete(socketId)) return false;
    if (set.size > 0) return false;
    this.sockets.delete(userId);
    return true;
  }

  async isOnline(userId: string): Promise<boolean> {
    return (this.sockets.get(userId)?.size ?? 0) > 0;
  }
}

/** The few Redis commands the store needs, so tests can run against a real server or a fake. */
export interface PresenceRedis {
  zAdd(key: string, member: { score: number; value: string }): Promise<unknown>;
  zRem(key: string, member: string): Promise<unknown>;
  zRemRangeByScore(key: string, min: number | string, max: number | string): Promise<unknown>;
  zCard(key: string): Promise<number>;
  pExpire(key: string, ms: number): Promise<unknown>;
  /** Runs a Lua script atomically (node-redis `eval`). */
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

/**
 * Each presence change is one Lua script, so it is atomic across API instances: two sockets of the same member connecting
 * at the same moment cannot both be told "first socket", and a disconnect cannot be told "last socket" twice.
 * ARGV: now, expiry, socketId, keyTtl.  Returns how many live sockets there were BEFORE the add.
 */
export const CONNECT_SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
local before = redis.call('ZCARD', KEYS[1])
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[3])
redis.call('PEXPIRE', KEYS[1], ARGV[4])
return before`;
/** ARGV: now, socketId. Returns how many live sockets remain. */
export const DISCONNECT_SCRIPT = `
redis.call('ZREM', KEYS[1], ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
return redis.call('ZCARD', KEYS[1])`;
/** ARGV: expiry, keyTtl, socketId... Re-scores this instance's sockets of one member in one step. */
export const REFRESH_SCRIPT = `
for i = 3, #ARGV do redis.call('ZADD', KEYS[1], ARGV[1], ARGV[i]) end
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1`;

/** A socket counts as connected for this long unless its instance refreshes it (so a crashed instance's sockets fade out). */
export const PRESENCE_TTL_MS = 90_000;
export const PRESENCE_REFRESH_MS = 30_000;

/**
 * Presence shared by every API instance. Each member has a sorted set of socket ids scored by when the entry expires;
 * the instance holding a socket refreshes it every 30 s. If an instance dies its sockets simply expire, so members are
 * never shown online forever.
 */
export class RedisPresenceStore implements PresenceStore {
  private readonly local = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly redis: PresenceRedis,
    private readonly now: () => number = Date.now,
    private readonly prefix = 'presence:',
  ) {}

  private key(userId: string) {
    return `${this.prefix}${userId}`;
  }

  private async live(userId: string): Promise<number> {
    await this.redis.zRemRangeByScore(this.key(userId), '-inf', this.now());
    return this.redis.zCard(this.key(userId));
  }

  async connect(userId: string, socketId: string): Promise<boolean> {
    const now = this.now();
    const before = await this.redis.eval(CONNECT_SCRIPT, {
      keys: [this.key(userId)],
      arguments: [String(now), String(now + PRESENCE_TTL_MS), socketId, String(PRESENCE_TTL_MS * 2)],
    });
    this.local.set(socketId, userId);
    return Number(before) === 0;
  }

  async disconnect(userId: string, socketId: string): Promise<boolean> {
    if (this.local.get(socketId) !== userId) return false;
    this.local.delete(socketId);
    const remaining = await this.redis.eval(DISCONNECT_SCRIPT, { keys: [this.key(userId)], arguments: [String(this.now()), socketId] });
    return Number(remaining) === 0;
  }

  async isOnline(userId: string): Promise<boolean> {
    return (await this.live(userId)) > 0;
  }

  /** Keeps this instance's sockets alive. */
  async refresh(): Promise<void> {
    const expires = this.now() + PRESENCE_TTL_MS;
    const byUser = new Map<string, string[]>();
    for (const [socketId, userId] of this.local) byUser.set(userId, [...(byUser.get(userId) ?? []), socketId]);
    // One atomic step per member, all members at once (not one round trip after another).
    await Promise.all(
      [...byUser].map(([userId, sockets]) =>
        this.redis.eval(REFRESH_SCRIPT, { keys: [this.key(userId)], arguments: [String(expires), String(PRESENCE_TTL_MS * 2), ...sockets] }),
      ),
    );
  }

  start(): void {
    this.timer ??= setInterval(() => void this.refresh().catch(() => undefined), PRESENCE_REFRESH_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** A Redis connection as realtime uses it: presence commands, plus quit on shutdown. */
export type RealtimeRedisClient = PresenceRedis & { quit(): Promise<unknown> };

/** Redis connections for several API instances; null with REALTIME_REDIS off (one instance). */
export interface RealtimeRedis {
  pub: RealtimeRedisClient;
  sub: RealtimeRedisClient;
}

/** The presence store could not be reached (for example Redis is down). Not an authentication failure. */
export class PresenceUnavailableError extends Error {}

export const PRESENCE_STORE = Symbol('PRESENCE_STORE');
export const REALTIME_REDIS = Symbol('REALTIME_REDIS');
