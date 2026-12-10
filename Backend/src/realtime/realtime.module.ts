import { Logger, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { createClient } from 'redis';
import { ChatModule } from '../chat/chat.module';
import { env } from '../config/env';
import { ChatGateway } from './chat.gateway';
import { InMemoryPresenceStore, PRESENCE_STORE, REALTIME_REDIS, RedisPresenceStore, type RealtimeRedis, type RealtimeRedisClient } from './presence';

/**
 * Socket.io for chat. With REALTIME_REDIS off, one API instance holds every socket (in-memory presence and rooms).
 * With it on, presence lives in Redis and the Socket.io Redis adapter carries events between instances (decision D3).
 * If Redis is switched on but unreachable, the API refuses to start rather than silently running single-instance.
 */
@Module({
  imports: [JwtModule.register({}), ChatModule],
  providers: [
    ChatGateway,
    {
      provide: REALTIME_REDIS,
      useFactory: async (): Promise<RealtimeRedis | null> => {
        if (!env.realtimeRedis) return null;
        // No retries until the first connection works (so a wrong REDIS_URL stops start-up); back off and retry after that.
        let started = false;
        const reconnectStrategy = (retries: number, cause: Error) => (started ? Math.min(retries * 200, 5000) : cause);
        const pub = createClient({ url: env.redisUrl, socket: { connectTimeout: 5000, reconnectStrategy } });
        const sub = pub.duplicate();
        const log = new Logger('RealtimeRedis');
        pub.on('error', (error: Error) => log.error(`Redis error: ${error.message}`));
        sub.on('error', (error: Error) => log.error(`Redis error: ${error.message}`));
        try {
          await Promise.all([pub.connect(), sub.connect()]);
          await pub.ping();
          started = true;
        } catch (error) {
          await Promise.allSettled([pub.destroy(), sub.destroy()]);
          throw new Error(`REALTIME_REDIS is on but Redis at REDIS_URL is unreachable: ${(error as Error).message}`);
        }
        log.log('Realtime is using Redis (presence and Socket.io adapter).');
        return { pub: pub as unknown as RealtimeRedisClient, sub: sub as unknown as RealtimeRedisClient };
      },
    },
    {
      provide: PRESENCE_STORE,
      inject: [REALTIME_REDIS],
      useFactory: (redis: RealtimeRedis | null) => {
        if (!redis) return new InMemoryPresenceStore();
        const store = new RedisPresenceStore(redis.pub);
        store.start();
        return store;
      },
    },
  ],
})
export class RealtimeModule {}
