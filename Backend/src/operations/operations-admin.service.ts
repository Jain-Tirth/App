import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import { DatabaseService } from '../database/database.service';
import type { AuditTrail } from '../entitlements/entitlement.types';
import { writeAudit } from './admin-audit';
import type { MaintenanceDto, MinVersionDto } from './dto/operations.dto';
import { OPS_CLOCK, OpsSettingsService } from './ops-settings.service';

const FLAG_KEY = /^[a-z][a-z0-9._-]{1,63}$/;

/** Feature flags, maintenance mode and minimum versions, plus the public config the apps read. */
@Injectable()
export class OperationsAdminService {
  constructor(
    private readonly db: DatabaseService,
    private readonly settings: OpsSettingsService,
    @Inject(OPS_CLOCK) private readonly clock: () => Date,
  ) {}

  /** What a client needs on start-up: no secrets, nothing personal. */
  async publicConfig() {
    const { maintenance, minVersion, flags } = await this.settings.snapshot();
    return {
      flags,
      maintenance: { enabled: maintenance.enabled, message: maintenance.message, until: maintenance.until },
      minVersion,
    };
  }

  async listFlags() {
    const result = await this.db.query(`SELECT "key", description, enabled, "updatedAt" FROM "FeatureFlags" ORDER BY "key"`);
    return { items: result.rows };
  }

  async setFlag(adminId: string, key: string, enabled: boolean, description: string | undefined, audit: AuditTrail) {
    if (!FLAG_KEY.test(key)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'A flag name uses lower-case letters, digits, dots, dashes and underscores, and starts with a letter.', null);
    }
    const now = this.clock();
    const row = await this.db.transaction(async (client) => {
      const saved = await client.query(
        `INSERT INTO "FeatureFlags"("key", description, enabled, "updatedAt", "updatedBy") VALUES ($1, COALESCE($2, ''), $3, $4, $5)
         ON CONFLICT ("key") DO UPDATE SET enabled = EXCLUDED.enabled, description = COALESCE($2, "FeatureFlags".description), "updatedAt" = EXCLUDED."updatedAt", "updatedBy" = EXCLUDED."updatedBy"
         RETURNING "key", description, enabled, "updatedAt"`,
        [key, description ?? null, enabled, now, adminId],
      );
      await writeAudit(client, adminId, 'ops.flag.set', `${key} -> ${enabled ? 'on' : 'off'}`, audit, now);
      return saved.rows[0];
    });
    this.settings.invalidate();
    return row;
  }

  async deleteFlag(adminId: string, key: string, audit: AuditTrail): Promise<void> {
    const now = this.clock();
    await this.db.transaction(async (client) => {
      const removed = await client.query(`DELETE FROM "FeatureFlags" WHERE "key" = $1 RETURNING "key"`, [key]);
      if (removed.rows.length === 0) throw new ApiException(HttpStatus.NOT_FOUND, 'FLAG_NOT_FOUND', 'That flag does not exist.', null);
      await writeAudit(client, adminId, 'ops.flag.delete', key, audit, now);
    });
    this.settings.invalidate();
  }

  async setMaintenance(adminId: string, dto: MaintenanceDto, audit: AuditTrail) {
    const now = this.clock();
    if (dto.until !== undefined && new Date(dto.until).getTime() <= now.getTime() && dto.enabled) {
      throw new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'The end time must be in the future.', null);
    }
    const value = { enabled: dto.enabled, message: dto.message ?? '', until: dto.enabled ? dto.until ?? null : null };
    await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO "AppSettings"("key", "value", "updatedAt", "updatedBy") VALUES ('ops.maintenance', $1::jsonb, $2, $3)
         ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = EXCLUDED."updatedAt", "updatedBy" = EXCLUDED."updatedBy"`,
        [JSON.stringify(value), now, adminId],
      );
      await writeAudit(client, adminId, 'ops.maintenance.set', dto.enabled ? `on: ${value.message}` : 'off', audit, now);
    });
    this.settings.invalidate();
    return value;
  }

  async setMinVersion(adminId: string, dto: MinVersionDto, audit: AuditTrail) {
    const now = this.clock();
    const current = (await this.settings.snapshot()).minVersion;
    const next = { web: dto.web ?? current.web, android: dto.android ?? current.android, ios: dto.ios ?? current.ios };
    await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO "AppSettings"("key", "value", "updatedAt", "updatedBy") VALUES ('ops.minVersion', $1::jsonb, $2, $3)
         ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = EXCLUDED."updatedAt", "updatedBy" = EXCLUDED."updatedBy"`,
        [JSON.stringify(next), now, adminId],
      );
      await writeAudit(client, adminId, 'ops.minVersion.set', JSON.stringify(next), audit, now);
    });
    this.settings.invalidate();
    return next;
  }

  async current() {
    const snapshot = await this.settings.snapshot();
    return { maintenance: snapshot.maintenance, minVersion: snapshot.minVersion };
  }
}
