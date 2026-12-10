import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import type { RegisterDeviceDto } from './dto/register-device.dto';

/** At most this many signed-in phones per member; registering past it revokes the least recently seen. */
export const MAX_ACTIVE_DEVICES = 10;

/** Member-owned native app installs (one row per deviceId). */
@Injectable()
export class DevicesService {
  constructor(private readonly db: DatabaseService) {}

  async register(userId: string, input: RegisterDeviceDto): Promise<{ id: string }> {
    return this.db.transaction(async (client) => {
      // The same install may now belong to a different account (sign out, sign in as someone else): it moves to the caller.
      const saved = await client.query(
        `INSERT INTO "NativeDevices"("userId", "deviceId", platform, "pushToken", "appVersion")
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT ("deviceId") DO UPDATE
           SET "userId" = EXCLUDED."userId", platform = EXCLUDED.platform, "pushToken" = EXCLUDED."pushToken",
               "appVersion" = EXCLUDED."appVersion", "lastSeenAt" = now(), "revokedAt" = NULL
         RETURNING id`,
        [userId, input.deviceId, input.platform, input.pushToken ?? null, input.appVersion ?? null],
      );
      await client.query(
        `UPDATE "NativeDevices" SET "revokedAt" = now()
          WHERE id IN (
            SELECT id FROM "NativeDevices"
             WHERE "userId" = $1 AND "revokedAt" IS NULL
             ORDER BY "lastSeenAt" DESC, id
             OFFSET $2
          )`,
        [userId, MAX_ACTIVE_DEVICES],
      );
      // A token belongs to one install: if another row still holds the same token, that row is stale.
      if (input.pushToken) {
        await client.query(`UPDATE "NativeDevices" SET "pushToken" = NULL WHERE "pushToken" = $1 AND "deviceId" <> $2`, [input.pushToken, input.deviceId]);
      }
      return { id: saved.rows[0].id as string };
    });
  }

  /** Revokes the caller's own device and forgets its push token; someone else's is untouched. */
  async unregister(userId: string, deviceId: string): Promise<void> {
    await this.db.query(
      `UPDATE "NativeDevices" SET "revokedAt" = now(), "pushToken" = NULL WHERE "userId" = $1 AND "deviceId" = $2 AND "revokedAt" IS NULL`,
      [userId, deviceId],
    );
  }
}
