import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import { DatabaseService } from '../database/database.service';
import { fromBase64Url } from './web-push.crypto';
import { isAllowedPushEndpoint, PUSH_SENDER, type PushSender } from './push.types';

/** At most this many live browsers per member; subscribing past it revokes the oldest. */
export const MAX_ACTIVE_SUBSCRIPTIONS = 10;

/** Member-owned Web Push subscriptions (one row per endpoint). */
@Injectable()
export class PushSubscriptionsService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(PUSH_SENDER) private readonly sender: PushSender,
  ) {}

  config() {
    return { enabled: this.sender.enabled, publicKey: this.sender.publicKey };
  }

  async subscribe(
    userId: string,
    input: { endpoint: string; keys: { p256dh: string; auth: string } },
    userAgent: string | null,
  ): Promise<{ id: string }> {
    if (!this.sender.enabled) {
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'PUSH_UNAVAILABLE', 'Push notifications are not available.');
    }
    if (!isAllowedPushEndpoint(input.endpoint)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'PUSH_ENDPOINT_NOT_ALLOWED', 'That push subscription is not supported.');
    }
    const p256dh = fromBase64Url(input.keys.p256dh);
    if (p256dh.length !== 65 || p256dh[0] !== 0x04 || fromBase64Url(input.keys.auth).length !== 16) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'The push subscription keys are not valid.', {
        issues: [{ path: 'keys', code: 'invalid' }],
      });
    }

    return this.db.transaction(async (client) => {
      // Same browser, possibly a different account now: the endpoint moves to the caller.
      const saved = await client.query(
        `INSERT INTO "PushSubscriptions"("userId", endpoint, p256dh, auth, "userAgent")
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (endpoint) DO UPDATE
           SET "userId" = EXCLUDED."userId", p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
               "userAgent" = EXCLUDED."userAgent", "revokedAt" = NULL, "createdAt" = now()
         RETURNING id`,
        [userId, input.endpoint, input.keys.p256dh, input.keys.auth, userAgent?.slice(0, 255) ?? null],
      );
      await client.query(
        `UPDATE "PushSubscriptions" SET "revokedAt" = now()
          WHERE id IN (
            SELECT id FROM "PushSubscriptions"
             WHERE "userId" = $1 AND "revokedAt" IS NULL
             ORDER BY "createdAt" DESC, id
             OFFSET $2
          )`,
        [userId, MAX_ACTIVE_SUBSCRIPTIONS],
      );
      return { id: saved.rows[0].id as string };
    });
  }

  /** Revokes the caller's own subscription for `endpoint`; someone else's is untouched. */
  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    await this.db.query(
      `UPDATE "PushSubscriptions" SET "revokedAt" = now()
        WHERE "userId" = $1 AND endpoint = $2 AND "revokedAt" IS NULL`,
      [userId, endpoint],
    );
  }
}
