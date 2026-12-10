import { Inject, Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { MAIL_SENDER, type MailSender } from '../mail/mail.types';
import { env } from '../config/env';
import { ALERT_RULES, EVENT_RETENTION_DAYS, classify, type AlertRule, type SecurityType } from './security-rules';

export const SECURITY_CLOCK = Symbol('SECURITY_CLOCK');
const MINUTE_MS = 60_000;

export interface RaisedAlert {
  id: string;
  rule: AlertRule;
  count: number;
  windowStart: Date;
}

/**
 * Counts security signals and turns spikes into alerts. Recording never blocks or fails a request: a database
 * problem here is logged and the request carries on.
 */
@Injectable()
export class SecurityMonitor {
  private readonly logger = new Logger(SecurityMonitor.name);

  constructor(
    private readonly db: DatabaseService,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    @Inject(SECURITY_CLOCK) private readonly clock: () => Date,
  ) {}

  /** Called by the error filter for every failed request. Fire-and-forget by design. */
  observe(input: { method: string; path: string; status: number; code: string }): void {
    const types = classify(input);
    if (types.length === 0) return;
    void this.record(types).catch((error: Error) => this.logger.warn(`Could not record security signal: ${error.message}`));
  }

  async record(types: readonly SecurityType[]): Promise<void> {
    const bucket = new Date(Math.floor(this.clock().getTime() / MINUTE_MS) * MINUTE_MS);
    for (const type of types) {
      await this.db.query(
        `INSERT INTO "SecurityEvents"("bucket", "type", "count") VALUES ($1, $2, 1) ON CONFLICT ("bucket", "type") DO UPDATE SET "count" = "SecurityEvents"."count" + 1`,
        [bucket, type],
      );
    }
  }

  /**
   * Checks every rule against the recent counts. A rule that is over its threshold raises one alert per
   * window (a repeat evaluation inside the same window changes nothing). Run it every minute.
   */
  async evaluate(): Promise<RaisedAlert[]> {
    const now = this.clock();
    const raised: RaisedAlert[] = [];
    for (const rule of ALERT_RULES) {
      const since = new Date(now.getTime() - rule.windowMinutes * MINUTE_MS);
      const total = (await this.db.query(`SELECT COALESCE(sum("count"), 0)::int AS n FROM "SecurityEvents" WHERE "type" = $1 AND "bucket" >= $2`, [rule.type, since])).rows[0].n as number;
      if (total < rule.threshold) continue;
      // Windows are fixed slots on the clock, so "once per window" is a plain unique key.
      const slot = rule.windowMinutes * MINUTE_MS;
      const windowStart = new Date(Math.floor(now.getTime() / slot) * slot);
      const inserted = await this.db.query(
        `INSERT INTO "SecurityAlerts"("type", "windowStart", "windowMinutes", "count", "threshold", "createdAt") VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT ("type", "windowStart") DO NOTHING RETURNING id`,
        [rule.type, windowStart, rule.windowMinutes, total, rule.threshold, now],
      );
      if (inserted.rows.length === 0) continue;
      const alert = { id: inserted.rows[0].id as string, rule, count: total, windowStart };
      raised.push(alert);
      await this.notify(alert);
    }
    await this.db.query(`DELETE FROM "SecurityEvents" WHERE "bucket" < $1`, [new Date(now.getTime() - EVENT_RETENTION_DAYS * 86_400_000)]);
    return raised;
  }

  /** The log line is the alert of last resort; the email goes to the address in SECURITY_ALERT_EMAIL, if set. */
  private async notify(alert: RaisedAlert): Promise<void> {
    const line = `SECURITY ALERT ${alert.rule.type}: ${alert.count} in ${alert.rule.windowMinutes} min (threshold ${alert.rule.threshold}). ${alert.rule.meaning}`;
    this.logger.error(line);
    const to = env.security.alertEmail;
    if (to === '') return;
    try {
      await this.mail.send({ to, subject: `[Security] ${alert.rule.type} spike`, text: `${line}\n\nAlert id: ${alert.id}\nAcknowledge it in the admin panel once it is understood.` });
    } catch (error) {
      this.logger.error(`Security alert email was not delivered: ${(error as Error).message}`);
    }
  }

  async listAlerts(status?: 'open' | 'acknowledged') {
    const result = await this.db.query(
      `SELECT id, "type", "windowStart", "windowMinutes", "count", "threshold", status, "createdAt", "acknowledgedAt" FROM "SecurityAlerts" WHERE ($1::text IS NULL OR status = $1) ORDER BY "createdAt" DESC LIMIT 100`,
      [status ?? null],
    );
    const meaning = new Map(ALERT_RULES.map((rule) => [rule.type as string, rule.meaning]));
    return { items: result.rows.map((row: { type: string }) => ({ ...row, meaning: meaning.get(row.type) ?? '' })) };
  }

  async acknowledge(alertId: string, adminId: string): Promise<boolean> {
    const result = await this.db.query(
      `UPDATE "SecurityAlerts" SET status = 'acknowledged', "acknowledgedBy" = $2, "acknowledgedAt" = $3 WHERE id = $1 AND status = 'open' RETURNING id`,
      [alertId, adminId, this.clock()],
    );
    return result.rows.length > 0;
  }
}
