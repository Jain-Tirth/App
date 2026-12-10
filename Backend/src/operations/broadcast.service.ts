import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import { DatabaseService } from '../database/database.service';
import type { AuditTrail } from '../entitlements/entitlement.types';
import { NotificationsService } from '../notifications/notifications.service';
import { notificationEvents } from '../notifications/notification-events';
import { writeAudit } from './admin-audit';
import type { BroadcastDto } from './dto/operations.dto';
import { OPS_CLOCK } from './ops-settings.service';

const BATCH = 200;

/** Members a segment reaches: active, approved, not leaving. Prime = a membership that still gives access. */
const SEGMENT_SQL: Record<'all' | 'prime' | 'free', string> = {
  all: 'TRUE',
  prime: `EXISTS (SELECT 1 FROM "Memberships" m WHERE m."userId" = u.id AND m.status IN ('active', 'grace', 'cancelled') AND m."endsAt" > now())`,
  free: `NOT EXISTS (SELECT 1 FROM "Memberships" m WHERE m."userId" = u.id AND m.status IN ('active', 'grace', 'cancelled') AND m."endsAt" > now())`,
};
const AUDIENCE = `u.role = 'user' AND u."accountStatus" = 'active' AND u."profileReviewStatus" = 'approved' AND u."deletionRequestedAt" IS NULL`;

/**
 * Admin announcements. Creating one records it and returns at once; delivery runs in batches, one idempotent
 * notification per member (`system.broadcast:<id>`), so a crash or a second run never double-sends.
 */
@Injectable()
export class BroadcastService {
  private readonly logger = new Logger(BroadcastService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly notifications: NotificationsService,
    @Inject(OPS_CLOCK) private readonly clock: () => Date,
  ) {}

  async create(adminId: string, dto: BroadcastDto, audit: AuditTrail) {
    const now = this.clock();
    const broadcast = await this.db.transaction(async (client) => {
      const total = (await client.query(`SELECT count(*)::int AS n FROM "Users" u WHERE ${AUDIENCE} AND ${SEGMENT_SQL[dto.segment]}`)).rows[0].n as number;
      if (total === 0) throw new ApiException(HttpStatus.BAD_REQUEST, 'BROADCAST_NO_RECIPIENTS', 'No members match that audience.', null);
      const row = (
        await client.query(
          `INSERT INTO "Broadcasts"("adminId", title, message, segment, "recipientCount", "createdAt") VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, title, message, segment, status, "recipientCount", "createdAt"`,
          [adminId, dto.title, dto.message, dto.segment, total, now],
        )
      ).rows[0];
      await writeAudit(client, adminId, 'broadcast.create', `${dto.segment}: ${dto.title} (${total} members)`, audit, now);
      return row;
    });
    // Delivery starts now but never blocks the request; a failure is recorded on the broadcast.
    void this.deliver(broadcast.id as string).catch((error: Error) => this.logger.error(`Broadcast ${broadcast.id} failed: ${error.message}`));
    return broadcast;
  }

  /** Safe to call again for the same broadcast: members already notified are skipped by their idempotency key. */
  async deliver(id: string): Promise<void> {
    const claimed = await this.db.query(`UPDATE "Broadcasts" SET status = 'sending' WHERE id = $1 AND status IN ('queued', 'sending') RETURNING title, message, segment`, [id]);
    const broadcast = claimed.rows[0];
    if (!broadcast) return;
    let after = '00000000-0000-0000-0000-000000000000';
    let sent = 0;
    let failed = 0;
    try {
      for (;;) {
        const batch = (
          await this.db.query(`SELECT u.id FROM "Users" u WHERE ${AUDIENCE} AND ${SEGMENT_SQL[broadcast.segment as 'all' | 'prime' | 'free']} AND u.id > $1 ORDER BY u.id LIMIT $2`, [after, BATCH])
        ).rows as { id: string }[];
        if (batch.length === 0) break;
        for (const member of batch) {
          try {
            await this.notifications.emit(notificationEvents.broadcast(member.id, id, broadcast.title as string, broadcast.message as string));
            sent++;
          } catch (error) {
            failed++;
            this.logger.warn(`Broadcast ${id}: one member was skipped (${(error as Error).message})`);
          }
        }
        after = batch[batch.length - 1].id;
        await this.db.query(`UPDATE "Broadcasts" SET "sentCount" = $2, "failedCount" = $3 WHERE id = $1`, [id, sent, failed]);
      }
      await this.db.query(`UPDATE "Broadcasts" SET status = 'sent', "sentCount" = $2, "failedCount" = $3, "finishedAt" = $4 WHERE id = $1`, [id, sent, failed, this.clock()]);
    } catch (error) {
      await this.db.query(`UPDATE "Broadcasts" SET status = 'failed', "sentCount" = $2, "failedCount" = $3, "finishedAt" = $4 WHERE id = $1`, [id, sent, failed, this.clock()]);
      throw error;
    }
  }

  async list() {
    const result = await this.db.query(`SELECT id, title, segment, status, "recipientCount", "sentCount", "failedCount", "createdAt", "finishedAt" FROM "Broadcasts" ORDER BY "createdAt" DESC LIMIT 50`);
    return { items: result.rows };
  }

  /** The delivery dashboard: what happened to each channel of one announcement. */
  async get(id: string) {
    const row = (await this.db.query(`SELECT id, title, message, segment, status, "recipientCount", "sentCount", "failedCount", "createdAt", "finishedAt" FROM "Broadcasts" WHERE id = $1`, [id])).rows[0];
    if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'BROADCAST_NOT_FOUND', 'That announcement does not exist.', null);
    const deliveries = await this.db.query(
      `SELECT d.channel, d.status, count(*)::int AS n FROM "NotificationDeliveries" d JOIN "Notifications" n ON n.id = d."notificationId"
        WHERE n.code = 'system.broadcast' AND n.data->>'broadcastId' = $1 GROUP BY d.channel, d.status ORDER BY d.channel, d.status`,
      [id],
    );
    const read = (await this.db.query(`SELECT count(*)::int AS n FROM "Notifications" WHERE code = 'system.broadcast' AND data->>'broadcastId' = $1 AND "isRead" = true`, [id])).rows[0].n as number;
    return { ...row, deliveries: deliveries.rows, readCount: read };
  }
}
