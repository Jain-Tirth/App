import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

export interface MaintenanceState {
  enabled: boolean;
  message: string;
  until: string | null;
}
export interface MinVersions {
  web: string;
  android: string;
  ios: string;
}
export interface OpsSnapshot {
  maintenance: MaintenanceState;
  minVersion: MinVersions;
  flags: Record<string, boolean>;
}

export const OPS_CLOCK = Symbol('OPS_CLOCK');
/** How long one API process trusts what it read. Another instance sees a change within this time. */
export const OPS_CACHE_MS = 5000;

const DEFAULT_MAINTENANCE: MaintenanceState = { enabled: false, message: '', until: null };
const DEFAULT_MIN: MinVersions = { web: '0.0.0', android: '0.0.0', ios: '0.0.0' };

/** Reads maintenance mode, minimum versions and feature flags, cached briefly because every request asks. */
@Injectable()
export class OpsSettingsService {
  private cached: { at: number; value: OpsSnapshot } | null = null;

  constructor(
    private readonly db: DatabaseService,
    @Inject(OPS_CLOCK) private readonly clock: () => Date,
  ) {}

  invalidate(): void {
    this.cached = null;
  }

  async snapshot(): Promise<OpsSnapshot> {
    const now = this.clock().getTime();
    if (this.cached && now - this.cached.at < OPS_CACHE_MS) return this.cached.value;
    const [settings, flags] = await Promise.all([
      this.db.query(`SELECT "key", "value" FROM "AppSettings" WHERE "key" IN ('ops.maintenance', 'ops.minVersion')`),
      this.db.query(`SELECT "key", "enabled" FROM "FeatureFlags"`),
    ]);
    const byKey = new Map<string, Record<string, unknown>>(settings.rows.map((row: { key: string; value: Record<string, unknown> }) => [row.key, row.value]));
    const maintenance = { ...DEFAULT_MAINTENANCE, ...(byKey.get('ops.maintenance') as Partial<MaintenanceState> | undefined) };
    const minVersion = { ...DEFAULT_MIN, ...(byKey.get('ops.minVersion') as Partial<MinVersions> | undefined) };
    const value: OpsSnapshot = {
      maintenance,
      minVersion,
      flags: Object.fromEntries(flags.rows.map((row: { key: string; enabled: boolean }) => [row.key, row.enabled])),
    };
    this.cached = { at: now, value };
    return value;
  }

  async isEnabled(flag: string): Promise<boolean> {
    return (await this.snapshot()).flags[flag] === true;
  }
}
