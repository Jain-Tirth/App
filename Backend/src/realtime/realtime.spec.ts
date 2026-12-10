import { createClient } from 'redis';
import { CONNECT_SCRIPT, DISCONNECT_SCRIPT, InMemoryPresenceStore, PRESENCE_TTL_MS, REFRESH_SCRIPT, RedisPresenceStore, type PresenceRedis, type PresenceStore } from './presence';
import { TypingThrottle } from './typing-throttle';

/** A tiny in-memory stand-in for the Redis sorted-set commands the store uses. */
class FakeRedis implements PresenceRedis {
  readonly sets = new Map<string, Map<string, number>>();
  async zAdd(key: string, member: { score: number; value: string }) {
    const set = this.sets.get(key) ?? new Map<string, number>();
    set.set(member.value, member.score);
    this.sets.set(key, set);
  }
  async zRem(key: string, member: string) {
    this.sets.get(key)?.delete(member);
  }
  async zRemRangeByScore(key: string, _min: number | string, max: number | string) {
    for (const [value, score] of this.sets.get(key) ?? []) if (score <= Number(max)) this.sets.get(key)!.delete(value);
  }
  async zCard(key: string) {
    return this.sets.get(key)?.size ?? 0;
  }
  async pExpire() {
    return 1;
  }
  /** Understands exactly the three presence scripts (the real thing runs them in Redis; see the real-Redis contract below). */
  async eval(script: string, { keys, arguments: argv }: { keys: string[]; arguments: string[] }) {
    // No await inside: like Redis, a script runs to the end before anything else can touch the data.
    const key = keys[0];
    const set = this.sets.get(key) ?? new Map<string, number>();
    this.sets.set(key, set);
    const expire = (upTo: number) => { for (const [value, score] of set) if (score <= upTo) set.delete(value); };
    if (script === CONNECT_SCRIPT) {
      expire(Number(argv[0]));
      const before = set.size;
      set.set(argv[2], Number(argv[1]));
      return before;
    }
    if (script === DISCONNECT_SCRIPT) {
      set.delete(argv[1]);
      expire(Number(argv[0]));
      return set.size;
    }
    if (script === REFRESH_SCRIPT) {
      for (const socket of argv.slice(2)) set.set(socket, Number(argv[0]));
      return 1;
    }
    throw new Error('unknown script');
  }
}

function presenceContract(name: string, make: () => Promise<{ store: PresenceStore; done?: () => Promise<void> }>) {
  describe(name, () => {
    it('is online from the first socket until the last one closes', async () => {
      const { store, done } = await make();
      expect(await store.isOnline('u')).toBe(false);
      expect(await store.connect('u', 's1')).toBe(true);
      expect(await store.connect('u', 's2')).toBe(false);
      expect(await store.isOnline('u')).toBe(true);
      expect(await store.disconnect('u', 's1')).toBe(false);
      expect(await store.isOnline('u')).toBe(true);
      expect(await store.disconnect('u', 's2')).toBe(true);
      expect(await store.isOnline('u')).toBe(false);
      await done?.();
    });

    it('tells exactly one of many simultaneous connects that it was first, and exactly one disconnect that it was last', async () => {
      const { store, done } = await make();
      const connects = await Promise.all(Array.from({ length: 20 }, (_, i) => store.connect('race', `s${i}`)));
      expect(connects.filter(Boolean)).toHaveLength(1);
      const disconnects = await Promise.all(Array.from({ length: 20 }, (_, i) => store.disconnect('race', `s${i}`)));
      expect(disconnects.filter(Boolean)).toHaveLength(1);
      expect(await store.isOnline('race')).toBe(false);
      await done?.();
    });

    it('ignores a disconnect it never saw and keeps members independent', async () => {
      const { store, done } = await make();
      await store.connect('a', 's1');
      expect(await store.disconnect('a', 'unknown')).toBe(false);
      expect(await store.disconnect('b', 's1')).toBe(false);
      expect(await store.isOnline('a')).toBe(true);
      await done?.();
    });
  });
}

presenceContract('InMemoryPresenceStore', async () => ({ store: new InMemoryPresenceStore() }));
presenceContract('RedisPresenceStore (fake Redis)', async () => ({ store: new RedisPresenceStore(new FakeRedis()) }));

describe('RedisPresenceStore across instances', () => {
  it('sees a member online through another instance, and lets a crashed instance\'s sockets expire', async () => {
    let now = 1_000_000;
    const redis = new FakeRedis();
    const instanceA = new RedisPresenceStore(redis, () => now);
    const instanceB = new RedisPresenceStore(redis, () => now);
    expect(await instanceA.connect('u', 'a1')).toBe(true);
    expect(await instanceB.isOnline('u')).toBe(true);
    expect(await instanceB.connect('u', 'b1')).toBe(false);
    // Instance A dies without disconnecting; B keeps refreshing its own socket.
    now += PRESENCE_TTL_MS - 1;
    await instanceB.refresh();
    now += 2;
    expect(await instanceB.disconnect('u', 'b1')).toBe(true);
    expect(await instanceA.isOnline('u')).toBe(false);
  });
});

// Runs against a real Redis when REDIS_TEST_URL is set (e.g. redis://127.0.0.1:6380); skipped otherwise.
const redisUrl = process.env.REDIS_TEST_URL;
(redisUrl ? presenceContract : (name: string) => describe.skip(name, () => it('needs REDIS_TEST_URL', () => undefined)))(
  'RedisPresenceStore (real Redis)',
  async () => {
    const client = createClient({ url: redisUrl });
    await client.connect();
    const prefix = `presence-test:${Date.now()}:${Math.random()}:`;
    return {
      store: new RedisPresenceStore(client as unknown as PresenceRedis, Date.now, prefix),
      done: async () => {
        const keys = await client.keys(`${prefix}*`);
        if (keys.length) await client.del(keys);
        await client.quit();
      },
    };
  },
);

describe('TypingThrottle', () => {
  it('allows one event per interval per member and conversation', () => {
    const throttle = new TypingThrottle(3000);
    expect(throttle.allow('u', 'c', 0)).toBe(true);
    expect(throttle.allow('u', 'c', 2999)).toBe(false);
    expect(throttle.allow('u', 'c', 3000)).toBe(true);
    expect(throttle.allow('u', 'other', 3001)).toBe(true);
    expect(throttle.allow('v', 'c', 3001)).toBe(true);
  });

  it('reset lets the next start through at once', () => {
    const throttle = new TypingThrottle(3000);
    throttle.allow('u', 'c', 0);
    throttle.reset('u', 'c');
    expect(throttle.allow('u', 'c', 1)).toBe(true);
  });
});
